// What the feed (GET /changes) carries, in commit order. Every writer of something the phone or a
// reader follows logs it here in the same transaction, so a reader of `seq` never skips a change.
// The feed loads the current row of each (kind, ref) it finds (feed.ts).

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { changeLog, touchesJob } from "@voice/db/schema";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

export type ChangeKind =
  | "assignment"
  | "chapter"
  | "conversation"
  | "edit"
  | "job"
  | "mac"
  | "person"
  | "press"
  | "quietRange"
  | "switches"
  | "turn"
  // The owner's words, carried whole on every page like the switches.
  | "vocabulary"
  // Unsent audio withdrawn (cutter.ts `withdrawRows`): `id:firstPage:sourceId`.
  | "withdrawn";

// A turn's ref, and the same built in SQL from a `turns t` row. The stored `turns_fp` hashes it
// (runs.ts): a new format would re-run every read.
export const turnKey = (jobId: string, turnIndex: number) =>
  `${jobId}:${turnIndex}`;
export const TURN_KEY = sql`t.job_id || ':' || t.turn_index`;

// One process writes the file and a transaction runs to its end before anything else does, so
// `seq` order is commit order: a reader never passes a change it hasn't seen.
const CHUNK = 5000;

// Inside the writer's transaction, last in it by habit (the feed reads rows as they are then).
export function logChange(
  tx: Pick<Db, "insert">,
  kind: ChangeKind,
  refs: string | string[]
) {
  const values = [...new Set(Array.isArray(refs) ? refs : [refs])].map(
    (ref) => ({ kind, ref })
  );
  for (let i = 0; i < values.length; i += CHUNK) {
    tx.insert(changeLog)
      .values(values.slice(i, i + CHUNK))
      .run();
  }
}

// Logs every turn in one of `ranges` (epoch ms or Dates): what a conversation's range,
// a quiet range or a retirement changed for their conversation or a turn's text. The feed gives
// each its conversation (the server's placement, the one rule), so it is never stale.
export function logPlacedIn(
  tx: Pick<Db, "run">,
  ranges: [Date | number, Date | number][]
) {
  if (ranges.length === 0) {
    return;
  }
  const json = JSON.stringify(
    ranges.map(([from, to]) => [
      new Date(from).getTime(),
      new Date(to).getTime(),
    ])
  );
  // A turn that starts in the range is found by its start. One that started before it and runs into it
  // is found through the jobs whose capture range holds that start: a turn lies inside its job's (a job
  // without one is always looked at). Asking for `end_at` by `start_at` alone read
  // every earlier turn of the archive from disk, on each transcript stored.
  tx.run(sql`
    insert into change_log (kind, ref, at)
    with r as materialized (
      select value ->> 0 as starts, value ->> 1 as ends from json_each(${json})),
    s as materialized (select distinct source_id from transcription_jobs),
    running as (
      select r.starts, r.ends, j.id from r cross join s
        cross join transcription_jobs j on j.source_id is s.source_id and j.capture_end >= r.starts
          and (j.capture_start < r.starts or j.capture_start is null)
      union all
      select r.starts, r.ends, j.id from r cross join s
        cross join transcription_jobs j on j.source_id is s.source_id and j.capture_end is null)
    select 'turn', ${TURN_KEY}, ${clock().getTime()} from turns t where t.rowid in (
      select i.rowid from r cross join turns i on i.start_at >= r.starts and i.start_at < r.ends
      union
      select i.rowid from running cross join turns i on i.job_id = running.id
      where i.start_at < running.ends and i.end_at >= running.starts)`);
}

/** The change-log kinds that can affect conversations, naming queue cards, or the voice map. */
export const VOICE_CHANGE_KINDS: readonly ChangeKind[] = [
  "assignment",
  "conversation",
  "job",
  "person",
  "turn",
];

export function latestSeq(db: Pick<Db, "all">) {
  const [row] = db.all<{ seq: number | null }>(
    sql`select max(seq) as seq from change_log`
  );
  return row?.seq ?? 0;
}

export function latestSeqOf(db: Pick<Db, "all">, kinds: readonly ChangeKind[]) {
  // Unary `+kind` disables `change_log_kind_ref(kind, ref)` so SQLite walks the PK `seq`
  // backwards and stops at the first matching row instead of scanning all historical rows.
  const [row] = db.all<{ seq: number }>(
    sql`select seq from change_log where +kind in (${sql.join(
      kinds.map((k) => sql`${k}`),
      sql`, `
    )}) order by seq desc limit 1`
  );
  return row?.seq ?? 0;
}

// The live conversations the changes logged after `since` touched, and the seq read through, for
// a pass that redoes only what changed (conversation-state.ts, rolling.ts, search.ts): each
// conversation logged, those a logged job's audio lies in (a turn's job, a job's speaker rows, the
// jobs a renamed person speaks in), and a logged chapter's.
// `since` null: nothing read yet, every conversation counts as touched (`ids` null).
export function touchedSince(
  db: Pick<Db, "all">,
  since: number | null
): { ids: string[] | null; through: number } {
  const through = latestSeqOf(db, VOICE_CHANGE_KINDS);
  if (since === null) {
    return { ids: null, through };
  }
  if (through <= since) {
    return { ids: [], through };
  }
  const rows = db.all<{ id: string }>(touchedSinceSql(since, through));
  return { ids: rows.map((r) => r.id), through };
}

// Shared by the naming worker, which also needs retired ids and a bound on the result.
export const touchedSinceSql = (since: number, through: number): SQL => sql`
    with log as (
      select distinct kind, ref from change_log where seq > ${since} and seq <= ${through}),
    jobs as (
      select j.capture_start, j.capture_end from transcription_jobs j
      where j.id in (select ref from log where kind in ('job', 'assignment'))
        or j.id in (select substr(ref, 1, instr(ref, ':') - 1) from log where kind = 'turn')
        or j.id in (select a.job_id from speaker_assignments a
          join log on log.kind = 'person' and log.ref = a.person_id))
    select c.id from conversations c
    where c.retired_at is null and (
      c.id in (select ref from log where kind = 'conversation')
      or exists (select 1 from jobs j where ${touchesJob()}))`;
