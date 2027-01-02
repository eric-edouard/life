// The job worker's test bench (jobs.test.ts and the job and MAI test files beside it): a fake MAI
// and speech service, a test database reset before each test, and the helpers that admit a block
// and read its job. Call it once at the top of a test file.
import { afterAll, beforeEach, onTestFinished } from "bun:test";

import { clock } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import { sql } from "drizzle-orm";

import { createApp } from "../src/app";
import { pendantOggOpus } from "../src/cut/audio";
import { storeFragment } from "../src/cut/cutter";
import { services } from "../src/services";
import { blockKey, memoryAudioStore } from "../src/store/audio/audio-store";
import { loadSwitches } from "../src/store/housekeeping/switches";
import { admit, getJob } from "../src/store/jobs/jobs";
import { blockKeyterms } from "../src/store/people/vocabulary";
import { priceAdmission } from "../src/transcribe/mai-pricing";
import {
  fakeMai,
  fakeSpeechService,
  maiThai,
  maiTranscript,
  OWNER_TOKEN,
  oggOpus,
  testConfig,
  testDb,
} from "./testing";

export function jobBench() {
  const fake = fakeMai();
  const baseUrl = `http://localhost:${fake.server.port}`;
  const speech = fakeSpeechService();
  const withSpeech = {
    IDENTITY_SECRET: "speech-test-secret",
    IDENTITY_URL: `http://localhost:${speech.server.port}`,
  };
  const withHybrid = {
    ...withSpeech,
    LIFE_CLOUD_SPEECH_SCOPE: "hybrid" as const,
  };
  const withMai = {
    LIFE_CLOUD_SPEECH_SCOPE: "mai" as const,
  };
  const env = testDb();
  afterAll(async () => {
    env.drop();
    await fake.server.stop(true);
    await speech.server.stop(true);
  });
  const okAnswer = () => Response.json(maiTranscript);
  beforeEach(() => {
    env.reset();
    loadSwitches(env.db);
    fake.calls.length = 0;
    fake.respond = okAnswer;
    speech.blocks = 0;
    speech.busy = false;
    speech.failing = false;
    speech.languages.length = 0;
    speech.meanwhile = () => undefined;
  });

  // The app with its own audio store and worker; `s.worker.work()` waits for what it sends.
  const appWith = (
    overrides: Record<string, string | undefined> = {},
    audioStore = memoryAudioStore()
  ) => {
    const s = services(testConfig(baseUrl, overrides), env.db, {
      audio: audioStore,
    });
    // Every test's app shares the one db, and a job worker is one per db: it stops, its round settled, before the next
    // test resets the db.
    onTestFinished(() => s.worker.stop());
    return Object.assign(createApp(s), { audio: audioStore, s });
  };
  // The audio of the last upload MAI got.
  const sentAudio = () => {
    const data = uploads().at(-1)?.body?.input_audio?.data;
    return data !== undefined && data !== ""
      ? new Uint8Array(Buffer.from(data, "base64"))
      : null;
  };
  type App = ReturnType<typeof appWith>;
  const auth = { Authorization: `Bearer ${OWNER_TOKEN}` };
  // What was sent to MAI to be transcribed.
  const uploads = () =>
    fake.calls.filter(
      (c) => c.method === "POST" && c.path.endsWith("/audio/transcriptions")
    );
  const jobRow = (id: string) => {
    const job = getJob(env.db, id);
    if (!job) {
      throw new Error(`no job ${id}`);
    }
    return job;
  };
  const due = (id: string) =>
    env.db.run(
      sql`update transcription_jobs set next_attempt_at = ${clock().getTime() - 1000} where id = ${id}`
    );

  function audio(seconds = 600) {
    const data = oggOpus(seconds);
    return { data, seconds, sha: sha256Hex(data) };
  }

  const T0 = Date.parse("2026-10-12T10:00:00Z");
  const SOURCE = "pendant-1";

  // `a` as the phone sends speech: one fragment of pages `firstPage`…+9, its audio a minute a page
  // from T0 (page 1) unless `segments` say. Its row, or why it wasn't kept.
  function keep(
    app: App,
    a: ReturnType<typeof audio>,
    firstPage: number,
    segments?: [number, number][]
  ) {
    const start = T0 + (firstPage - 1) * 60_000;
    const map = {
      segments: segments ?? [[start, start + a.seconds * 1000]],
      separatorMs: 400,
    };
    const pages: [number, number][] = [[firstPage, firstPage + 9]];
    const upload = { audioSha256: a.sha, map, pages, sourceId: SOURCE };
    return storeFragment(env.db, app.audio, upload, a.data);
  }

  // The job of that fragment alone, admitted as the cutter does but with its audio as it is (the
  // cutter's join needs real Opus packets: cutter.test.ts). Queued: `worker.work()` sends it.
  async function admitFragment(...args: Parameters<typeof keep>) {
    const [app, a] = args;
    const fragment = await keep(...args);
    if (typeof fragment === "string") {
      throw new TypeError(fragment);
    }
    if (!("objectKey" in fragment)) {
      throw new TypeError("it waits in the holding store");
    }
    if (fragment.jobId !== null && fragment.jobId !== "") {
      return fragment.jobId;
    }
    const objectKey = blockKey(SOURCE, fragment.pages[0]?.[0] ?? 0, a.sha);
    await app.audio.put(objectKey, a.data);
    await app.audio.delete(fragment.objectKey ?? "");
    const settings = { keyterms: blockKeyterms(env.db) };
    const job = admit(
      env.db,
      {
        ...fragment,
        endedOnSilence: true,
        objectKey,
        preparedDurationSeconds: a.seconds,
        settings: { ...settings, languageCode: null, numSpeakers: null },
      },
      [fragment.id],
      priceAdmission
    );
    return job.id;
  }

  // Real Opus packets, so a cut can be made of them: 20 ms each (TOC 8), marked by their index and
  // the file's `mark`.
  function speechAudio(seconds: number, mark = 0) {
    const packets = Array.from(
      { length: seconds * 50 },
      (_, i) => new Uint8Array([8, i % 256, Math.floor(i / 256), mark])
    );
    const data = pendantOggOpus(packets, seconds * 1000);
    return { data, seconds, sha: sha256Hex(data) };
  }
  // VoxLingua's scores as it gives them for a clear turn of English, French or Thai.
  const SCORES: Record<string, { en: number; fr: number; th: number }> = {
    en: { en: 0.95, fr: 0.02, th: 0.001 },
    fr: { en: 0.02, fr: 0.95, th: 0.001 },
    th: { en: 0.02, fr: 0.01, th: 0.9 },
  };
  const turn = (
    start: number,
    end: number,
    speaker: string,
    language: string | null
  ) => ({
    end,
    language,
    scores:
      language !== null && language !== "" ? (SCORES[language] ?? null) : null,
    speaker,
    start,
  });
  const said = (start: number, text: string) => ({
    end: start + 0.3,
    start,
    text,
  });

  return {
    admitFragment,
    appWith,
    audio,
    auth,
    baseUrl,
    due,
    env,
    fake,
    jobRow,
    keep,
    okAnswer,
    SOURCE,
    said,
    sentAudio,
    speech,
    speechAudio,
    T0,
    thaiAnswer: maiThai,
    turn,
    uploads,
    withHybrid,
    withMai,
    withSpeech,
  };
}
