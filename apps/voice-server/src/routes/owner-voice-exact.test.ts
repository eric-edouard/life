import { afterAll, beforeEach, expect, setSystemTime, test } from "bun:test";

import { DAY, MIN } from "@life/server/src/core/clock";
import type { Turn } from "@voice/db/schema";
import {
  conversations,
  ownerVoice,
  people,
  quietRanges,
  speakerAssignments,
  transcriptionJobs,
  voiceSamples,
} from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { createApp } from "../app";
import { exactOwnerVoiceCandidates } from "../naming/index";
import { services } from "../services";
import { memoryAudioStore } from "../store/audio-store";
import { setSwitches } from "../store/switches";
import {
  auth,
  env,
  setUpRecognizeDb,
  v,
} from "../test-support/recognize-fixture";
import {
  mapJob,
  oggOpus,
  seedTranscript,
  testConfig,
} from "../test-support/testing";

setUpRecognizeDb();

const NOW = Date.parse("2026-12-21T12:00:00Z");
const secret = "local-test-secret";
const pin = { modelId: "test/ecapa", modelRevision: "r1" };
const ownerVec = v([0, 1]);
const maybeOwnerVec = v([0, 0.56], [1, 0.8285]);

const pythonClipSeconds = (start: number, end: number) =>
  (Math.floor(Math.min(end, start + 30) * 16_000) -
    Math.floor(start * 16_000)) /
  16_000;

const defaultEmbedAnswer = (ranges: [number, number][]) =>
  Response.json({
    embeddings: ranges.map(([s, e]) => ({
      durationSeconds: pythonClipSeconds(s, e),
      embedding: ownerVec,
    })),
    ...pin,
  });

let modelAnswer: () => Response = () => Response.json(pin);
let embedAnswer: (ranges: [number, number][]) => Promise<Response> | Response =
  defaultEmbedAnswer;

const worker = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (req.headers.get("X-Identity-Secret") !== secret) {
      return new Response(null, { status: 401 });
    }
    const { pathname } = new URL(req.url);
    if (pathname === "/owner-voice" && req.method === "GET") {
      return modelAnswer();
    }
    if (pathname === "/embed-ranges" && req.method === "POST") {
      await req.arrayBuffer();
      const ranges = z
        .array(z.tuple([z.number(), z.number()]))
        .parse(JSON.parse(req.headers.get("X-Ranges") ?? "[]"));
      return await embedAnswer(ranges);
    }
    return new Response(null, { status: 404 });
  },
});

const audio = memoryAudioStore();

afterAll(async () => {
  setSystemTime();
  await worker.stop(true);
});

beforeEach(() => {
  setSystemTime(new Date(NOW));
  setSwitches(env.db, { transcription: true });
  audio.objects.clear();
  audio.down = false;
  modelAnswer = () => Response.json(pin);
  embedAnswer = defaultEmbedAnswer;
});

const ExactReply = z.object({
  candidates: z.array(
    z.object({
      day: z.string(),
      end: z.number(),
      jobId: z.uuid(),
      start: z.number(),
      turnIndex: z.int().min(0),
      words: z.array(
        z.object({ end: z.number(), start: z.number(), text: z.string() })
      ),
    })
  ),
  unavailable: z.array(
    z.object({ jobId: z.uuid(), turnIndex: z.int().min(0) })
  ),
});

function buildApp(vouchedAt?: Date) {
  const cfg = testConfig("http://localhost:1", {
    IDENTITY_SECRET: secret,
    IDENTITY_URL: worker.url.href,
  });
  return createApp(
    services(cfg, env.db, {
      audio,
      ...(vouchedAt
        ? {
            mac: {
              ...services(cfg, env.db).mac,
              vouchedThrough: () => vouchedAt,
            },
          }
        : {}),
      queue: {
        invalidateStale: () => undefined,
        items: () => [],
        likeness: () => [],
        map: () => null,
      },
      speakerUpkeep: { nightly: () => null, soon: () => undefined },
    })
  );
}

const post = (app: ReturnType<typeof createApp>, body: unknown) =>
  app.request("/owner-voice/candidates", {
    body: JSON.stringify(body),
    headers: { ...auth, "Content-Type": "application/json" },
    method: "POST",
  });

function seedOwner() {
  const owner = env.db
    .insert(people)
    .values({ isOwner: true, name: "Owner" })
    .returning()
    .get();
  env.db
    .insert(ownerVoice)
    .values({
      durationSeconds: 10,
      embedding: ownerVec,
      modelId: pin.modelId,
      modelRevision: pin.modelRevision,
      personId: owner.id,
    })
    .run();
  return owner;
}

const turn = (start: number, end: number, speakerId = "speaker_0"): Turn => ({
  end,
  speakerId,
  start,
  text: "hello there",
});

function seedJob({
  at = NOW - 15 * MIN,
  bytes = oggOpus(60),
  turns = [turn(0, 6)],
}: {
  at?: number;
  bytes?: Uint8Array | null;
  turns?: Turn[];
} = {}) {
  const jobId = seedTranscript(env.db, turns, [], new Date(at));
  const key = `blocks/pendant/${jobId}.ogg`;
  env.db
    .update(transcriptionJobs)
    .set({ objectKey: key, sourceId: "pendant" })
    .where(eq(transcriptionJobs.id, jobId))
    .run();
  if (bytes !== null) {
    audio.objects.set(key, bytes);
  }
  mapJob(env.db, jobId, [[at, at + 60_000]]);
  const conversationId = crypto.randomUUID();
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(at + 60_000),
      captureStartedAt: new Date(at),
      id: conversationId,
      sourceId: "pendant",
    })
    .run();
  return { conversationId, jobId };
}

test("exact: true returns all 3 refusals in one conversation (and >8 total) without Maybe-you union, classifies definitive vs transient", async () => {
  seedOwner();
  // A recent Maybe-you turn that must NOT be unioned into exact: true responses.
  const maybeYou = seedJob({ at: NOW - DAY, turns: [turn(0, 6)] });
  env.db
    .insert(voiceSamples)
    .values({
      conversationId: maybeYou.conversationId,
      durationSeconds: 6,
      embedding: maybeOwnerVec,
      jobId: maybeYou.jobId,
      modelId: pin.modelId,
      modelRevision: pin.modelRevision,
      speakerLabel: "speaker_0",
      turnIndex: 0,
    })
    .run();

  // 3 valid refused turns in ONE conversation (exceeds default per-conversation cap of 2).
  const sameConv = seedJob({
    at: NOW - 10 * MIN,
    turns: [turn(0, 5), turn(10, 15), turn(20, 26)],
  });
  // 7 more valid turns across other jobs (10 total > default cap of 8).
  const extras = Array.from({ length: 7 }, (_, i) =>
    seedJob({ at: NOW - (20 + i) * MIN, turns: [turn(0, 5)] })
  );

  // Definitively ineligible turns -> must appear in `unavailable`.
  const tooShort = seedJob({ at: NOW - 12 * MIN, turns: [turn(0, 2)] });
  const media = seedJob({ at: NOW - 12 * MIN, turns: [turn(0, 6)] });
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: media.jobId,
      source: "owner",
      speakerLabel: "speaker_0",
      status: "media",
    })
    .run();
  const quietAt = NOW - 40 * MIN;
  const quiet = seedJob({ at: quietAt, turns: [turn(0, 6)] });
  env.db
    .insert(quietRanges)
    .values({
      endedAt: new Date(quietAt + 15_000),
      id: crypto.randomUUID(),
      source: "com.apple.dictation",
      startedAt: new Date(quietAt + 5000),
    })
    .run();
  const truncatedAudio = seedJob({ at: NOW - 12 * MIN, bytes: oggOpus(3) });
  const missingJobId = crypto.randomUUID();

  // Transiently ineligible turn (< 2 min old) -> must appear in NEITHER list so client retries.
  const tooRecent = seedJob({ at: NOW - 30_000, turns: [turn(0, 6)] });

  const app = buildApp();
  const res = await post(app, {
    exact: true,
    turns: [
      { jobId: sameConv.jobId, turnIndex: 0 },
      { jobId: sameConv.jobId, turnIndex: 1 },
      { jobId: sameConv.jobId, turnIndex: 2 },
      ...extras.map((j) => ({ jobId: j.jobId, turnIndex: 0 })),
      { jobId: tooShort.jobId, turnIndex: 0 },
      { jobId: media.jobId, turnIndex: 0 },
      { jobId: quiet.jobId, turnIndex: 0 },
      { jobId: truncatedAudio.jobId, turnIndex: 0 },
      { jobId: missingJobId, turnIndex: 0 },
      { jobId: tooRecent.jobId, turnIndex: 0 },
    ],
  });
  expect(res.status).toBe(200);
  const body = ExactReply.parse(await res.json());

  expect(body.candidates).toHaveLength(10);
  expect(
    body.candidates
      .filter((c) => c.jobId === sameConv.jobId)
      .map((c) => c.turnIndex)
      .toSorted((a, b) => a - b)
  ).toEqual([0, 1, 2]);
  expect(body.candidates.some((c) => c.jobId === maybeYou.jobId)).toBe(false);

  const unavailableKeys = new Set(
    body.unavailable.map((u) => `${u.jobId}:${u.turnIndex}`)
  );
  expect(unavailableKeys).toEqual(
    new Set([
      `${tooShort.jobId}:0`,
      `${media.jobId}:0`,
      `${quiet.jobId}:0`,
      `${truncatedAudio.jobId}:0`,
      `${missingJobId}:0`,
    ])
  );
  // tooRecent is neither candidate nor unavailable.
  expect(body.candidates.some((c) => c.jobId === tooRecent.jobId)).toBe(false);
  expect(body.unavailable.some((u) => u.jobId === tooRecent.jobId)).toBe(false);

  // Input > 50 turns rejected with 400 when exact: true (allowed in default mode up to 500).
  const fiftyOne = Array.from({ length: 51 }, () => ({
    jobId: crypto.randomUUID(),
    turnIndex: 0,
  }));
  expect((await post(app, { exact: true, turns: fiftyOne })).status).toBe(400);
  const defaultRes = await post(app, { turns: fiftyOne });
  expect(defaultRes.status).toBe(200);
  expect(
    "unavailable" in
      z.record(z.string(), z.unknown()).parse(await defaultRes.json())
  ).toBe(false);
});

test("exact: true leaves turns unlisted when identity/model is down, busy, or unvouched, and when embed budget runs out", async () => {
  seedOwner();
  const fast = seedJob({ at: NOW - 10 * MIN });
  const slow = seedJob({ at: NOW - 11 * MIN });
  const short = seedJob({ at: NOW - 12 * MIN, turns: [turn(0, 2)] });
  const app = buildApp();

  // 1. Model / identity down -> both lists empty (not even `short` is marked unavailable).
  modelAnswer = () => new Response(null, { status: 503 });
  const downRes = await post(app, {
    exact: true,
    turns: [
      { jobId: fast.jobId, turnIndex: 0 },
      { jobId: short.jobId, turnIndex: 0 },
    ],
  });
  expect(ExactReply.parse(await downRes.json())).toEqual({
    candidates: [],
    unavailable: [],
  });

  // 2. /embed-ranges 503 busy -> unembedded turn is unlisted, while definitive `short` is unavailable.
  modelAnswer = () => Response.json(pin);
  embedAnswer = () => new Response(null, { status: 503 });
  const busyRes = await post(app, {
    exact: true,
    turns: [
      { jobId: fast.jobId, turnIndex: 0 },
      { jobId: short.jobId, turnIndex: 0 },
    ],
  });
  expect(ExactReply.parse(await busyRes.json())).toEqual({
    candidates: [],
    unavailable: [{ jobId: short.jobId, turnIndex: 0 }],
  });

  // 3. Unvouched Mac watermark -> turn is unlisted (transient), not unavailable.
  embedAnswer = defaultEmbedAnswer;
  const unvouchedApp = buildApp(new Date(NOW - 20 * MIN));
  const unvouchedRes = await post(unvouchedApp, {
    exact: true,
    turns: [{ jobId: fast.jobId, turnIndex: 0 }],
  });
  expect(ExactReply.parse(await unvouchedRes.json())).toEqual({
    candidates: [],
    unavailable: [],
  });

  // 4. Shared embed budget exhaustion -> fast is returned, short is unavailable, slow is unlisted (neither list).
  let calls = 0;
  embedAnswer = async (ranges) => {
    calls += 1;
    if (calls > 1) {
      await Bun.sleep(400);
    }
    return defaultEmbedAnswer(ranges);
  };
  const cfg = testConfig("http://localhost:1", {
    IDENTITY_SECRET: secret,
    IDENTITY_URL: worker.url.href,
  });
  const started = performance.now();
  const result = await exactOwnerVoiceCandidates(
    {
      audio,
      config: cfg,
      db: env.db,
      embedBudgetMs: 120,
      mac: { vouchedThrough: () => new Date(NOW + DAY) },
    },
    [
      { jobId: fast.jobId, turnIndex: 0 },
      { jobId: slow.jobId, turnIndex: 0 },
      { jobId: short.jobId, turnIndex: 0 },
    ],
    new AbortController().signal
  );
  expect(performance.now() - started).toBeLessThan(350);
  expect(result.candidates.map((c) => c.jobId)).toEqual([fast.jobId]);
  expect(result.unavailable).toEqual([{ jobId: short.jobId, turnIndex: 0 }]);
  expect(result.candidates.some((c) => c.jobId === slow.jobId)).toBe(false);
  expect(result.unavailable.some((u) => u.jobId === slow.jobId)).toBe(false);
  expect(env.db.select().from(voiceSamples).all()).toHaveLength(0);
});
