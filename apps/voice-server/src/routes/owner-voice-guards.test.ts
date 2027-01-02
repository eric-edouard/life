import { afterAll, beforeEach, expect, setSystemTime, test } from "bun:test";

import { DAY, MIN } from "@life/server/src/core/clock";
import type { Turn, Word } from "@voice/db/schema";
import {
  conversations,
  ownerVoice,
  people,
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
import { ownerVoiceCandidates } from "../naming/index";
import { services } from "../services";
import type { AudioStore } from "../store/audio/audio-store";
import { memoryAudioStore } from "../store/audio/audio-store";
import { setSwitches } from "../store/housekeeping/switches";
import {
  expireVoiceSamples,
  openVoiceSamplesIn,
} from "../store/people/assignments";

setUpRecognizeDb();

const NOW = Date.parse("2026-12-21T12:00:00Z");
const secret = "local-test-secret";
const pin = { modelId: "test/ecapa", modelRevision: "r1" };
const ownerVec = v([0, 1]);

let sinkHits = 0;
const sink = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch() {
    sinkHits += 1;
    return Response.json({
      embeddings: [{ durationSeconds: 6, embedding: ownerVec }],
      ...pin,
    });
  },
});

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
const embedRangesSeen: [number, number][][] = [];
let embedAnswer: (
  ranges: [number, number][],
  req: Request
) => Promise<Response> | Response = defaultEmbedAnswer;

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
      embedRangesSeen.push(ranges);
      return await embedAnswer(ranges, req);
    }
    return new Response(null, { status: 404 });
  },
});

const audio = memoryAudioStore();

afterAll(async () => {
  setSystemTime();
  await worker.stop(true);
  await sink.stop(true);
});

beforeEach(() => {
  setSystemTime(new Date(NOW));
  setSwitches(env.db, { transcription: true });
  audio.objects.clear();
  sinkHits = 0;
  embedRangesSeen.length = 0;
  modelAnswer = () => Response.json(pin);
  embedAnswer = defaultEmbedAnswer;
});

const ConfirmReply = z.object({
  reason: z.string().nullable(),
  state: z.enum(["added", "refused"]),
});
const CandidatesReply = z.object({
  candidates: z.array(z.object({ jobId: z.uuid(), turnIndex: z.int() })),
});

function buildApp(store: AudioStore = audio) {
  let upkeepCalls = 0;
  const app = createApp(
    services(
      testConfig("http://localhost:1", {
        IDENTITY_SECRET: secret,
        IDENTITY_URL: worker.url.href,
      }),
      env.db,
      {
        audio: store,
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
    )
  );
  return { app, upkeepCalls: () => upkeepCalls };
}

const post = (app: ReturnType<typeof createApp>, path: string, body: unknown) =>
  app.request(path, {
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

const FullCandidatesReply = z.object({
  candidates: z.array(
    z.object({
      day: z.string(),
      end: z.number(),
      jobId: z.uuid(),
      start: z.number(),
      turnIndex: z.int(),
      words: z.array(
        z.object({ end: z.number(), start: z.number(), text: z.string() })
      ),
    })
  ),
});

function seedTurnJob(
  bytes: Uint8Array,
  {
    at = NOW - 15 * MIN,
    retired = false,
    turns = [
      { end: 8, speakerId: "speaker_0", start: 2, text: "hello there" },
    ] as Turn[],
    words = [] as Word[],
  } = {}
) {
  const jobId = seedTranscript(env.db, turns, words, new Date(at));
  const key = `blocks/pendant/${jobId}.ogg`;
  env.db
    .update(transcriptionJobs)
    .set({ objectKey: key, sourceId: "pendant" })
    .where(eq(transcriptionJobs.id, jobId))
    .run();
  audio.objects.set(key, bytes);
  mapJob(env.db, jobId, [[at, at + 60_000]]);
  const conversationId = crypto.randomUUID();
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
  return { conversationId, jobId, key };
}

function insertSample(
  job: { conversationId: string; jobId: string },
  {
    createdAt,
    durationSeconds = 6,
    embedding = ownerVec,
  }: { createdAt?: Date; durationSeconds?: number; embedding?: number[] } = {}
) {
  env.db
    .insert(voiceSamples)
    .values({
      conversationId: job.conversationId,
      ...(createdAt ? { createdAt } : {}),
      durationSeconds,
      embedding,
      jobId: job.jobId,
      modelId: pin.modelId,
      modelRevision: pin.modelRevision,
      speakerLabel: "speaker_0",
      turnIndex: 0,
    })
    .run();
}

const confirm = (
  app: ReturnType<typeof createApp>,
  jobId: string,
  start = 2,
  end = 8
) => post(app, "/owner-voice/confirm", { end, jobId, start, turnIndex: 0 });

test("confirm refuses local 307 redirects without forwarding Ogg audio or identity secret", async () => {
  seedOwner();
  const { jobId } = seedTurnJob(oggOpus(60));
  embedAnswer = () =>
    new Response(null, {
      headers: { Location: `${sink.url.href}steal` },
      status: 307,
    });

  const { app, upkeepCalls } = buildApp();
  const res = await confirm(app, jobId);
  expect(res.status).toBe(200);
  expect(ConfirmReply.parse(await res.json())).toEqual({
    reason: "identity_unavailable",
    state: "refused",
  });
  expect(sinkHits).toBe(0);
  expect(env.db.select().from(speakerAssignments).all()).toHaveLength(0);
  expect(env.db.select().from(voiceSamples).all()).toHaveLength(0);
  expect(env.db.select().from(voiceProfiles).all()).toHaveLength(0);
  expect(upkeepCalls()).toBe(0);

  modelAnswer = () =>
    new Response(null, {
      headers: { Location: `${sink.url.href}steal` },
      status: 307,
    });
  const modelRes = await confirm(app, jobId);
  expect(ConfirmReply.parse(await modelRes.json())).toEqual({
    reason: "model_unavailable",
    state: "refused",
  });
  expect(sinkHits).toBe(0);
});

test("confirm rolls back and refuses if upkeep expires the sample while awaiting audio, leaving retry unblocked", async () => {
  const owner = seedOwner();
  const job = seedTurnJob(oggOpus(60), { at: NOW - 3 * DAY, retired: true });
  insertSample(job, { createdAt: new Date(NOW - 3 * DAY) });

  let expiredCount = 0;
  const racingAudio: AudioStore = {
    ...audio,
    get: async (key) => {
      const bytes = await audio.get(key);
      if (expiredCount === 0) {
        expiredCount = expireVoiceSamples(env.db);
      }
      return bytes;
    },
  };

  const { app, upkeepCalls } = buildApp(racingAudio);
  const first = await confirm(app, job.jobId);
  expect(expiredCount).toBe(1);
  expect(first.status).toBe(200);
  expect(ConfirmReply.parse(await first.json())).toEqual({
    reason: "identity_unavailable",
    state: "refused",
  });
  expect(env.db.select().from(speakerAssignments).all()).toHaveLength(0);
  expect(env.db.select().from(voiceProfiles).all()).toHaveLength(0);
  expect(upkeepCalls()).toBe(0);

  // A subsequent confirm is not blocked by `answered`: it re-embeds and adds evidence.
  const retry = await confirm(app, job.jobId);
  expect(ConfirmReply.parse(await retry.json())).toEqual({
    reason: null,
    state: "added",
  });
  expect(env.db.select().from(voiceProfiles).all()).toHaveLength(1);
  expect(env.db.select().from(voiceProfiles).get()?.personId).toBe(owner.id);
  expect(upkeepCalls()).toBe(1);
});

test("candidates and confirm reject malformed and truncated Ogg even when an existing sample is present", async () => {
  seedOwner();
  const malformed = seedTurnJob(new Uint8Array([1, 2, 3, 4]));
  const truncated = seedTurnJob(oggOpus(5));
  for (const job of [malformed, truncated]) {
    insertSample(job);
  }

  const { app, upkeepCalls } = buildApp();
  const candRes = await post(app, "/owner-voice/candidates", {
    turns: [
      { jobId: malformed.jobId, turnIndex: 0 },
      { jobId: truncated.jobId, turnIndex: 0 },
    ],
  });
  expect(CandidatesReply.parse(await candRes.json())).toEqual({
    candidates: [],
  });

  for (const job of [malformed, truncated]) {
    const res = await confirm(app, job.jobId);
    expect(ConfirmReply.parse(await res.json())).toEqual({
      reason: "no_audio",
      state: "refused",
    });
  }
  expect(env.db.select().from(speakerAssignments).all()).toHaveLength(0);
  expect(env.db.select().from(voiceProfiles).all()).toHaveLength(0);
  expect(upkeepCalls()).toBe(0);
});

test("candidates and confirm refuse turns attributed to another person (recognized, owner-answered, or stranger) with someone_else", async () => {
  const owner = seedOwner();
  const guest = env.db
    .insert(people)
    .values({ name: "Guest" })
    .returning()
    .get();
  const assign = (
    row: Omit<typeof speakerAssignments.$inferInsert, "speakerLabel">
  ) =>
    env.db
      .insert(speakerAssignments)
      .values({ ...row, speakerLabel: "speaker_0" })
      .run();

  const recognizedOther = seedTurnJob(oggOpus(60));
  assign({
    jobId: recognizedOther.jobId,
    personId: guest.id,
    source: "recognized",
    status: "person",
  });
  const answeredOther = seedTurnJob(oggOpus(60));
  assign({
    jobId: answeredOther.jobId,
    personId: guest.id,
    source: "owner",
    status: "person",
    turnIndex: 0,
  });
  const recognizedStranger = seedTurnJob(oggOpus(60));
  assign({
    jobId: recognizedStranger.jobId,
    source: "recognized",
    status: "stranger",
  });
  const recognizedOwner = seedTurnJob(oggOpus(60));
  assign({
    jobId: recognizedOwner.jobId,
    personId: owner.id,
    source: "recognized",
    status: "person",
  });

  const { app, upkeepCalls } = buildApp();
  const candRes = await post(app, "/owner-voice/candidates", {
    turns: [
      recognizedOther,
      answeredOther,
      recognizedStranger,
      recognizedOwner,
    ].map((j) => ({ jobId: j.jobId, turnIndex: 0 })),
  });
  expect(candRes.status).toBe(200);
  expect(CandidatesReply.parse(await candRes.json())).toEqual({
    candidates: [{ jobId: recognizedOwner.jobId, turnIndex: 0 }],
  });

  for (const job of [recognizedOther, answeredOther, recognizedStranger]) {
    const res = await confirm(app, job.jobId);
    expect(res.status).toBe(200);
    expect(ConfirmReply.parse(await res.json())).toEqual({
      reason: "someone_else",
      state: "refused",
    });
  }
  expect(env.db.select().from(voiceProfiles).all()).toHaveLength(0);
  expect(upkeepCalls()).toBe(0);

  // Confirming a turn recognized as the owner still succeeds and adds evidence.
  const ownerRes = await confirm(app, recognizedOwner.jobId);
  expect(ownerRes.status).toBe(200);
  expect(ConfirmReply.parse(await ownerRes.json())).toEqual({
    reason: null,
    state: "added",
  });
  expect(env.db.select().from(voiceProfiles).all()).toHaveLength(1);
  expect(upkeepCalls()).toBe(1);
});

test("overlapping and stretched turns become their clean run with in-range words, every candidate confirms added, and identity down yields empty list", async () => {
  seedOwner();
  const word = (
    start: number,
    end: number,
    text: string,
    speakerId = "speaker_0"
  ): Word => ({
    end,
    logprob: null,
    spacing: " ",
    speakerId,
    start,
    text,
  });

  // 1. Overlapping turn cut down to its clean run [0.2, 6.8]; word crossing into overlap [6.9, 9.5] is dropped.
  const cutOverlap = seedTurnJob(oggOpus(60), {
    at: NOW - 12 * MIN,
    turns: [
      {
        end: 10,
        speakerId: "speaker_0",
        start: 0,
        text: "Hey Life check weather now",
      },
      { end: 12, speakerId: "speaker_1", start: 7, text: "excuse me" },
    ],
    words: [
      word(0.2, 2, "Hey"),
      word(2.1, 4, "Life"),
      word(4.1, 6.8, "weather"),
      word(6.9, 9.5, "now"),
      word(7.1, 9, "excuse", "speaker_1"),
    ],
  });

  // 2. Overlapping turn whose clean run is under 1.5 s (1.4 s) -> excluded from candidates even for an established owner (#6672).
  const shortOverlap = seedTurnJob(oggOpus(60), {
    at: NOW - 14 * MIN,
    turns: [
      { end: 6, speakerId: "speaker_0", start: 0, text: "short" },
      { end: 9, speakerId: "speaker_1", start: 1.4, text: "interrupt" },
    ],
  });

  // 3. Stretched word cut out, keeping clean run [5.0, 9.5] and only words in that run.
  const stretched = seedTurnJob(oggOpus(60), {
    at: NOW - 16 * MIN,
    turns: [
      { end: 10, speakerId: "speaker_0", start: 0, text: "um hey life timer" },
    ],
    words: [
      word(0, 1, "um"),
      word(1.2, 4.8, "stretched"),
      word(5, 6.5, "hey"),
      word(6.6, 8, "life"),
      word(8.1, 9.5, "timer"),
    ],
  });

  // 4. Clean turn with an existing sample.
  const existing = seedTurnJob(oggOpus(60), {
    at: NOW - 18 * MIN,
    turns: [
      { end: 8, speakerId: "speaker_0", start: 2, text: "good morning friend" },
    ],
    words: [
      word(2.1, 4.2, "good"),
      word(4.3, 6.1, "morning"),
      word(6.2, 7.8, "friend"),
    ],
  });
  insertSample(existing);

  const { app } = buildApp();
  const candRes = await post(app, "/owner-voice/candidates", {
    turns: [
      { jobId: cutOverlap.jobId, turnIndex: 0 },
      { jobId: shortOverlap.jobId, turnIndex: 0 },
      { jobId: stretched.jobId, turnIndex: 0 },
      { jobId: existing.jobId, turnIndex: 0 },
    ],
  });
  expect(candRes.status).toBe(200);
  const { candidates } = FullCandidatesReply.parse(await candRes.json());

  expect(candidates.map((c) => c.jobId)).toEqual([
    cutOverlap.jobId,
    stretched.jobId,
    existing.jobId,
  ]);
  expect(candidates[0]).toMatchObject({
    end: 6.8,
    jobId: cutOverlap.jobId,
    start: 0.2,
    words: [
      { end: 2, start: 0.2, text: "Hey" },
      { end: 4, start: 2.1, text: "Life" },
      { end: 6.8, start: 4.1, text: "weather" },
    ],
  });
  expect(candidates[1]).toMatchObject({
    end: 9.5,
    jobId: stretched.jobId,
    start: 5,
    words: [
      { end: 6.5, start: 5, text: "hey" },
      { end: 8, start: 6.6, text: "life" },
      { end: 9.5, start: 8.1, text: "timer" },
    ],
  });

  // Every word is strictly inside its candidate's clip range.
  for (const c of candidates) {
    for (const w of c.words) {
      expect(w.start).toBeGreaterThanOrEqual(c.start);
      expect(w.end).toBeGreaterThanOrEqual(w.start);
      expect(w.end).toBeLessThanOrEqual(c.end);
    }
  }

  // Pre-embedding stays strictly in memory: candidates writes nothing to SQLite (only the seeded `existing` row).
  expect(embedRangesSeen).toEqual([[[0.2, 6.8]], [[5, 9.5]]]);
  expect(
    env.db
      .select({ jobId: voiceSamples.jobId })
      .from(voiceSamples)
      .all()
      .map((r) => r.jobId)
  ).toEqual([existing.jobId]);
  expect(env.db.select().from(speakerAssignments).all()).toHaveLength(0);
  expect(env.db.select().from(voiceProfiles).all()).toHaveLength(0);

  // Every returned candidate confirms `added` using the in-memory prepared vector (0 extra embed calls) and persists then.
  for (const c of candidates) {
    const res = await post(app, "/owner-voice/confirm", {
      end: c.end,
      jobId: c.jobId,
      start: c.start,
      turnIndex: c.turnIndex,
    });
    expect(res.status).toBe(200);
    expect(ConfirmReply.parse(await res.json())).toEqual({
      reason: null,
      state: "added",
    });
  }
  expect(embedRangesSeen).toEqual([[[0.2, 6.8]], [[5, 9.5]]]);
  expect(env.db.select().from(voiceSamples).all()).toHaveLength(3);

  // Passing a stale/mismatched range (> 50 ms off) recomputes server-side and embeds the clean run.
  embedRangesSeen.length = 0;
  const mismatched = seedTurnJob(oggOpus(60), {
    at: NOW - 20 * MIN,
    turns: [
      { end: 10, speakerId: "speaker_0", start: 0, text: "clean part" },
      { end: 12, speakerId: "speaker_1", start: 7, text: "other" },
    ],
  });
  const misRes = await post(app, "/owner-voice/confirm", {
    end: 10,
    jobId: mismatched.jobId,
    start: 0,
    turnIndex: 0,
  });
  expect(ConfirmReply.parse(await misRes.json())).toEqual({
    reason: null,
    state: "added",
  });
  expect(embedRangesSeen).toEqual([[[0, 7]]]);

  // Identity down (503 on /owner-voice) -> empty candidate list even for a valid turn.
  const validTurn = seedTurnJob(oggOpus(60), { at: NOW - 22 * MIN });
  modelAnswer = () => new Response(null, { status: 503 });
  const downRes = await post(app, "/owner-voice/candidates", {
    turns: [{ jobId: validTurn.jobId, turnIndex: 0 }],
  });
  expect(FullCandidatesReply.parse(await downRes.json())).toEqual({
    candidates: [],
  });

  // Transcription paused -> expired turn cannot be embedded, so candidates returns empty.
  modelAnswer = () => Response.json(pin);
  setSwitches(env.db, { transcription: false });
  const pausedRes = await post(app, "/owner-voice/candidates", {
    turns: [{ jobId: validTurn.jobId, turnIndex: 0 }],
  });
  expect(FullCandidatesReply.parse(await pausedRes.json())).toEqual({
    candidates: [],
  });
});

test("review-fix regressions: 16 kHz boundary, overlap sample re-embed, busy queue drop, required start/end, bounded Maybe-you", async () => {
  seedOwner();
  const guestVec = v([2, 1]);
  const { app } = buildApp();

  // 1. Before any >=3 s owner sample exists (#6672), [1.031, 4.031] truncates to 47,999 samples at 16 kHz -> excluded from candidates and confirm too_short.
  env.db.delete(ownerVoice).run();
  const boundary = seedTurnJob(oggOpus(60), {
    at: NOW - 10 * MIN,
    turns: [{ end: 4.031, speakerId: "speaker_0", start: 1.031, text: "edge" }],
  });
  const narrow = seedTurnJob(oggOpus(60), {
    at: NOW - 11 * MIN,
    turns: [
      { end: 4.061, speakerId: "speaker_0", start: 1.031, text: "tight" },
    ],
  });
  const safe = seedTurnJob(oggOpus(60), {
    at: NOW - 12 * MIN,
    turns: [{ end: 4.081, speakerId: "speaker_0", start: 1.031, text: "safe" }],
  });
  const edgeCands = FullCandidatesReply.parse(
    await (
      await post(app, "/owner-voice/candidates", {
        turns: [boundary, narrow, safe].map((j) => ({
          jobId: j.jobId,
          turnIndex: 0,
        })),
      })
    ).json()
  );
  expect(edgeCands.candidates.map((c) => c.jobId)).toEqual([safe.jobId]);
  expect(
    ConfirmReply.parse(
      await (
        await post(app, "/owner-voice/confirm", {
          end: 4.031,
          jobId: boundary.jobId,
          start: 1.031,
          turnIndex: 0,
        })
      ).json()
    )
  ).toEqual({ reason: "too_short", state: "refused" });
  expect(
    ConfirmReply.parse(
      await (
        await post(app, "/owner-voice/confirm", {
          end: 4.081,
          jobId: safe.jobId,
          start: 1.031,
          turnIndex: 0,
        })
      ).json()
    )
  ).toEqual({ reason: null, state: "added" });

  // 2. Cached sample of an overlapping turn (400 ms guest overlap) is NOT reused; clean range [0, 7] is re-embedded.
  embedRangesSeen.length = 0;
  const overlapped = seedTurnJob(oggOpus(60), {
    at: NOW - 15 * MIN,
    turns: [
      { end: 7.4, speakerId: "speaker_0", start: 0, text: "owner with tail" },
      { end: 9, speakerId: "speaker_1", start: 7, text: "guest overlap" },
    ],
  });
  insertSample(overlapped, { durationSeconds: 7.4, embedding: guestVec });
  expect(
    ConfirmReply.parse(
      await (await confirm(app, overlapped.jobId, 0, 7)).json()
    )
  ).toEqual({ reason: null, state: "added" });
  expect(embedRangesSeen).toEqual([[[0, 7]]]);
  const replaced = env.db
    .select()
    .from(voiceSamples)
    .where(eq(voiceSamples.jobId, overlapped.jobId))
    .get();
  expect(replaced?.durationSeconds).toBe(7);
  expect(replaced?.embedding).toEqual(ownerVec);

  // 3. Busy /embed-ranges (503) during candidates drops unembedded turns after 1 attempt, keeping exact-bounds cached turns.
  embedRangesSeen.length = 0;
  const unembeddedA = seedTurnJob(oggOpus(60), { at: NOW - 16 * MIN });
  const unembeddedB = seedTurnJob(oggOpus(60), { at: NOW - 17 * MIN });
  const cachedClean = seedTurnJob(oggOpus(60), { at: NOW - 18 * MIN });
  insertSample(cachedClean);
  embedAnswer = () => new Response(null, { status: 503 });
  const busyCands = CandidatesReply.parse(
    await (
      await post(app, "/owner-voice/candidates", {
        turns: [unembeddedA, unembeddedB, cachedClean].map((j) => ({
          jobId: j.jobId,
          turnIndex: 0,
        })),
      })
    ).json()
  );
  expect(busyCands.candidates).toEqual([
    { jobId: cachedClean.jobId, turnIndex: 0 },
  ]);
  expect(embedRangesSeen).toHaveLength(1);

  // 4. Confirm requires start and end (missing bounds -> 400).
  const missingBounds = await post(app, "/owner-voice/confirm", {
    jobId: cachedClean.jobId,
    turnIndex: 0,
  });
  expect(missingBounds.status).toBe(400);

  // 5. openVoiceSamplesIn bounds the 30-day Maybe-you scan newest first.
  const older = seedTurnJob(oggOpus(60), { at: NOW - 5 * DAY });
  const newer = seedTurnJob(oggOpus(60), { at: NOW - 2 * DAY });
  for (const job of [older, newer]) {
    insertSample(job);
  }
  const bounded = openVoiceSamplesIn(
    env.db,
    [new Date(NOW - 30 * DAY), new Date(NOW)],
    pin,
    2
  );
  expect(bounded.map((s) => s.jobId)).toEqual([cachedClean.jobId, newer.jobId]);
});

test("candidates stops embedding at the shared deadline and returns already-prepared clips without DB writes", async () => {
  seedOwner();
  const fast = seedTurnJob(oggOpus(60), { at: NOW - 10 * MIN });
  const slow = seedTurnJob(oggOpus(60), { at: NOW - 11 * MIN });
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
  const picked = await ownerVoiceCandidates(
    {
      audio,
      config: cfg,
      db: env.db,
      embedBudgetMs: 120,
    },
    [
      { jobId: fast.jobId, turnIndex: 0 },
      { jobId: slow.jobId, turnIndex: 0 },
    ],
    new AbortController().signal
  );
  expect(performance.now() - started).toBeLessThan(350);
  expect(picked.map((c) => c.jobId)).toEqual([fast.jobId]);
  expect(env.db.select().from(voiceSamples).all()).toHaveLength(0);
});
