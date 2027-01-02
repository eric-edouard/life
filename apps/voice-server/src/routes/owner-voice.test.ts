import { afterAll, expect, test } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";
import {
  ownerVoice,
  people,
  transcripts,
  voiceProfiles,
  voiceSamples,
} from "@voice/db/schema";
import { z } from "zod";

import {
  auth,
  conversation,
  enroll,
  env,
  setUpRecognizeDb,
  speakersOf,
  transcript,
  turn,
  v,
} from "../../test-support/recognize-fixture";
import { pendantOgg, testConfig } from "../../test-support/testing";
import { createApp } from "../app";
import { services } from "../services";
import { merge, recognize } from "../speakers/index";

setUpRecognizeDb();
const secret = "local-test-secret";
const pin = { modelId: "test/ecapa", modelRevision: "r1" };
const good = { ...pin, durationSeconds: 9, embedding: v([0, 1]) };
const secondGood = {
  ...pin,
  durationSeconds: 11,
  embedding: v([0, 0.9], [1, 0.436]),
};
let answer: () => Response | Promise<Response> = () => Response.json(good);
let uploads = 0;
const worker = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (
      req.headers.get("X-Identity-Secret") !== secret ||
      new URL(req.url).pathname !== "/owner-voice"
    ) {
      return new Response(null, { status: 401 });
    }
    if (req.method === "GET") {
      return Response.json(pin);
    }
    if (req.headers.get("X-Priority") !== "interactive") {
      return new Response(null, { status: 503 });
    }
    await req.arrayBuffer();
    uploads++;
    return await answer();
  },
});
afterAll(() => worker.stop(true));

const OwnerVoiceReply = z.object({
  exemplars: z.int().min(0),
  state: z.string(),
  takesRecordings: z.literal(false).optional(),
});

function client(extra: Record<string, string> = {}) {
  let upkeepCalls = 0;
  const app = createApp(
    services(
      testConfig("http://localhost:1", {
        IDENTITY_URL: worker.url.href,
        IDENTITY_SECRET: secret,
        READ_TOKEN_HASH: sha256Hex("reader"),
        ...extra,
      }),
      env.db,
      {
        speakerUpkeep: {
          nightly: () => null,
          soon: () => {
            upkeepCalls += 1;
          },
        },
      }
    )
  );
  const call = async (
    body?: Uint8Array,
    headers: { Authorization: string } = auth,
    signal?: AbortSignal
  ) => {
    const res = await app.request("/owner-voice", {
      method: body ? "POST" : "GET",
      body: body?.slice(),
      headers: { ...headers, "Content-Type": "audio/ogg" },
      signal,
    });
    if (!res.ok) {
      return res.status;
    }
    return OwnerVoiceReply.parse(await res.json());
  };
  return Object.assign(call, {
    app,
    upkeepCalls: () => upkeepCalls,
  });
}
const audio = pendantOgg(12);
const secondAudio = pendantOgg(10);

test("device setup adds multiple samples, deduplicates identical retries, and reports exemplars", async () => {
  const call = client();
  const before = uploads;
  answer = () => Response.json(good);
  expect(await call()).toEqual({ exemplars: 0, state: "needed" });
  expect(await call(audio)).toEqual({ exemplars: 1, state: "ready" });
  expect(uploads - before).toBe(1);
  expect(call.upkeepCalls()).toBe(1);
  expect(await call()).toEqual({ exemplars: 1, state: "ready" });

  // Identical retry adds no duplicate row, skips re-embedding, and triggers no upkeep.
  expect(await call(audio)).toEqual({ exemplars: 1, state: "ready" });
  expect(uploads - before).toBe(1);
  expect(env.db.select().from(ownerVoice).all()).toHaveLength(1);
  expect(call.upkeepCalls()).toBe(1);

  // Second distinct setup upload adds another row and increments exemplars.
  answer = () => Response.json(secondGood);
  expect(await call(secondAudio)).toEqual({ exemplars: 2, state: "ready" });
  expect(uploads - before).toBe(2);
  expect(env.db.select().from(ownerVoice).all()).toHaveLength(2);
  expect(call.upkeepCalls()).toBe(2);

  expect(env.db.select().from(transcripts).all()).toHaveLength(0);
  const owners = env.db.select().from(people).all();
  expect(owners).toHaveLength(1);
  expect(owners[0]?.isOwner).toBe(true);
  const job = conversation(good.embedding, v([1, 1]));
  recognize(env.db, job);
  expect(speakersOf(job).map((s) => s.personId)).toEqual([
    owners[0]?.id ?? null,
    null,
  ]);
});

test("reject non-device, disabled, remote, oversized and invalid requests before processing", async () => {
  const before = uploads;
  const call = client();
  for (const body of [undefined, audio]) {
    expect(await call(body, { Authorization: "Bearer reader" })).toBe(403);
    expect(await call(body, { Authorization: "Bearer unknown" })).toBe(401);
    expect(await client({ IDENTITY_RECOGNITION: "off" })(body)).toEqual({
      exemplars: 0,
      state: "unavailable",
    });
    expect(
      await client({ IDENTITY_URL: "https://speech.invalid" })(body)
    ).toEqual({
      exemplars: 0,
      state: "unavailable",
    });
  }
  expect(await call(new Uint8Array(1024 * 1024 + 1))).toBe(413);
  for (const body of [pendantOgg(7), pendantOgg(21), new Uint8Array(40)]) {
    expect(await call(body)).toEqual({ exemplars: 0, state: "retry" });
  }
  expect(uploads).toBe(before);
});

test("a service that only recognizes voices takes no sample, and still says a known voice is ready", async () => {
  const recognizing = client({ IDENTITY_TRANSCRIPTION: "off" });
  const before = uploads;
  for (const body of [undefined, audio]) {
    expect(await recognizing(body)).toEqual({
      exemplars: 0,
      state: "unavailable",
      takesRecordings: false,
    });
  }
  answer = () => Response.json(good);
  expect(await client()(audio)).toEqual({ exemplars: 1, state: "ready" });
  expect(await recognizing()).toEqual({
    exemplars: 1,
    state: "ready",
    takesRecordings: false,
  });
  expect(await recognizing(secondAudio)).toEqual({
    exemplars: 1,
    state: "unavailable",
    takesRecordings: false,
  });
  expect(uploads - before).toBe(1);
  // Not running: whether it takes recordings is not what is wrong.
  const stopped = client({
    IDENTITY_TRANSCRIPTION: "off",
    IDENTITY_URL: "http://127.0.0.1:1",
  });
  expect(await stopped()).toEqual({ exemplars: 0, state: "unavailable" });
});

test("refuse uncertain, invalid or incompatible features and ambiguous owners", async () => {
  const call = client();
  for (const features of [
    { retry: true },
    { ...good, embedding: [1] },
    { ...good, durationSeconds: 2 },
    { ...good, modelRevision: "other" },
  ]) {
    answer = () => Response.json(features);
    expect(await call(audio)).toEqual({
      exemplars: 0,
      state: "retry" in features ? "retry" : "unavailable",
    });
  }
  answer = () => new Response(null, { status: 503 });
  expect(await call(audio)).toEqual({ exemplars: 0, state: "busy" });
  expect(env.db.select().from(people).all()).toHaveLength(0);
  env.db
    .insert(people)
    .values([
      { name: "One", isOwner: true },
      { name: "Two", isOwner: true },
    ])
    .run();
  expect(await call(audio)).toEqual({ exemplars: 0, state: "unavailable" });
  expect(env.db.select().from(ownerVoice).all()).toHaveLength(0);
});

test("overlapping saves and cancellation leave the existing owner intact", async () => {
  const owner = env.db
    .insert(people)
    .values({ name: "Original", isOwner: true })
    .returning()
    .get();
  const call = client();
  const abort = new AbortController();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<Response>();
  answer = () => {
    started.resolve();
    return finish.promise;
  };
  const pending = call(audio, auth, abort.signal);
  await started.promise;
  expect(await call(audio)).toEqual({ exemplars: 0, state: "busy" });
  abort.abort();
  finish.resolve(Response.json(good));
  expect(await pending).toEqual({ exemplars: 0, state: "busy" });
  expect(env.db.select().from(ownerVoice).all()).toHaveLength(0);
  answer = () => Response.json(good);
  expect(await call(audio)).toEqual({ exemplars: 1, state: "ready" });
  expect(env.db.select().from(people).all()).toEqual([owner]);
  const guest = env.db
    .insert(people)
    .values({ name: "Guest" })
    .returning()
    .get();
  expect(merge(env.db, guest.id, owner.id)).toBeNull();
  expect(await call()).toEqual({ exemplars: 1, state: "ready" });
});

test("an owner with earlier conversation evidence can still add setup samples and counts distinct exemplars for the current model", async () => {
  const { jobId, personId } = await enroll("Original", good.embedding);
  env.db.update(people).set({ isOwner: true }).run();
  const rows = speakersOf(jobId);

  // Add a short (< 3 s) evidence sample and an older-model sample in other conversations: neither counts.
  const shortJob = transcript([turn("speaker_0", 0, 2)]);
  const shortSample = env.db
    .insert(voiceSamples)
    .values({
      conversationId: crypto.randomUUID(),
      durationSeconds: 2,
      embedding: good.embedding,
      jobId: shortJob,
      modelId: pin.modelId,
      modelRevision: pin.modelRevision,
      speakerLabel: "speaker_0",
      turnIndex: 0,
    })
    .returning()
    .get();
  const oldModelJob = transcript([turn("speaker_0", 0, 5)]);
  const oldModelSample = env.db
    .insert(voiceSamples)
    .values({
      conversationId: crypto.randomUUID(),
      durationSeconds: 5,
      embedding: good.embedding,
      jobId: oldModelJob,
      modelId: pin.modelId,
      modelRevision: "old-rev",
      speakerLabel: "speaker_0",
      turnIndex: 0,
    })
    .returning()
    .get();
  env.db
    .insert(voiceProfiles)
    .values([
      { personId, sampleId: shortSample.id },
      { personId, sampleId: oldModelSample.id },
    ])
    .run();

  const call = client();
  answer = () => Response.json(good);
  expect(await call()).toEqual({ exemplars: 1, state: "ready" });
  expect(await call(audio)).toEqual({ exemplars: 2, state: "ready" });
  expect(speakersOf(jobId)).toEqual(rows);
  expect(env.db.select().from(ownerVoice).all()).toHaveLength(1);
});
