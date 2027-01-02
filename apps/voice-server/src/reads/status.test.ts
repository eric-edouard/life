// GET /status: what the owner's sessions read about capture and processing.
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { sha256Hex } from "@life/server/src/core/hash";
import type { JobState } from "@voice/db/schema";
import {
  conversations,
  intelligenceRuns,
  speechFragments,
  transcriptionJobs,
} from "@voice/db/schema";
import { sql } from "drizzle-orm";
import { z } from "zod";

import {
  OWNER_TOKEN,
  seedTranscript,
  testConfig,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import { services } from "../services";
import { storeDiagnostic } from "../store/housekeeping/diagnostics";
import { storeServerError } from "../store/housekeeping/error-reporting";
import { record } from "../store/housekeeping/events";
import { storeHeartbeat } from "../store/housekeeping/heartbeats";
import { LATEST_VALID_SUMMARY_SQL } from "../store/housekeeping/runs";
import { setSwitches } from "../store/housekeeping/switches";
import type { Job } from "../store/jobs/jobs";
import { completedJobTimes } from "../store/jobs/jobs";

let env: Awaited<ReturnType<typeof testDb>>;
beforeAll(() => {
  env = testDb();
});
afterAll(() => {
  env.drop();
});

test("status gives the Pendant, the phone, the model calls, the chain's steps and the day's problems", async () => {
  const app = createApp(
    services(testConfig("http://localhost:1"), env.db, { intelligence: null })
  );
  const observedAt = new Date(Date.now() - 60_000).toISOString();
  const recordingKnownAt = new Date(Date.now() - 120_000).toISOString();
  storeHeartbeat(env.db, {
    build: {
      appBuild: "1",
      appVersion: "1.0",
      device: "iPhone17,1",
      os: "iOS 27",
    },
    connection: { since: observedAt, state: "ready" },
    id: randomUUID(),
    incidents: [],
    observedAt,
    pendant: { batteryPercent: 64, charging: "charging" },
    phone: { lowPowerMode: false },
    reason: "periodic",
    recording: {
      lastKnown: "recording",
      lastKnownAt: recordingKnownAt,
      state: "recording",
    },
    sync: "caught_up",
    wakes: {
      bytes24h: 0,
      duplicates24h: 0,
      last24h: 0,
      pagesSaved24h: 0,
    },
  });
  storeServerError(env.db, new Error("boom"), {
    method: "GET",
    route: "/x",
  });
  storeDiagnostic(env.db, {
    begin: observedAt,
    binaries: [],
    build: { appBuild: "dev", appVersion: "1", device: "iPhone", os: "27" },
    callStacks: [],
    end: observedAt,
    error: { count: 5, message: "x", type: "y" },
    id: randomUUID(),
    kind: "app_error",
    truncated: false,
  });
  record(env.db, "apns.sent", { status: 410 });
  record(env.db, "apns.sent", { status: 200 });
  const status = z
    .looseObject({
      lastStepsLast24h: z.record(z.string(), z.unknown()),
      mac: z.unknown(),
      pendant: z.unknown(),
      phoneHeartbeats: z.array(z.looseObject({ sync: z.unknown() })),
      problemsLast24h: z.object({
        app_error: z.number(),
        server_error: z.number(),
      }),
    })
    .parse(
      await (
        await app.request("/status", {
          headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
        })
      ).json()
    );
  expect(status.lastStepsLast24h["apns.sent"]).toMatchObject({
    count: 2,
    status: 200,
  });
  expect(status.pendant).toEqual({
    batteryPercent: 64,
    charging: "charging",
    connection: "ready",
    isAskingPhone: null,
    knownAt: observedAt,
    linkedPlatform: "ios",
    recording: "recording",
    recordingKnownAt,
  });
  expect(status.phoneHeartbeats[0]?.sync).toBe("caught_up");
  expect(status.mac).toEqual({ llm: { able: false, reason: null } });
  expect(status.problemsLast24h.server_error).toBeGreaterThanOrEqual(1);
  // An app error stands for its repeats.
  expect(status.problemsLast24h.app_error).toBeGreaterThanOrEqual(5);
});

test("status's pipeline: blocks waiting and submitted for transcription, open speech, failures, summaries", async () => {
  env.reset();
  const s = services(testConfig("http://localhost:1"), env.db, {
    intelligence: null,
  });
  // Summaries on (off by default), so they wait for its engine.
  setSwitches(env.db, { ai: true });
  const now = Date.now();
  const job = (state: JobState, seconds: number, at: Partial<Job> = {}) => ({
    audioSha256: randomUUID(),
    billableSeconds: seconds,
    preparedDurationSeconds: seconds,
    settings: { keyterms: [], languageCode: null, numSpeakers: null },
    settingsHash: randomUUID(),
    state,
    ...at,
  });
  env.db
    .insert(transcriptionJobs)
    .values([
      job("queued", 60),
      job("queued", 30),
      job("submitted", 90, { requestSentAt: new Date(now - 60_000) }),
      job("submitted", 90, { requestSentAt: new Date(now - 5000) }),
      job("failed", 10),
      job("completed", 20, { completedAt: new Date(now - 1000) }),
    ])
    .run();
  env.db
    .insert(speechFragments)
    .values({
      audioSha256: randomUUID(),
      captureEnd: new Date(now),
      captureStart: new Date(now - 10_000),
      map: {
        segments: [
          [now - 10_000, now - 7000],
          [now - 2000, now],
        ],
        separatorMs: 400,
      },
      objectKey: "fragments/x/1-a.ogg",
      pages: [[1, 2]],
      sourceId: "x",
    })
    .run();
  const [titled, waiting] = [randomUUID(), randomUUID()];
  env.db
    .insert(conversations)
    .values(
      [titled, waiting].map((id) => ({
        captureEndedAt: new Date(now),
        captureStartedAt: new Date(now - 60_000),
        id,
        ownerTitle: id === titled ? "Lunch" : null,
      }))
    )
    .run();
  const run = (
    conversationId: string,
    state: "running" | "valid" | "waiting",
    createdAt: number
  ) => ({
    conversationId,
    createdAt: new Date(createdAt),
    model: "m",
    promptVersion: 1,
    provider: "claude-code" as const,
    state,
    turns: [],
  });
  env.db
    .insert(intelligenceRuns)
    .values([
      run(waiting, "valid", now - 2000),
      run(titled, "running", now - 1000),
      run(waiting, "waiting", now - 1000),
    ])
    .run();
  await s.rolling.drain();
  const PipelineStatus = z.object({
    pipeline: z.object({
      ai: z.looseObject({ lastSummaryAt: z.string().nullable() }),
      transcription: z.unknown(),
    }),
  });
  const { pipeline } = PipelineStatus.parse(
    await (
      await createApp(s).request("/status", {
        headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
      })
    ).json()
  );
  expect(pipeline.transcription).toEqual({
    atProvider: {
      jobs: 2,
      oldestSentAt: new Date(now - 60_000).toISOString(),
    },
    failedLast24h: 1,
    fragments: { seconds: 5 },
    lastTranscriptAt: new Date(now - 1000).toISOString(),
    waiting: { blocks: 2, forCredits: 0, seconds: 90 },
  });
  expect(pipeline.ai).toMatchObject({
    // No engine runs in tests.
    blockedBy: "macAway",
    running: [
      {
        conversationId: titled,
        startedAt: new Date(now - 1000).toISOString(),
        title: "Lunch",
      },
    ],
    waiting: 1,
  });
  expect(pipeline.ai.lastSummaryAt).not.toBeNull();

  // Summaries off: none is due, so nothing waits for the engine.
  setSwitches(env.db, { ai: false });
  await s.rolling.drain();
  const off = PipelineStatus.parse(
    await (
      await createApp(s).request("/status", {
        headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
      })
    ).json()
  );
  expect(off.pipeline.ai).toMatchObject({ blockedBy: null, waiting: 0 });
});

test("the live status is the cheap part, open to readers too", async () => {
  const read = "reader-token";
  const app = createApp(
    services(
      testConfig("http://localhost:1", { READ_TOKEN_HASH: sha256Hex(read) }),
      env.db,
      { intelligence: null }
    )
  );
  const get = (path: string, token: string) =>
    app.request(path, { headers: { Authorization: `Bearer ${token}` } });
  const LiveStatusSchema = z.looseObject({
    identity: z.unknown(),
    pipeline: z.unknown(),
    transcription: z.record(z.string(), z.unknown()),
  });
  const live = LiveStatusSchema.parse(
    await (await get("/status/live", OWNER_TOKEN)).json()
  );
  expect(Object.keys(live).sort()).toEqual([
    "backup",
    "identity",
    "mac",
    "pendant",
    "phoneHeartbeats",
    "phones",
    "pipeline",
    "switches",
    "transcription",
  ]);
  expect(Object.keys(live.transcription)).toEqual(["quota"]);
  // No IDENTITY_URL: speaker recognition is off, and says so.
  expect(live.identity).toEqual({
    configured: false,
    lastError: null,
    lastOkAt: null,
  });
  const liveAsReader = await get("/status/live", read);
  expect(liveAsReader.status).toBe(200);
  expect(await liveAsReader.json()).toEqual(live);
  const full = LiveStatusSchema.parse(
    await (await get("/status", read)).json()
  );
  expect(full.pipeline).toEqual(live.pipeline);
  expect(full.transcription.latency).toBeDefined();
});

test("voice-status-live-index: latest valid summary reads its partial index instead of scanning intelligence_runs", () => {
  const plan = env.db
    .all<{ detail: string }>(
      sql`explain query plan ${LATEST_VALID_SUMMARY_SQL}`
    )
    .map((r) => r.detail)
    .join(" | ");
  const indexed = (text: string) =>
    text.includes("intelligence_runs_valid_updated");
  expect(indexed(plan)).toBe(true);
  const fixture = testDb();
  fixture.db.$client.run("drop index intelligence_runs_valid_updated");
  try {
    const rejected = fixture.db
      .all<{ detail: string }>(
        sql`explain query plan ${LATEST_VALID_SUMMARY_SQL}`
      )
      .map((row) => row.detail)
      .join(" | ");
    expect(indexed(rejected)).toBe(false);
  } finally {
    fixture.drop();
  }
});

// On an overloaded computer the archive check took the server's thread for minutes, and nothing else was answered.
test("voice-answers-while-checking: while the archive check reads a large archive, plain requests are answered", async () => {
  env.reset();
  const job = seedTranscript(env.db, []);
  env.db
    .run(sql`with recursive n(i) as (select 0 union all select i + 1 from n where i < 200000)
    insert into turns (job_id, turn_index, start_at, end_at, language, text, words)
    select ${job}, i, i, i + 1, 'en', 'Made up.', '[]' from n`);
  const app = createApp(
    services(testConfig("http://localhost:1"), env.db, { intelligence: null })
  );
  const get = (path: string) =>
    app.request(path, { headers: { Authorization: `Bearer ${OWNER_TOKEN}` } });
  let isChecking = true;
  const check = Promise.resolve(get("/status")).finally(() => {
    isChecking = false;
  });
  // The check's own request is under way before the next one arrives.
  await Bun.sleep(1);
  expect((await get("/status/live")).status).toBe(200);
  expect(isChecking).toBe(true);
  const answer = await check;
  expect(answer.status).toBe(200);
  expect(await answer.json()).toMatchObject({
    archive: { strayTurns: 200_001 },
  });
});

test("voice-latency-plan: the day's jobs come from their completion index, not every completed job", () => {
  const { $client: client } = env.db;
  const prepared = spyOn(client, "prepare");
  completedJobTimes(env.db, new Date());
  const [text = ""] = prepared.mock.calls[0] ?? [];
  prepared.mockRestore();
  const plan = client
    .prepare<{ detail: string }, []>(
      `explain query plan ${text.replaceAll("?", "0")}`
    )
    .all()
    .map((r) => r.detail)
    .join("\n");
  expect(plan).toContain("transcription_jobs_completed (completed_at>?)");
});
