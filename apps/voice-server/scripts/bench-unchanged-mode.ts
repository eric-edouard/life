// How long a speech upload takes to become words on a large made-up archive, for an owner who keeps everything
// (docs/plans/2026-12-28-recording-privacy.md, "Speed"). Run it on two checkouts, turn about, and compare:
//   bun run --cwd apps/voice-server bench:unchanged-mode [jobs] [uploads]
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { connect, migrateDb } from "@voice/db";

import { parseScriptArgs } from "../../../scripts/shared/script-cli";
import { pendantOggOpus } from "../src/cut/audio";
import { storeFragment } from "../src/cut/index";
import { memoryAudioStore } from "../src/store/audio/audio-store";
import { jobWorker } from "../src/transcribe/index";
import {
  fakeSpeechService,
  spokenTurn,
  spokenWord,
  testConfig,
} from "../test-support/testing";

const { positionals } = parseScriptArgs({
  allowPositionals: true,
  usage: "bench:unchanged-mode [jobs] [uploads]",
});
const [jobs = 60_000, uploads = 300] = positionals.map(Number);
const DAY = Date.parse("2026-11-01T00:00:00Z");
const MINUTE = 60_000;
const PENDANT_ID = "limitless-pendant-bench";
const TURNS = 10;

const dir = await mkdtemp(join(tmpdir(), "voice-bench-"));
const speech = fakeSpeechService();
speech.heard = {
  durationSeconds: 20,
  models: {},
  turns: [spokenTurn(0, 20, "en")],
  words: [spokenWord(1, "benchmark")],
};
const db = connect(join(dir, "archive.sqlite"));
try {
  migrateDb(db);
  const { $client } = db;
  $client.run(
    `insert into sources (id, created_at, updated_at) values ('${PENDANT_ID}', ${DAY}, ${DAY})`
  );
  // A job a minute, ten pages and ten turns each, up to DAY.
  $client.run(`with recursive n(i) as (select 0 union all select i + 1 from n where i < ${jobs - 1})
    insert into transcription_jobs (id, admitted_at, audio_sha256, billable_seconds, capture_start, capture_end, completed_at,
      created_at, map, object_key, pages, prepared_duration_seconds, settings, settings_hash, source_id, state, updated_at)
    select 'job-' || i, at, 'sha-' || i, 0, at, at + 50000, at, at,
      json_object('segments', json_array(json_array(at, at + 50000)), 'separatorMs', 0), 'blocks/' || i,
      json_array(json_array(i * 10, i * 10 + 9)), 50, '{}', 'hash', '${PENDANT_ID}', 'completed', at
    from (select i, ${DAY} - (${jobs} - i) * ${MINUTE} as at from n)`);
  $client.run(`insert into speech_fragments (id, audio_sha256, capture_start, capture_end, created_at, job_id, map, pages, source_id)
    select 'f-' || id, audio_sha256, capture_start, capture_end, created_at, id, map, pages, source_id from transcription_jobs`);
  $client.run(`with recursive n(i) as (select 0 union all select i + 1 from n where i < ${TURNS - 1})
    insert into turns (job_id, turn_index, start_at, end_at, language, text, words)
    select id, i, capture_start + i * 5000, capture_start + i * 5000 + 4000, 'eng', 'made up words', '[]' from transcription_jobs, n`);

  const audio = memoryAudioStore();
  const worker = jobWorker(
    db,
    testConfig("http://localhost:1", {
      IDENTITY_SECRET: "speech-test-secret",
      IDENTITY_URL: `http://localhost:${speech.server.port}`,
    }),
    audio
  );
  const stored: number[] = [];
  const worded: number[] = [];
  for (let i = 0; i < uploads; i += 1) {
    const start = DAY + i * MINUTE;
    const page = (jobs + i) * 10;
    const bytes = pendantOggOpus(
      Array.from(
        { length: 1000 },
        (_, k) => new Uint8Array([8, k % 256, Math.floor(k / 256), i % 256])
      ),
      20_000
    );
    const upload = {
      audioSha256: sha256Hex(bytes),
      map: { segments: [[start, start + 20_000]], separatorMs: 0 },
      pages: [[page, page + 9]],
      sourceId: PENDANT_ID,
    } satisfies Parameters<typeof storeFragment>[2];
    const t0 = performance.now();
    await storeFragment(db, audio, upload, bytes);
    const t1 = performance.now();
    $client.run(
      `update sources set heard_through = ${start + MINUTE}, sent_through = ${start + MINUTE} where id = '${PENDANT_ID}'`
    );
    const t2 = performance.now();
    await worker.work();
    worded.push(performance.now() - t2);
    stored.push(t1 - t0);
  }
  const at = (values: number[], q: number) =>
    values.toSorted((a, b) => a - b)[Math.floor(values.length * q)]?.toFixed(2);
  await worker.stop();
  const heard = $client
    .query<{ n: number }, []>(
      "select count(distinct job_id) as n from turns where text like '%benchmark%'"
    )
    .get()?.n;
  if (heard !== uploads) {
    throw new Error(`${heard} of ${uploads} uploads became words`);
  }
  process.stdout.write(
    `${JSON.stringify({
      jobs,
      storeMs: { p50: at(stored, 0.5), p95: at(stored, 0.95) },
      uploads,
      wordsMs: { p50: at(worded, 0.5), p95: at(worded, 0.95) },
    })}\n`
  );
} finally {
  await speech.server.stop(true);
  db.$client.close(true);
  await rm(dir, { force: true, recursive: true });
}
