// The archive's invariants (docs/sync.md), in `GET /status`, checked every hour (index.ts) and by
// `bun run --cwd apps/server check:archive`. Each count should be 0:
// - strayTurns: turns that start in no live conversation (one ordered pass: a turn is held while the
//   latest end among the live conversations started at or before it is after its start);
// - overlaps: pairs of live conversations whose ranges overlap, so a turn would show in both;
// - deadPassages: search passages of a conversation that isn't live;
// - strandedNames: the owner's speaker names on a job no live conversation holds;
// - pagesTwice: Pendant page ranges a source's job holds that another job not failed holds too
//   (paid work happens once), and speech fragments the same (`twice`).
// A count that rose since the last check emails the owner, at most once per 12 hours.

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { events } from "@voice/db/schema";
import { desc, eq, type SQL, sql } from "drizzle-orm";
import { emailOwner } from "../push/alert";
import type { Config } from "../shared/config";
import { record } from "../store/events";

const HOUR_MS = 3600 * 1000;
const ALERT_EVERY_MS = 12 * HOUR_MS;

// The page ranges of `rows` (a source's, as `source_id, pages`) starting at or before the end of an
// earlier one of the same source: each overlap counted once. Ranges in one row are disjoint.
const twice = (rows: SQL) => sql`(select count(*) from (
    select r.value ->> 0 as first, max(r.value ->> 1) over (partition by x.source_id
      order by r.value ->> 0, r.value ->> 1 rows between unbounded preceding and 1 preceding) as before
    from (${rows}) x, json_each(x.pages) r)
  where first <= before)`;

/**
 * Counts pairs `(i, j)` (`i < j`) of intervals with `start_i < end_j && start_j < end_i` in O(n log n) via an ordered
 * endpoint sweep (`-1` ends before `0` zero-width points before `+1` starts at equal timestamps, so touching intervals
 * `[a, b]` and `[b, c]` have 0 overlap while nested and simultaneous intervals count every overlapping pair once).
 */
export function overlappingPairs(
  intervals: readonly { end: number; start: number }[]
): number {
  const points: [number, -1 | 0 | 1][] = [];
  for (const { end, start } of intervals) {
    if (start < end) {
      points.push([start, 1], [end, -1]);
    } else if (start === end) {
      points.push([start, 0]);
    }
  }
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let active = 0;
  let pairs = 0;
  for (const [, delta] of points) {
    if (delta === -1) {
      active -= 1;
    } else if (delta === 0) {
      pairs += active;
    } else {
      pairs += active;
      active += 1;
    }
  }
  return pairs;
}

/** Counts owner speaker assignments whose job is held by no live conversation, using a non-correlated list subquery. */
export const STRANDED_NAMES_SQL = sql`select count(*) from speaker_assignments a where a.source = 'owner'
  and a.job_id not in (select job_id from conversation_jobs)`;

export function archiveHealth(db: Db) {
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
  const liveRanges = db.all<{ end: number; start: number }>(
    sql`select capture_started_at as start, capture_ended_at as end
      from conversations where retired_at is null`
  );
  return { ...counts, overlaps: overlappingPairs(liveRanges) };
}

export type ArchiveHealth = ReturnType<typeof archiveHealth>;

// The counts that rose since `before` (the last check), with their value now.
export const worse = (now: ArchiveHealth, before: Partial<ArchiveHealth>) =>
  Object.entries(now).filter(
    ([kind, n]) => n > (before[kind as keyof ArchiveHealth] ?? 0)
  );

// Checks once an hour and emails the owner when a count rose.
export function healthWatch(db: Db, config: Config) {
  let checkedAt = 0;
  return {
    async hourly(at = clock().getTime()) {
      if (at - checkedAt < HOUR_MS) {
        return null;
      }
      checkedAt = at;
      const last = db
        .select({ fields: events.fields })
        .from(events)
        .where(eq(events.name, "archive.checked"))
        .orderBy(desc(events.at), desc(sql`rowid`))
        .get();
      const health = archiveHealth(db);
      record(db, "archive.checked", health);
      const rose = worse(
        health,
        (last?.fields ?? {}) as Partial<ArchiveHealth>
      );
      if (rose.length > 0) {
        const status = await emailOwner(config, {
          key: `archive-${Math.floor(at / ALERT_EVERY_MS)}`,
          subject: "Life: the voice archive breaks its invariants",
          text: `${rose.map(([kind, n]) => `${kind} ${n}`).join(", ")}.\n\nGET /status shows the details (archive-health.ts).`,
        });
        record(db, "archive.alert", { status });
      }
      return health;
    },
  };
}
export type HealthWatch = ReturnType<typeof healthWatch>;
