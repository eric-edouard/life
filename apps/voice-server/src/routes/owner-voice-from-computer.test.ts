// The computer's setup teaches Life the owner's voice with Life's own token: find what was just said, play it, confirm it.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";
import {
  people,
  speakerAssignments,
  transcriptionJobs,
  voiceSamples,
} from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { env, setUpRecognizeDb, v } from "../../test-support/recognize-fixture";
import {
  mapJob,
  pendantOgg,
  seedTranscript,
  testConfig,
} from "../../test-support/testing";
import { createApp } from "../app";
import { services } from "../services";
import { memoryAudioStore } from "../store/audio/audio-store";
import { setSwitches } from "../store/housekeeping/switches";
import { decodeOggWav } from "../wake/index";

setUpRecognizeDb();

const LIFE_TOKEN = "life-test-token";
const secret = "local-test-secret";
const pin = { modelId: "test/ecapa", modelRevision: "r1" };
const audio = memoryAudioStore();
const worker = Bun.serve({
  fetch(req) {
    if (new URL(req.url).pathname === "/owner-voice") {
      return Response.json(pin);
    }
    const ranges = z
      .array(z.tuple([z.number(), z.number()]))
      .parse(JSON.parse(req.headers.get("X-Ranges") ?? "[]"));
    return Response.json({
      embeddings: ranges.map(([s, e]) => ({
        durationSeconds: e - s,
        embedding: v([0, 1]),
      })),
      ...pin,
    });
  },
  hostname: "127.0.0.1",
  port: 0,
});
// Built per request: the test database opens only once the tests run.
const app = () =>
  createApp(
    services(
      testConfig("http://localhost:1", {
        IDENTITY_SECRET: secret,
        IDENTITY_URL: worker.url.href,
        LIFE_TOKEN_HASH: sha256Hex(LIFE_TOKEN),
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
        speakerUpkeep: { nightly: () => null, soon: () => undefined },
      }
    )
  );

beforeEach(() => setSwitches(env.db, { transcription: true }));
afterEach(() => audio.objects.clear());
afterAll(() => worker.stop(true));

const Answer = z.looseObject({
  state: z.string().optional(),
  wav: z.string().optional(),
});
const ask = async (path: string, body?: unknown) => {
  const res = await app().request(path, {
    body: body === undefined ? null : JSON.stringify(body),
    headers: {
      Authorization: `Bearer ${LIFE_TOKEN}`,
      "Content-Type": "application/json",
    },
    method: body === undefined ? "GET" : "POST",
  });
  return { body: Answer.parse(await res.json()), status: res.status };
};

/** A block recorded 40 seconds ago: someone else, then the sentence from 10 to 18 s, then someone else. */
function seedBlock() {
  const at = Date.now() - 40_000;
  const said = (start: number, end: number, speakerId: string) => ({
    end,
    speakerId,
    start,
    text: "hello there",
  });
  const jobId = seedTranscript(
    env.db,
    [
      said(0, 9, "speaker_1"),
      said(10, 18, "speaker_0"),
      said(19, 29, "speaker_1"),
    ],
    [],
    new Date()
  );
  const objectKey = `blocks/pendant/${jobId}.ogg`;
  const ogg = pendantOgg(30);
  env.db
    .update(transcriptionJobs)
    .set({ objectKey, sourceId: "pendant" })
    .where(eq(transcriptionJobs.id, jobId))
    .run();
  audio.objects.set(objectKey, ogg);
  mapJob(env.db, jobId, [[at, at + 30_000]]);
  return { jobId, ogg };
}

test("owner-voice-from-computer: with no known owner, a sentence said seconds ago is found, played and confirmed, and Life then knows the voice", async () => {
  const { jobId } = seedBlock();
  expect((await ask("/owner-voice")).body.state).toBe("needed");
  const found = await ask("/owner-voice/candidates", {
    exact: true,
    turns: [{ jobId, turnIndex: 1 }],
  });
  expect(found.body).toMatchObject({
    candidates: [{ end: 18, jobId, start: 10, turnIndex: 1 }],
    unavailable: [],
  });
  expect(
    (await ask(`/owner-voice/clip?jobId=${jobId}&turnIndex=1`)).status
  ).toBe(200);
  // Finding and playing save nothing: that is all "Not me" ever did.
  expect(env.db.select().from(people).all()).toEqual([]);
  expect(env.db.select().from(voiceSamples).all()).toEqual([]);
  expect(env.db.select().from(speakerAssignments).all()).toEqual([]);

  const confirmed = await ask("/owner-voice/confirm", {
    end: 18,
    jobId,
    start: 10,
    turnIndex: 1,
  });
  expect(confirmed.body).toEqual({ reason: null, state: "added" });
  expect((await ask("/owner-voice")).body).toEqual({
    exemplars: 1,
    state: "ready",
  });
});

test("owner-voice-clip-range: the clip is the offered seconds of the block and nothing around them", async () => {
  const { jobId, ogg } = seedBlock();
  const { body } = await ask(`/owner-voice/clip?jobId=${jobId}&turnIndex=1`);
  const wav = Buffer.from(body.wav ?? "", "base64");
  const whole = (await decodeOggWav(ogg, 0, 30)) ?? Buffer.alloc(0);
  const at = (seconds: number) => 44 + seconds * 32_000;
  expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
  expect(wav.length).toBe(at(8));
  expect(wav.subarray(44).equals(whole.subarray(at(10), at(18)))).toBe(true);
});

test("owner-voice-clip-only-offered: a turn the lookup would not offer has no clip", async () => {
  const { jobId } = seedBlock();
  const clip = (turnIndex: number, job = jobId) =>
    ask(`/owner-voice/clip?jobId=${job}&turnIndex=${turnIndex}`);
  env.db
    .insert(speakerAssignments)
    .values({
      jobId,
      source: "owner",
      speakerLabel: "speaker_1",
      status: "stranger",
    })
    .run();
  expect((await clip(0)).status).toBe(404);
  expect((await clip(7)).status).toBe(404);
  expect((await clip(0, crypto.randomUUID())).status).toBe(404);
  audio.objects.clear();
  expect((await clip(1)).status).toBe(404);
});
