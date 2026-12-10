import type { Db } from "@voice/db";
import { type SQL, sql } from "drizzle-orm";

// The page ranges of `rows` (a source's, as `source_id, pages`) starting at or before the end of an
// earlier one of the same source: each overlap counted once. Ranges in one row are disjoint.
const twice = (rows: SQL) => sql`(select count(*) from (
    select r.value ->> 0 as first, max(r.value ->> 1) over (partition by x.source_id
      order by r.value ->> 0, r.value ->> 1 rows between unbounded preceding and 1 preceding) as before
    from (${rows}) x, json_each(x.pages) r)
  where first <= before)`;

/** Counts owner speaker assignments whose job is held by no live conversation, using a non-correlated list subquery. */
export const STRANDED_NAMES_SQL = sql`select count(*) from speaker_assignments a where a.source = 'owner'
  and a.job_id not in (select job_id from conversation_jobs)`;

export function readArchiveCounts(db: Db) {
  // `get` on raw SQL gives the values alone; `all` names them.
  const [counts] = db.all<{
    deadPassages: number;
    pagesTwice: number;
    strandedNames: number;
    strayTurns: number;
  }>(sql`
    with live as (select * from conversations where retired_at is null)
    select
      (select count(*) from (
        select kind, at, max(ends) over (order by at, kind rows unbounded preceding) as held_until
        from (select 0 as kind, capture_started_at as at, capture_ended_at as ends from live
          union all select 1, start_at, null from turns))
        where kind = 1 and (held_until is null or held_until <= at)) as "strayTurns",
      (select count(*) from search_passages s where not exists (
        select 1 from live where live.id = s.conversation_id)) as "deadPassages",
      (${STRANDED_NAMES_SQL}) as "strandedNames",
      ${twice(sql`select source_id, pages from transcription_jobs
        where state <> 'failed' and pages is not null`)}
        + ${twice(sql`select source_id, pages from speech_fragments`)} as "pagesTwice"`);
  if (!counts) {
    throw new Error("the archive check returned nothing");
  }
  return counts;
}
