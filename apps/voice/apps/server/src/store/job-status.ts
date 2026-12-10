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
  const [t] = db.all<Row>(jobPipelineSql(since)) as [Row];

  return t;
}

export function jobAudioCounts(db: Db) {
  const [counts] = db.all<{ with: number | null; without: number | null }>(
    sql`select sum(object_key is not null) as "with", sum(object_key is null) as without
      from transcription_jobs where state = 'completed'`
  );
  return counts;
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
