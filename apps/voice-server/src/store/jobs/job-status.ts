import type { Db } from "@voice/db";
import { waitsForCredits } from "@voice/db/schema";
import { sql } from "drizzle-orm";

export function jobPipeline(db: Db, since: number) {
  // An aggregate answers one row. An open fragment's speech: its map's kept intervals (ms).
  interface Row {
    failed: number;
    forCredits: number;
    lastTranscript: number | null;
    oldestSent: number | null;
    queued: number;
    queuedSeconds: number;
    speechMs: number;
    submitted: number;
  }
  const [t] = db.all<Row>(jobPipelineSql(since));
  return (
    t ?? {
      failed: 0,
      forCredits: 0,
      lastTranscript: null,
      oldestSent: null,
      queued: 0,
      queuedSeconds: 0,
      speechMs: 0,
      submitted: 0,
    }
  );
}

/** Speech held without words, in seconds, and since when the oldest (epoch ms); `gaveUp`: failed since `since`, never
 * sent again, its pages its own. */
export function heldSpeech(db: Db, since: number) {
  interface Row {
    gathering: number;
    gaveUp: number;
    oldest: number | null;
    queued: number;
    writing: number;
  }
  const [held] = db.all<Row>(heldSpeechSql(since));
  return (
    held ?? { gathering: 0, gaveUp: 0, oldest: null, queued: 0, writing: 0 }
  );
}

export const jobPipelineSql = (since: number) => sql`
 with queued as (
  select count(*) as queued, total(prepared_duration_seconds) as queuedSeconds,
   total(${waitsForCredits()}) as forCredits from transcription_jobs where state = 'queued'
 ), submitted as (
  select count(*) as submitted, min(request_sent_at) as oldestSent from transcription_jobs where state = 'submitted'
 )
 select queued.*, submitted.*,
  (select count(*) from transcription_jobs where state = 'failed' and updated_at >= ${since}) as failed,
  (select max(completed_at) from transcription_jobs where completed_at is not null) as lastTranscript,
  (select total(s.value ->> 1 - s.value ->> 0) from speech_fragments f, json_each(f.map, '$.segments') s
   where f.object_key is not null) as speechMs
 from queued, submitted`;

export const heldSpeechSql = (since: number) => sql`
 with waiting as (
  select state, prepared_duration_seconds as seconds, created_at from transcription_jobs
   where state in ('queued', 'submitted') and (${waitsForCredits()}) is not true
 ), open as (
  select f.created_at, (select total(s.value ->> 1 - s.value ->> 0) / 1000 from json_each(f.map, '$.segments') s) as seconds
   from speech_fragments f where f.object_key is not null
 )
 select (select total(seconds) from open) as gathering,
  (select total(seconds) from waiting where state = 'queued') as queued,
  (select total(seconds) from waiting where state = 'submitted') as writing,
  (select min(created_at) from (select created_at from waiting union all select created_at from open)) as oldest,
  (select total(prepared_duration_seconds) from transcription_jobs
   where state = 'failed' and updated_at >= ${since}) as gaveUp`;
