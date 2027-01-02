import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { clock, MIN } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import { speechFragments, transcriptionJobs } from "@voice/db/schema";
import { z } from "zod";

import {
  fakeMai,
  maiTranscript,
  OWNER_TOKEN,
  seedConversation,
  testConfig,
  testDb,
} from "../test-support/testing";
import { createApp } from "./app";
import { oggOpusSeconds } from "./cut/audio";
import { services } from "./services";
import { memoryAudioStore } from "./store/audio/audio-store";
import { setSwitches } from "./store/housekeeping/switches";

// M2c end-to-end synthetic phone-to-voice-server-to-words handoff proof:
//   1. Queued synthetic Omi speech uploaded after hosted-address selection reaches the voice server,
//      deduplicates cleanly on BLE/upload retry (zero duplicate audio writes or rows), cuts into a
//      transcription job, and produces visible transcribed words on `GET /turns/latest`.
//   2. 7-minute audio flow / 20-minute-old "Just heard" boundary: distinguishes passage capture time
//      from queued delivery/transcription latency and transcription-off status without falsifying "Just heard".

const fake = fakeMai();
const audioStore = memoryAudioStore();
let env: ReturnType<typeof testDb>;

beforeAll(() => {
  env = testDb();
});

afterAll(async () => {
  env.drop();
  await fake.server.stop(true);
});

beforeEach(() => {
  env.reset();
  setSwitches(env.db, { transcriber: "mai", transcription: true });
  audioStore.objects.clear();
  audioStore.writes = 0;
  fake.calls.length = 0;
  fake.respond = () => Response.json(maiTranscript);
});

const SOURCE = "omi-pendant";
const auth = { Authorization: `Bearer ${OWNER_TOKEN}` };

const dir = new URL("../../../fixtures/fragments/", import.meta.url);
const fixture = z
  .object({
    fragments: z.array(
      z.object({
        file: z.string(),
        segments: z.array(z.tuple([z.number(), z.number()])),
      })
    ),
    separatorMs: z.number(),
  })
  .parse(await Bun.file(new URL("fragments.json", dir)).json());

const sample = fixture.fragments[0];
if (sample === undefined) {
  throw new Error("fixtures/fragments/fragments.json missing fragment 0");
}
const sampleAudio = await Bun.file(new URL(sample.file, dir)).bytes();
const sampleDuration = oggOpusSeconds(sampleAudio);

const LatestTurnsResponse = z.object({
  passages: z.array(
    z.object({
      startAt: z.string(),
      turns: z.array(z.object({ text: z.string() })),
    })
  ),
  wordless: z.object({
    blockedBy: z.string().nullable().optional(),
    queuedSeconds: z.number(),
    waitingSince: z.string().nullable().optional(),
  }),
});

function buildApp() {
  const s = services(
    testConfig(`http://localhost:${fake.server.port}`, {
      LIFE_CLOUD_SPEECH_SCOPE: "mai",
    }),
    env.db,
    { audio: audioStore }
  );
  return { app: createApp(s), s };
}

function makeUploadForm(
  pages: [number, number][],
  segments: [number, number][]
) {
  const form = new FormData();
  form.append("audio", new File([sampleAudio], "omi-queued.ogg"));
  form.append(
    "metadata",
    JSON.stringify({
      audioSha256: sha256Hex(sampleAudio),
      durationSeconds: sampleDuration,
      map: { segments, separatorMs: fixture.separatorMs },
      pages,
    })
  );
  return form;
}

test("queued synthetic Omi audio deduplicates on retry and transcribes to words on GET /turns/latest", async () => {
  const { app, s } = buildApp();
  const baseMs = clock().getTime() - 60_000;
  const shiftedSegments: [number, number][] = sample.segments.map(
    ([start, end]) => [
      baseMs + (start - (sample.segments[0]?.[0] ?? 0)),
      baseMs + (end - (sample.segments[0]?.[0] ?? 0)),
    ]
  );
  const lastSegmentEnd = shiftedSegments.at(-1)?.[1] ?? baseMs + 5000;

  // 1. Initial upload after hosted-address selection.
  const first = await app.request(`/sources/${SOURCE}/speech/1`, {
    body: makeUploadForm([[1, 10]], shiftedSegments),
    headers: auth,
    method: "PUT",
  });
  expect(first.status).toBe(200);

  // 2. Identical retry (simulating BLE suspension / reconnect) must be idempotent with zero duplicate writes.
  const retry = await app.request(`/sources/${SOURCE}/speech/1`, {
    body: makeUploadForm([[1, 10]], shiftedSegments),
    headers: auth,
    method: "PUT",
  });
  expect(retry.status).toBe(200);
  expect(audioStore.writes).toBe(1);
  expect(env.db.select().from(speechFragments).all()).toHaveLength(1);

  // 3. Report timeline past fragment end so cutter closes the block and transcriber produces words.
  const timelineRes = await app.request(`/sources/${SOURCE}/timeline`, {
    body: JSON.stringify({
      heardThrough: new Date(lastSegmentEnd + 5 * MIN).toISOString(),
      sentThrough: new Date(lastSegmentEnd + 5 * MIN).toISOString(),
      spans: [],
    }),
    headers: { ...auth, "Content-Type": "application/json" },
    method: "PUT",
  });
  expect(timelineRes.status).toBe(200);

  await s.worker.work();
  await s.worker.stop();

  const latestRes = await app.request("/turns/latest", { headers: auth });
  expect(latestRes.status).toBe(200);
  const latest = LatestTurnsResponse.parse(await latestRes.json());
  const words = latest.passages
    .flatMap((p) => p.turns)
    .map((t) => t.text)
    .join(" ");
  expect(words.trim().length).toBeGreaterThan(0);
  expect(latest.wordless.queuedSeconds).toBe(0);
  expect(fake.calls.length).toBe(1);
});

test("20-minute-old Just heard stays distinct from 7-minute queued transcription backlog and transcription-off block", async () => {
  const { app } = buildApp();
  const now = clock().getTime();
  const twentyMinAgo = now - 20 * MIN;

  // Seed an older transcribed passage captured 20 minutes ago.
  seedConversation(
    env.db,
    [
      {
        end: 6,
        speakerId: "owner",
        start: 0,
        text: "Earlier synthetic utterance from twenty minutes ago.",
      },
    ],
    { at: twentyMinAgo, ms: 6000 }
  );

  // Turn transcription off and enqueue a 7-minute (420 s) pending job received 2 minutes ago.
  setSwitches(env.db, { transcription: false });
  env.db
    .insert(transcriptionJobs)
    .values({
      audioSha256: randomUUID(),
      billableSeconds: 420,
      createdAt: new Date(now - 2 * MIN),
      preparedDurationSeconds: 420,
      settings: { keyterms: [], languageCode: null, numSpeakers: null },
      settingsHash: randomUUID(),
      state: "queued",
    })
    .run();

  const res = await app.request("/turns/latest", { headers: auth });
  expect(res.status).toBe(200);
  const latest = LatestTurnsResponse.parse(await res.json());

  // The older passage remains visible with its true ~20-minute-old capture timestamp (`startAt`),
  // while `wordless` explicitly surfaces the 7-minute queued backlog waiting since ~2 minutes ago
  // (distinguishing passage capture time from delivery/transcription latency).
  const words = latest.passages
    .flatMap((p) => p.turns)
    .map((t) => t.text)
    .join(" ");
  expect(words).toContain(
    "Earlier synthetic utterance from twenty minutes ago."
  );
  const passageStartMs = Date.parse(latest.passages[0]?.startAt ?? "");
  const waitingSinceMs = Date.parse(latest.wordless.waitingSince ?? "");
  expect(Math.round((now - passageStartMs) / MIN)).toBe(20);
  expect(Math.round((now - waitingSinceMs) / MIN)).toBe(2);
  expect(waitingSinceMs).toBeGreaterThan(passageStartMs);
  expect(latest.wordless.queuedSeconds).toBeGreaterThanOrEqual(420);
  expect(latest.wordless.blockedBy).toBe("transcription_off");
});
