import { afterAll, beforeEach, expect, setSystemTime, test } from "bun:test";

import { DAY, MIN } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import type { Turn, Word } from "@voice/db/schema";
import {
  conversations,
  ownerVoice,
  people,
  quietRanges,
  speakerAssignments,
  transcriptionJobs,
  voiceProfiles,
  voiceSamples,
} from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import {
  auth,
  env,
  setUpRecognizeDb,
  v,
} from "../../test-support/recognize-fixture";
import {
  mapJob,
  oggOpus,
  seedTranscript,
  testConfig,
} from "../../test-support/testing";
import { createApp } from "../app";
import { services } from "../services";
import { readProfiles, recognize } from "../speakers/index";
import { memoryAudioStore } from "../store/audio/audio-store";
import { setOwnerTimeZone } from "../store/housekeeping/owner-clock";
import { setSwitches } from "../store/housekeeping/switches";
import { expireVoiceSamples } from "../store/people/assignments";

setUpRecognizeDb();

const NOW = Date.parse("2026-12-21T12:00:00Z");
const secret = "local-test-secret";
const pin = { modelId: "test/ecapa", modelRevision: "r1" };
const ownerVec = v([0, 1]);
const maybeOwnerVec = v([0, 0.56], [1, 0.8285]);
const guestVec = v([2, 1]);
const nearGuestVec = v([2, 0.9], [3, 0.436]);

const defaultEmbed = (ranges: [number, number][]) =>
  Response.json({
    embeddings: ranges.map(([s, e]) => ({
      durationSeconds:
        (Math.floor(Math.min(e, s + 30) * 16_000) - Math.floor(s * 16_000)) /
        16_000,
      embedding: ownerVec,
    })),
    ...pin,
  });

let modelResponse: () => Response = () => Response.json(pin);
let embedResponse: (ranges: [number, number][]) => Response = defaultEmbed;
const embedCalls: { priority: string | null; ranges: [number, number][] }[] =
  [];

const worker = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (req.headers.get("X-Identity-Secret") !== secret) {
      return new Response(null, { status: 401 });
    }
    const { pathname } = new URL(req.url);
    if (pathname === "/owner-voice" && req.method === "GET") {
      return modelResponse();
    }
    if (pathname === "/embed-ranges" && req.method === "POST") {
      await req.arrayBuffer();
      const ranges = z
        .array(z.tuple([z.number(), z.number()]))
        .parse(JSON.parse(req.headers.get("X-Ranges") ?? "[]"));
      embedCalls.push({ priority: req.headers.get("X-Priority"), ranges });
      return embedResponse(ranges);
    }
    return new Response(null, { status: 404 });
  },
});

const audio = memoryAudioStore();

afterAll(async () => {
  setSystemTime();
  setOwnerTimeZone("UTC");
  await worker.stop(true);
});

beforeEach(() => {
  setSystemTime(new Date(NOW));
  setOwnerTimeZone("UTC");
  setSwitches(env.db, { transcription: true });
  audio.objects.clear();
  audio.down = false;
  embedCalls.length = 0;
  modelResponse = () => Response.json(pin);
  embedResponse = defaultEmbed;
});

const CandidatesReply = z.object({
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
});

const ConfirmReply = z.object({
  reason: z.string().nullable(),
  state: z.enum(["added", "refused"]),
});

function buildApp(extra: Record<string, string> = {}) {
  let upkeepCalls = 0;
  const s = services(
    testConfig("http://localhost:1", {
      IDENTITY_SECRET: secret,
      IDENTITY_URL: worker.url.href,
      READ_TOKEN_HASH: sha256Hex("reader"),
      ...extra,
    }),
    env.db,
    {
      audio,
      queue: {
        invalidateStale: () => undefined,
        items: () => [],
        likeness: () => [],
        map: () => null,
      },
      speakerUpkeep: {
        nightly: () => null,
        soon: () => {
          upkeepCalls += 1;
        },
      },
    }
  );
  return { app: createApp(s), upkeepCalls: () => upkeepCalls };
}

const post = (
  app: ReturnType<typeof createApp>,
  path: string,
  body: unknown,
  headers: Record<string, string> = auth
) =>
  app.request(path, {
    body: JSON.stringify(body),
    headers: { ...headers, "Content-Type": "application/json" },
    method: "POST",
  });

function seedOwnerWithSetup(embedding = ownerVec) {
  const owner = env.db
    .insert(people)
    .values({ isOwner: true, name: "Owner" })
    .returning()
    .get();
  env.db
    .insert(ownerVoice)
    .values({
      durationSeconds: 10,
      embedding,
      modelId: pin.modelId,
      modelRevision: pin.modelRevision,
      personId: owner.id,
    })
    .run();
  return owner;
}

const turn = (speakerId: string, start: number, end: number): Turn => ({
  end,
  speakerId,
  start,
  text: "hello there",
});

function seedJob(opts: {
  at: number;
  grouped?: boolean;
  objectKey?: string | null;
  retired?: boolean;
  storeBytes?: boolean;
  turns: Turn[];
  words?: Word[];
}) {
  const {
    at,
    grouped = true,
    objectKey,
    retired = false,
    storeBytes = true,
    turns,
    words = [],
  } = opts;
  const jobId = seedTranscript(env.db, turns, words, new Date(at));
  const key =
    objectKey === undefined ? `blocks/pendant/${jobId}.ogg` : objectKey;
  env.db
    .update(transcriptionJobs)
    .set({ objectKey: key, sourceId: "pendant" })
    .where(eq(transcriptionJobs.id, jobId))
    .run();
  if (key !== null && key !== "" && storeBytes) {
    audio.objects.set(key, oggOpus(60));
  }
  mapJob(env.db, jobId, [[at, at + 60_000]]);
  const conversationId = grouped ? crypto.randomUUID() : "";
  if (grouped) {
    env.db
      .insert(conversations)
      .values({
        captureEndedAt: new Date(at + 60_000),
        captureStartedAt: new Date(at),
        id: conversationId,
        retiredAt: retired ? new Date(at + 60_000 + MIN) : null,
        sourceId: "pendant",
      })
      .run();
  }
  return { conversationId, jobId };
}

function insertSample(
  conversationId: string,
  jobId: string,
  turnIndex: number,
  durationSeconds: number,
  embedding: number[],
  createdAt = new Date(NOW - 10 * MIN)
) {
  return env.db
    .insert(voiceSamples)
    .values({
      conversationId,
      createdAt,
      durationSeconds,
      embedding,
      jobId,
      modelId: pin.modelId,
      modelRevision: pin.modelRevision,
      speakerLabel: "speaker_0",
      turnIndex,
    })
    .returning()
    .get();
}

test("candidates and confirm require device token", async () => {
  const { app } = buildApp();
  const jobId = crypto.randomUUID();
  for (const [path, body] of [
    ["/owner-voice/candidates", { turns: [] }],
    ["/owner-voice/confirm", { end: 8, jobId, start: 2, turnIndex: 0 }],
  ] as const) {
    expect(
      (await post(app, path, body, { Authorization: "Bearer reader" })).status
    ).toBe(403);
    expect(
      (await post(app, path, body, { Authorization: "Bearer unknown" })).status
    ).toBe(401);
  }
});

test("candidates unions refused turns with 30-day Maybe-you turns, filters every rule, ranks by recency then length, and enforces caps", async () => {
  seedOwnerWithSetup();
  const guest = env.db
    .insert(people)
    .values({ name: "Guest" })
    .returning()
    .get();
  const guestRef = seedJob({
    at: NOW - 10 * DAY,
    turns: [turn("speaker_0", 0, 6)],
  });
  const guestSample = insertSample(
    guestRef.conversationId,
    guestRef.jobId,
    0,
    6,
    guestVec
  );
  env.db
    .insert(voiceProfiles)
    .values({ personId: guest.id, sampleId: guestSample.id })
    .run();

  // Valid Maybe-you voice inside 30 days (unnamed, nearest owner at ~0.56).
  const maybeYou = seedJob({
    at: NOW - 2 * DAY,
    turns: [turn("speaker_0", 0, 5), turn("speaker_0", 8, 13)],
  });
  for (const turnIndex of [0, 1]) {
    insertSample(
      maybeYou.conversationId,
      maybeYou.jobId,
      turnIndex,
      5,
      maybeOwnerVec
    );
  }

  // Older than 30 days & guest-nearest: excluded from Maybe-you.
  const oldMaybe = seedJob({
    at: NOW - 35 * DAY,
    turns: [turn("speaker_0", 0, 5)],
  });
  insertSample(oldMaybe.conversationId, oldMaybe.jobId, 0, 5, maybeOwnerVec);
  const guestVoice = seedJob({
    at: NOW - DAY,
    turns: [turn("speaker_0", 0, 6)],
  });
  insertSample(guestVoice.conversationId, guestVoice.jobId, 0, 6, nearGuestVec);

  // Invalid caller-supplied turns (one per rule).
  const shortJob = seedJob({
    at: NOW - 10 * MIN,
    turns: [turn("speaker_0", 0, 1.4)],
  });
  const overlapJob = seedJob({
    at: NOW - 10 * MIN,
    turns: [turn("speaker_0", 0, 6), turn("speaker_1", 1.2, 8)],
  });
  const mediaJob = seedJob({
    at: NOW - 10 * MIN,
    turns: [turn("speaker_0", 0, 6)],
  });
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: mediaJob.jobId,
      source: "owner",
      speakerLabel: "speaker_0",
      status: "media",
    })
    .run();
  const quietAt = NOW - 25 * MIN;
  const quietJob = seedJob({ at: quietAt, turns: [turn("speaker_0", 0, 6)] });
  env.db
    .insert(quietRanges)
    .values({
      endedAt: new Date(quietAt + 20_000),
      id: crypto.randomUUID(),
      source: "com.apple.dictation",
      startedAt: new Date(quietAt + 10_000),
    })
    .run();
  const noAudioJob = seedJob({
    at: NOW - 10 * MIN,
    storeBytes: false,
    turns: [turn("speaker_0", 0, 6)],
  });
  const recentJob = seedJob({
    at: NOW - 70_000,
    turns: [turn("speaker_0", 0, 10)],
  });
  const answeredJob = seedJob({
    at: NOW - 10 * MIN,
    turns: [turn("speaker_0", 0, 6)],
  });
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: answeredJob.jobId,
      personId: guest.id,
      source: "owner",
      speakerLabel: "speaker_0",
      status: "person",
      turnIndex: 0,
    })
    .run();

  // 3 valid turns in one conversation (capped at 2); tie on recency picks longer; 6 extras hit total cap 8.
  const sameConv = seedJob({
    at: NOW - 5 * MIN,
    turns: [
      turn("speaker_0", 0, 4),
      turn("speaker_0", 10, 15),
      turn("speaker_0", 20, 26),
    ],
  });
  const tieAt = NOW - 30 * MIN;
  const tieShort = seedJob({ at: tieAt, turns: [turn("speaker_0", 0, 4)] });
  const tieLong = seedJob({ at: tieAt, turns: [turn("speaker_0", 0, 10)] });
  const extras = Array.from({ length: 6 }, (_, i) =>
    seedJob({ at: NOW - (3 + i) * DAY, turns: [turn("speaker_0", 0, 5)] })
  );

  const { app } = buildApp();
  const res = await post(app, "/owner-voice/candidates", {
    turns: [
      ...[
        shortJob,
        overlapJob,
        mediaJob,
        quietJob,
        noAudioJob,
        recentJob,
        answeredJob,
        tieShort,
        tieLong,
        maybeYou,
        ...extras,
      ].map((j) => ({ jobId: j.jobId, turnIndex: 0 })),
      { jobId: sameConv.jobId, turnIndex: 0 },
      { jobId: sameConv.jobId, turnIndex: 1 },
      { jobId: sameConv.jobId, turnIndex: 2 },
    ],
  });
  expect(res.status).toBe(200);
  const { candidates } = CandidatesReply.parse(await res.json());

  expect(candidates).toHaveLength(8);
  expect(candidates[0]).toEqual({
    day: "2026-12-21",
    end: 26,
    jobId: sameConv.jobId,
    start: 20,
    turnIndex: 2,
    words: [],
  });
  expect(candidates[1]).toEqual({
    day: "2026-12-21",
    end: 15,
    jobId: sameConv.jobId,
    start: 10,
    turnIndex: 1,
    words: [],
  });
  expect(candidates.filter((c) => c.jobId === sameConv.jobId)).toHaveLength(2);
  expect(candidates[2]?.jobId).toBe(tieLong.jobId);
  expect(candidates[3]?.jobId).toBe(tieShort.jobId);
  expect(candidates[4]).toMatchObject({
    day: "2026-12-19",
    jobId: maybeYou.jobId,
    turnIndex: 1,
  });
  expect(candidates[5]).toMatchObject({
    day: "2026-12-19",
    jobId: maybeYou.jobId,
    turnIndex: 0,
  });

  const pickedJobs = new Set(candidates.map((c) => c.jobId));
  for (const excluded of [
    shortJob,
    overlapJob,
    mediaJob,
    quietJob,
    noAudioJob,
    recentJob,
    answeredJob,
    oldMaybe,
    guestVoice,
  ]) {
    expect(pickedJobs.has(excluded.jobId)).toBe(false);
  }

  const audioRes = await app.request(
    `/transcripts/${candidates[0]?.jobId}/audio`,
    { headers: auth }
  );
  expect(audioRes.status).toBe(200);
  expect(audioRes.headers.get("content-type")).toBe("audio/ogg");

  const { app: offApp } = buildApp({ IDENTITY_RECOGNITION: "off" });
  const offRes = await post(offApp, "/owner-voice/candidates", {
    turns: [{ jobId: sameConv.jobId, turnIndex: 2 }],
  });
  expect(CandidatesReply.parse(await offRes.json())).toEqual({
    candidates: [],
  });
});

test("confirm on an existing sample adds owner evidence without re-embedding and triggers upkeep", async () => {
  const owner = seedOwnerWithSetup();
  const { conversationId, jobId } = seedJob({
    at: NOW - 15 * MIN,
    turns: [turn("speaker_0", 2, 8)],
  });
  const sample = insertSample(conversationId, jobId, 0, 6, maybeOwnerVec);

  const { app, upkeepCalls } = buildApp();
  const res = await post(app, "/owner-voice/confirm", {
    end: 8,
    jobId,
    start: 2,
    turnIndex: 0,
  });
  expect(res.status).toBe(200);
  expect(ConfirmReply.parse(await res.json())).toEqual({
    reason: null,
    state: "added",
  });
  expect(embedCalls).toHaveLength(0);
  expect(upkeepCalls()).toBe(1);

  expect(
    env.db
      .select()
      .from(speakerAssignments)
      .where(eq(speakerAssignments.jobId, jobId))
      .get()
  ).toMatchObject({
    personId: owner.id,
    source: "owner",
    speakerLabel: "speaker_0",
    status: "person",
    turnIndex: 0,
  });
  expect(
    env.db
      .select()
      .from(voiceProfiles)
      .where(eq(voiceProfiles.sampleId, sample.id))
      .get()?.personId
  ).toBe(owner.id);

  const statusRes = await app.request("/owner-voice", { headers: auth });
  expect(await statusRes.json()).toEqual({ exemplars: 2, state: "ready" });

  // Re-confirming an answered turn refuses cleanly.
  const again = await post(app, "/owner-voice/confirm", {
    end: 8,
    jobId,
    start: 2,
    turnIndex: 0,
  });
  expect(ConfirmReply.parse(await again.json())).toEqual({
    reason: "answered",
    state: "refused",
  });
  expect(upkeepCalls()).toBe(1);
});

test("confirm on an expired sample re-embeds via /embed-ranges and treats a job with no conversation as its own exemplar group", async () => {
  const owner = seedOwnerWithSetup();
  const { conversationId, jobId } = seedJob({
    at: NOW - 3 * DAY,
    retired: true,
    turns: [turn("speaker_0", 4, 11)],
  });
  insertSample(
    conversationId,
    jobId,
    0,
    7,
    maybeOwnerVec,
    new Date(NOW - 3 * DAY)
  );
  expect(expireVoiceSamples(env.db)).toBe(1);
  expect(
    env.db
      .select()
      .from(voiceSamples)
      .where(eq(voiceSamples.jobId, jobId))
      .all()
  ).toHaveLength(0);

  const { app, upkeepCalls } = buildApp();
  const res = await post(app, "/owner-voice/confirm", {
    end: 11,
    jobId,
    start: 4,
    turnIndex: 0,
  });
  expect(res.status).toBe(200);
  expect(ConfirmReply.parse(await res.json())).toEqual({
    reason: null,
    state: "added",
  });
  expect(embedCalls).toEqual([{ priority: "interactive", ranges: [[4, 11]] }]);
  expect(upkeepCalls()).toBe(1);

  const stored = env.db
    .select()
    .from(voiceSamples)
    .where(eq(voiceSamples.jobId, jobId))
    .get();
  expect(stored?.conversationId).toBe(jobId);
  expect(stored?.durationSeconds).toBe(7);
  expect(
    stored
      ? env.db
          .select()
          .from(voiceProfiles)
          .where(eq(voiceProfiles.sampleId, stored.id))
          .get()?.personId
      : null
  ).toBe(owner.id);

  const ownerProfile = readProfiles(env.db)
    .get(`${pin.modelId}@${pin.modelRevision}`)
    ?.people.find((p) => p.personId === owner.id);
  expect(ownerProfile?.exemplars).toHaveLength(2);
  expect(ownerProfile?.conversations).toContain(jobId);

  const statusRes = await app.request("/owner-voice", { headers: auth });
  expect(await statusRes.json()).toEqual({ exemplars: 2, state: "ready" });
});

test("confirm refuses every refusal reason and writes nothing on refusal", async () => {
  const owner = seedOwnerWithSetup();
  const { app, upkeepCalls } = buildApp();
  const expectRefused = async (
    targetApp: ReturnType<typeof createApp>,
    jobId: string,
    reason: string
  ) => {
    const res = await post(targetApp, "/owner-voice/confirm", {
      end: 6,
      jobId,
      start: 0,
      turnIndex: 0,
    });
    expect(res.status).toBe(200);
    expect(ConfirmReply.parse(await res.json())).toEqual({
      reason,
      state: "refused",
    });
  };
  const at10m = NOW - 10 * MIN;
  const word = (
    start: number,
    end: number,
    text: string,
    spacing = " "
  ): Word => ({
    end,
    logprob: null,
    spacing,
    speakerId: "speaker_0",
    start,
    text,
  });

  await expectRefused(
    app,
    seedJob({ at: at10m, turns: [turn("speaker_0", 0, 1.4)] }).jobId,
    "too_short"
  );
  await expectRefused(
    app,
    seedJob({
      at: at10m,
      turns: [turn("speaker_0", 0, 8)],
      words: [
        word(0, 1.2, "hi", ""),
        word(1.2, 6.8, "long"),
        word(6.8, 8, "bye"),
      ],
    }).jobId,
    "too_short"
  );
  await expectRefused(
    app,
    seedJob({
      at: at10m,
      turns: [turn("speaker_0", 0, 6), turn("speaker_1", 1.2, 9)],
    }).jobId,
    "overlap"
  );

  const mediaJob = seedJob({ at: at10m, turns: [turn("speaker_0", 0, 6)] });
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: mediaJob.jobId,
      source: "owner",
      speakerLabel: "speaker_0",
      status: "media",
    })
    .run();
  await expectRefused(app, mediaJob.jobId, "media");

  const quietAt = NOW - 25 * MIN;
  const quietJob = seedJob({ at: quietAt, turns: [turn("speaker_0", 0, 6)] });
  env.db
    .insert(quietRanges)
    .values({
      endedAt: new Date(quietAt + 15_000),
      id: crypto.randomUUID(),
      source: "com.apple.dictation",
      startedAt: new Date(quietAt + 5000),
    })
    .run();
  await expectRefused(app, quietJob.jobId, "quiet");

  await expectRefused(
    app,
    seedJob({
      at: at10m,
      objectKey: "jobs/legacy.ogg",
      turns: [turn("speaker_0", 0, 6)],
    }).jobId,
    "quiet"
  );

  await expectRefused(
    app,
    seedJob({ at: at10m, storeBytes: false, turns: [turn("speaker_0", 0, 6)] })
      .jobId,
    "no_audio"
  );
  await expectRefused(app, crypto.randomUUID(), "no_audio");

  const answeredJob = seedJob({ at: at10m, turns: [turn("speaker_0", 0, 6)] });
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: answeredJob.jobId,
      personId: owner.id,
      source: "owner",
      speakerLabel: "speaker_0",
      status: "person",
    })
    .run();
  await expectRefused(app, answeredJob.jobId, "answered");

  const goodJob = seedJob({ at: at10m, turns: [turn("speaker_0", 0, 6)] });
  await expectRefused(
    buildApp({ IDENTITY_RECOGNITION: "off" }).app,
    goodJob.jobId,
    "model_unavailable"
  );
  embedResponse = () => new Response(null, { status: 503 });
  await expectRefused(app, goodJob.jobId, "identity_unavailable");
  embedResponse = () => Response.json({ embeddings: [null], ...pin });
  await expectRefused(app, goodJob.jobId, "identity_unavailable");

  expect(env.db.select().from(voiceSamples).all()).toHaveLength(0);
  expect(env.db.select().from(voiceProfiles).all()).toHaveLength(0);
  expect(upkeepCalls()).toBe(0);
});

test("recognized turns never add owner evidence", async () => {
  const owner = seedOwnerWithSetup();
  const { conversationId, jobId } = seedJob({
    at: NOW - 15 * MIN,
    turns: [turn("speaker_0", 0, 5), turn("speaker_0", 6, 11)],
  });
  for (const turnIndex of [0, 1]) {
    insertSample(conversationId, jobId, turnIndex, 5, ownerVec);
  }
  recognize(env.db, jobId);

  expect(
    env.db
      .select()
      .from(speakerAssignments)
      .where(eq(speakerAssignments.jobId, jobId))
      .get()
  ).toMatchObject({
    personId: owner.id,
    source: "recognized",
    status: "person",
  });
  expect(env.db.select().from(voiceProfiles).all()).toHaveLength(0);
  const { app } = buildApp();
  const statusRes = await app.request("/owner-voice", { headers: auth });
  expect(await statusRes.json()).toEqual({ exemplars: 1, state: "ready" });
});

test("with a service that only recognizes voices, a confirmed turn is embedded and makes the owner's voice ready", async () => {
  env.db.insert(people).values({ isOwner: true, name: "Avery" }).run();
  const { jobId } = seedJob({
    at: NOW - 3 * DAY,
    turns: [turn("speaker_0", 4, 11)],
  });
  const { app } = buildApp({ IDENTITY_TRANSCRIPTION: "off" });
  const read = async (): Promise<unknown> =>
    await (await app.request("/owner-voice", { headers: auth })).json();
  expect(await read()).toEqual({
    exemplars: 0,
    state: "unavailable",
    takesRecordings: false,
  });
  const res = await post(app, "/owner-voice/confirm", {
    end: 11,
    jobId,
    start: 4,
    turnIndex: 0,
  });
  expect(ConfirmReply.parse(await res.json())).toEqual({
    reason: null,
    state: "added",
  });
  expect(embedCalls).toEqual([{ priority: "interactive", ranges: [[4, 11]] }]);
  expect(await read()).toEqual({
    exemplars: 1,
    state: "ready",
    takesRecordings: false,
  });
});
