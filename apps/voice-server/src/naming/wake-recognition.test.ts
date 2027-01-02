import { expect, test } from "bun:test";

import { transcriptionJobs } from "@voice/db/schema";
import { eq } from "drizzle-orm";

import {
  enroll,
  env,
  setUpRecognizeDb,
  speakersOf,
  transcript,
  turn,
  v,
} from "../../test-support/recognize-fixture";
import {
  fakeSpeechService,
  mapJob,
  oggOpus,
  seedTranscript,
  testConfig,
} from "../../test-support/testing";
import { memoryAudioStore } from "../store/audio/audio-store";
import { excerptSampler } from "./excerpts";

setUpRecognizeDb();

test("only matching later evidence resolves a held wake in the same conversation", async () => {
  const known = await enroll("Taylor", v([40, 1]));
  const speech = fakeSpeechService();
  const audio = memoryAudioStore();
  const sampler = excerptSampler(
    env.db,
    testConfig("http://localhost:1", {
      IDENTITY_SECRET: "identity-test-secret",
      IDENTITY_URL: `http://localhost:${speech.server.port}`,
    }),
    audio
  );
  const turns = [turn("speaker_0", 0, 5), turn("speaker_0", 5, 10)];
  const wake = transcript(turns);
  async function sample(id: string, embedding: number[]) {
    const objectKey = `blocks/test/${id}.ogg`;
    audio.objects.set(objectKey, oggOpus(10));
    env.db
      .update(transcriptionJobs)
      .set({ objectKey })
      .where(eq(transcriptionJobs.id, id))
      .run();
    speech.cut = () => ({ durationSeconds: 5, embedding });
    expect(await sampler.job(id, id === wake)).toBe(2);
  }
  try {
    const start =
      env.db
        .select()
        .from(transcriptionJobs)
        .where(eq(transcriptionJobs.id, wake))
        .get()
        ?.captureStart?.getTime() ?? 0;
    mapJob(env.db, wake, [[start, start + 10_000]]);
    await sample(wake, v([40, 0.5], [41, 0.6], [42, 0.3]));
    expect(speakersOf(wake)[0]?.personId).toBeNull();
    const other = seedTranscript(env.db, turns);
    mapJob(env.db, other, [[start + 10_000, start + 20_000]]);
    await sample(other, v([60, 1]));
    expect(speakersOf(wake)[0]?.personId).toBeNull();
    const same = seedTranscript(env.db, turns);
    mapJob(env.db, same, [[start + 20_000, start + 30_000]]);
    await sample(same, v([40, 1], [41, 0.6]));
    expect(speakersOf(wake)[0]?.personId).toBe(known.personId);
  } finally {
    await speech.server.stop(true);
  }
});
