import { afterAll, beforeEach, expect, setSystemTime, test } from "bun:test";

import { DAY, MIN } from "@life/server/src/core/clock";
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

import { createApp } from "../app";
import { services } from "../services";
import { expireVoiceSamples } from "../store/assignments";
import type { AudioStore } from "../store/audio-store";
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

let modelAnswer: () => Response = () => Response.json(pin);
let embedAnswer: (ranges: [number, number][]) => Response = (ranges) =>
  Response.json({
    embeddings: ranges.map(([s, e]) => ({
      durationSeconds: Math.min(30, e - s),
      embedding: ownerVec,
    })),
    ...pin,
  });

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
      return embedAnswer(ranges);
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
  modelAnswer = () => Response.json(pin);
  embedAnswer = (ranges) =>
    Response.json({
      embeddings: ranges.map(([s, e]) => ({
        durationSeconds: Math.min(30, e - s),
        embedding: ownerVec,
      })),
      ...pin,
    });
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

function seedTurnJob(
  bytes: Uint8Array,
  { at = NOW - 15 * MIN, retired = false } = {}
) {
  const jobId = seedTranscript(
    env.db,
    [{ end: 8, speakerId: "speaker_0", start: 2, text: "hello there" }],
    [],
    new Date(at)
  );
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

test("confirm refuses local 307 redirects without forwarding Ogg audio or identity secret", async () => {
  seedOwner();
  const { jobId } = seedTurnJob(oggOpus(60));
  embedAnswer = () =>
    new Response(null, {
      headers: { Location: `${sink.url.href}steal` },
      status: 307,
    });

  const { app, upkeepCalls } = buildApp();
  const res = await post(app, "/owner-voice/confirm", { jobId, turnIndex: 0 });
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
  const modelRes = await post(app, "/owner-voice/confirm", {
    jobId,
    turnIndex: 0,
  });
  expect(ConfirmReply.parse(await modelRes.json())).toEqual({
    reason: "model_unavailable",
    state: "refused",
  });
  expect(sinkHits).toBe(0);
});

test("confirm rolls back and refuses if upkeep expires the sample while awaiting audio, leaving retry unblocked", async () => {
  const owner = seedOwner();
  const { conversationId, jobId } = seedTurnJob(oggOpus(60), {
    at: NOW - 3 * DAY,
    retired: true,
  });
  env.db
    .insert(voiceSamples)
    .values({
      conversationId,
      createdAt: new Date(NOW - 3 * DAY),
      durationSeconds: 6,
      embedding: ownerVec,
      jobId,
      modelId: pin.modelId,
      modelRevision: pin.modelRevision,
      speakerLabel: "speaker_0",
      turnIndex: 0,
    })
    .run();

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
  const first = await post(app, "/owner-voice/confirm", {
    jobId,
    turnIndex: 0,
  });
  expect(expiredCount).toBe(1);
  expect(first.status).toBe(200);
  expect(ConfirmReply.parse(await first.json())).toEqual({
    reason: "identity_unavailable",
    state: "refused",
  });
  // No assignment or evidence survived the refusal.
  expect(env.db.select().from(speakerAssignments).all()).toHaveLength(0);
  expect(env.db.select().from(voiceProfiles).all()).toHaveLength(0);
  expect(upkeepCalls()).toBe(0);

  // A subsequent confirm is not blocked by `answered`: it re-embeds and adds evidence.
  const retry = await post(app, "/owner-voice/confirm", {
    jobId,
    turnIndex: 0,
  });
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
    env.db
      .insert(voiceSamples)
      .values({
        conversationId: job.conversationId,
        durationSeconds: 6,
        embedding: ownerVec,
        jobId: job.jobId,
        modelId: pin.modelId,
        modelRevision: pin.modelRevision,
        speakerLabel: "speaker_0",
        turnIndex: 0,
      })
      .run();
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
    const res = await post(app, "/owner-voice/confirm", {
      jobId: job.jobId,
      turnIndex: 0,
    });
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

  const recognizedOther = seedTurnJob(oggOpus(60));
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: recognizedOther.jobId,
      personId: guest.id,
      source: "recognized",
      speakerLabel: "speaker_0",
      status: "person",
    })
    .run();

  const answeredOther = seedTurnJob(oggOpus(60));
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: answeredOther.jobId,
      personId: guest.id,
      source: "owner",
      speakerLabel: "speaker_0",
      status: "person",
      turnIndex: 0,
    })
    .run();

  const recognizedStranger = seedTurnJob(oggOpus(60));
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: recognizedStranger.jobId,
      source: "recognized",
      speakerLabel: "speaker_0",
      status: "stranger",
    })
    .run();

  const recognizedOwner = seedTurnJob(oggOpus(60));
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: recognizedOwner.jobId,
      personId: owner.id,
      source: "recognized",
      speakerLabel: "speaker_0",
      status: "person",
    })
    .run();

  const { app, upkeepCalls } = buildApp();
  const candRes = await post(app, "/owner-voice/candidates", {
    turns: [
      { jobId: recognizedOther.jobId, turnIndex: 0 },
      { jobId: answeredOther.jobId, turnIndex: 0 },
      { jobId: recognizedStranger.jobId, turnIndex: 0 },
      { jobId: recognizedOwner.jobId, turnIndex: 0 },
    ],
  });
  expect(candRes.status).toBe(200);
  expect(CandidatesReply.parse(await candRes.json())).toEqual({
    candidates: [{ jobId: recognizedOwner.jobId, turnIndex: 0 }],
  });

  for (const job of [recognizedOther, answeredOther, recognizedStranger]) {
    const res = await post(app, "/owner-voice/confirm", {
      jobId: job.jobId,
      turnIndex: 0,
    });
    expect(res.status).toBe(200);
    expect(ConfirmReply.parse(await res.json())).toEqual({
      reason: "someone_else",
      state: "refused",
    });
  }
  expect(env.db.select().from(voiceProfiles).all()).toHaveLength(0);
  expect(upkeepCalls()).toBe(0);

  // Confirming a turn recognized as the owner still succeeds and adds evidence.
  const ownerRes = await post(app, "/owner-voice/confirm", {
    jobId: recognizedOwner.jobId,
    turnIndex: 0,
  });
  expect(ownerRes.status).toBe(200);
  expect(ConfirmReply.parse(await ownerRes.json())).toEqual({
    reason: null,
    state: "added",
  });
  expect(env.db.select().from(voiceProfiles).all()).toHaveLength(1);
  expect(upkeepCalls()).toBe(1);
});
