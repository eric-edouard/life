// Skipped audio (stored as quiet ranges): stretches the phone played a recording out loud or was dictated to
// (`POST /quiet-ranges`), and those a Mac dictation left before 22 December 2026. Words inside one are hidden
// (transcript.ts `keptWords`) and its audio is never sent.

import { z } from "@hono/zod-openapi";
import type { Db } from "@voice/db";
import type { JobMap } from "@voice/db/schema";
import { isComputer, quietRanges } from "@voice/db/schema";
import type { SQL } from "drizzle-orm";
import { and, eq, gt, inArray, lt, ne, sql } from "drizzle-orm";

import { captureRange, OffsetInstant } from "../shared/index";
import { logChange, logPlacedIn } from "./change-log";
import { markDirty, pendantSources } from "./sources";
import { ownRecorderJobs } from "./transcript-rows";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

// Longer is a stuck microphone flag, never a dictation or a playback.
const QUIET_MAX_MS = 11 * 60_000;
// A quiet range as `POST /quiet-ranges` carries it.
export const quietRangeInput = z
  .object({
    endedAt: OffsetInstant,
    id: z.uuid(),
    source: z
      .string()
      .min(1)
      .max(200)
      .describe('"playback" or "dictation", from the phone'),
    startedAt: OffsetInstant,
  })
  .refine((r) => Date.parse(r.endedAt) > Date.parse(r.startedAt), {
    message: "endedAt must be after startedAt",
  })
  .refine(
    (r) => Date.parse(r.endedAt) - Date.parse(r.startedAt) <= QUIET_MAX_MS,
    { message: "a quiet range lasts at most 11 minutes" }
  );

function insertQuietRange(
  tx: Tx,
  range: { endedAt: Date; id: string; source: string; startedAt: Date }
) {
  const stored = tx
    .insert(quietRanges)
    .values(range)
    .onConflictDoNothing()
    .returning({ id: quietRanges.id })
    .all();
  if (stored.length > 0 && range.source === PHONE_DICTATION) {
    logChange(tx, "quietRange", range.id);
  } else if (stored.length > 0) {
    const span: [Date, Date] = [range.startedAt, range.endedAt];
    // Dictation is not conversation: grouping covers it again (the tick, if nothing sooner).
    if (range.source !== "playback") {
      markDirty(tx, pendantSources(tx), span);
    }
    // The turns it hides words of read differently now.
    logChange(tx, "quietRange", range.id);
    logPlacedIn(tx, [span]);
  }
}

// Stores a quiet range. Posting one again (a retry) changes nothing and returns it as stored.
export function addQuietRange(
  db: Db,
  range: { endedAt: string; id: string; source: string; startedAt: string }
) {
  db.transaction((tx) =>
    insertQuietRange(tx, {
      ...range,
      endedAt: new Date(range.endedAt),
      startedAt: new Date(range.startedAt),
    })
  );
  const row = db
    .select()
    .from(quietRanges)
    .where(eq(quietRanges.id, range.id))
    .get();
  if (!row) {
    throw new Error(`quiet range ${range.id} not stored`);
  }
  return quietView(row);
}

/** A quiet range on the wire (the feed, the POST's answer): a restored phone tells its own dictation by `isPhoneDictation`. */
export const quietView = (row: typeof quietRanges.$inferSelect) => ({
  endedAt: row.endedAt.toISOString(),
  id: row.id,
  isPhoneDictation: row.source === PHONE_DICTATION,
  startedAt: row.startedAt.toISOString(),
});

// The quiet ranges processing leaves out touching [start, end), as epoch-ms intervals.
export const quietIn = (
  db: Pick<Db, "select">,
  [start, end]: [number, number],
  { playback = true } = {}
) =>
  db
    .select()
    .from(quietRanges)
    .where(
      and(
        processedQuiet,
        Number.isFinite(end)
          ? lt(quietRanges.startedAt, new Date(end))
          : undefined,
        Number.isFinite(start)
          ? gt(quietRanges.endedAt, new Date(start))
          : undefined,
        playback ? undefined : ne(quietRanges.source, "playback")
      )
    )
    .all()
    .map((q): [number, number] => [q.startedAt.getTime(), q.endedAt.getTime()]);

// The quiet ranges as one source reads them. They are the phone's: a playback or a dictation beside the Pendant. A
// computer never heard it, so they hide and hold back nothing of a call.
export const quietOf = (
  db: Pick<Db, "select">,
  sourceId: string | null,
  range: [number, number],
  opts?: { playback?: boolean }
) => (isComputer(sourceId) ? [] : quietIn(db, range, opts));

// The quiet ranges over these turns, as each turn's job reads them.
// Include the last instant: a zero-duration word can start exactly at its turn's end.
export function quietForTurns(
  db: Db,
  turns: { endAt: Date; jobId: string; startAt: Date }[]
) {
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (const turn of turns) {
    first = Math.min(first, turn.startAt.getTime());
    last = Math.max(last, turn.endAt.getTime());
  }
  const quiet = turns.length ? quietIn(db, [first, last + 1]) : [];
  const recorders = quiet.length
    ? ownRecorderJobs(
        db,
        turns.map((t) => t.jobId)
      )
    : undefined;
  // Joined and in order, so each turn finds its own by halving: a page of the feed can hold 50,000 turns beside
  // 10,000 ranges, and every word against every range took over a minute, past its reader's patience.
  const joined: [number, number][] = [];
  for (const [start, end] of quiet.toSorted((a, b) => a[0] - b[0])) {
    const before = joined.at(-1);
    if (before && start <= before[1]) {
      before[1] = Math.max(before[1], end);
    } else {
      joined.push([start, end]);
    }
  }
  return (turn: { endAt: Date; jobId: string; startAt: Date }) => {
    if (isComputer(recorders?.get(turn.jobId))) {
      return [];
    }
    const [start, end] = [turn.startAt.getTime(), turn.endAt.getTime()];
    let low = 0;
    let high = joined.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if ((joined[middle]?.[1] ?? 0) > start) {
        high = middle;
      } else {
        low = middle + 1;
      }
    }
    let to = low;
    while ((joined[to]?.[0] ?? Number.POSITIVE_INFINITY) <= end) {
      to += 1;
    }
    return joined.slice(low, to);
  };
}

export const PHONE_DICTATION = "dictation";
export const processedQuiet = ne(quietRanges.source, PHONE_DICTATION);

// Why a job's audio may not be sent, or null.
export const heldBack = (
  db: Db,
  job: { map: JobMap | null; sourceId: string | null }
) =>
  job.map && touchesQuiet(db, job.map, job.sourceId)
    ? "a quiet range touches it"
    : null;
export function touchesQuiet(db: Db, map: JobMap, sourceId: string | null) {
  const range = captureRange(map);
  if (!range) {
    return false;
  }
  const quiet = quietOf(db, sourceId, [range.start, range.end]);
  return quiet.some(([start, end]) =>
    map.segments.some(([from, to]) => start < to && from < end)
  );
}

/** Feed rows by their logged ids, including the phone's own copy. */
export const quietRangesByIds = (db: Db, ids: string[]) =>
  ids.length
    ? db.select().from(quietRanges).where(inArray(quietRanges.id, ids)).all()
    : [];
/** Dictation divides conversations; playback only hides words. */
export const dictationRanges = (
  db: Pick<Db, "select">,
  sourceId: string,
  after: number
) =>
  quietOf(db, sourceId, [after, Number.POSITIVE_INFINITY], { playback: false });
/** Same exclusions as dictationRanges, composed into the conversation classification query. */
export const dictationContains = (sourceId: string, from: SQL, to: SQL) =>
  isComputer(sourceId)
    ? sql`false`
    : sql`exists (select 1 from quiet_ranges q where q.source not in ('playback', ${PHONE_DICTATION}) and q.started_at <= ${from} and q.ended_at >= ${to})`;
