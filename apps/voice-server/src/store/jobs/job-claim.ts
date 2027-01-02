import type { Db } from "@voice/db";
import { buttonPresses, transcriptionJobs as jobs } from "@voice/db/schema";
import { and, asc, eq, gte, isNull, lte, or, sql } from "drizzle-orm";

import { PRESS_OVERLAP_LOOKBACK_MS } from "../audio/presses";

// How many pending presses a claim looks at for priority; an unsettled one expires within the hour (presses.ts).
const PRESS_PRIORITY_LIMIT = 10;

// A possible greeting on a source: `start` when the phrase began, `end` when the phone's detector
// fired (epoch ms, routes/timeline.ts). Only `start` places it in a job. `speechEnd`: when his speech after it ended,
// as the phone's live loudness heard it (`POST /sources/{sourceId}/wakes/speech-end`); the cutter closes the wake's
// block there. `closed`: his request ended there (he turned to something else), so nothing said after it joins his ask.
export interface WakeMark {
  closed?: boolean;
  end: number;
  sourceId: string;
  speechEnd?: number;
  start: number;
}

// Where a claim looks on a source: jobs starting by `to` and ending from `from` (epoch ms).
interface ClaimWindow {
  from: number;
  sourceId: string;
  to: number;
}

// The pending presses' windows, oldest first: the jobs each waits on, as `presses.ts` `hasOpenWorkForPress` finds
// them (he usually presses after a pause, past the block's end), for priority only (their words stay local: only the
// worker's wake mark has a clip, jobs.ts `hear`).
const pendingPressWindows = (db: Db): ClaimWindow[] =>
  db
    .select({ at: buttonPresses.pressedAt, sourceId: buttonPresses.sourceId })
    .from(buttonPresses)
    .where(isNull(buttonPresses.readyAt))
    .orderBy(asc(buttonPresses.pressedAt))
    .limit(PRESS_PRIORITY_LIMIT)
    .all()
    .map(({ at, sourceId }) => ({
      from: at.getTime() - PRESS_OVERLAP_LOOKBACK_MS,
      sourceId,
      to: at.getTime(),
    }));

// Positive overlap for nonzero wake ranges so a mark ending right as an unrelated segment starts
// never authorizes it; point marks (start === end) still match when contained in the segment.
export const overlapsWake = (
  start: number,
  end: number,
  mark: Pick<WakeMark, "end" | "start">
) =>
  mark.start === mark.end
    ? start <= mark.start && mark.start <= end
    : start < mark.end && mark.start < end;

// A mark inside trimmed silence does not identify a job. Priority never changes authorization.
export const coversWake = (
  job: typeof jobs.$inferSelect,
  mark: WakeMark | undefined
) =>
  mark !== undefined &&
  job.sourceId === mark.sourceId &&
  job.map?.segments.some(([start, end]) => overlapsWake(start, end, mark)) ===
    true;

/** The bounded eligible claim, ordered by attempts before age. */
export const claimDueJobsQuery = (
  db: Db,
  at: Date,
  room: number,
  near?: ClaimWindow
) =>
  db
    .select()
    .from(jobs)
    .where(
      and(
        near && eq(jobs.sourceId, near.sourceId),
        near && lte(jobs.captureStart, new Date(near.to)),
        near && gte(jobs.captureEnd, new Date(near.from)),
        sql`${jobs.state} = 'queued'`,
        sql`${jobs.objectKey} is not null`,
        or(isNull(jobs.nextAttemptAt), lte(jobs.nextAttemptAt, at))
      )
    )
    .orderBy(jobs.lastAttemptAt, jobs.createdAt, jobs.id)
    .limit(room);

export const claimDueJobs = (
  db: Db,
  at: Date,
  room: number,
  marks: readonly WakeMark[] = []
): (typeof jobs.$inferSelect)[] => {
  // Keep the normal indexed claim bounded. Each boosted job must independently pass the same gates: the wakes' jobs
  // first, oldest wake first, then every job a pending press waits on, oldest press first.
  const due = claimDueJobsQuery(db, at, room).all();
  if (!room) {
    return due;
  }
  const boosted = [
    ...marks.flatMap((mark) =>
      claimDueJobsQuery(db, at, 1, {
        from: mark.start,
        sourceId: mark.sourceId,
        to: mark.end,
      })
        .all()
        .filter((job) => coversWake(job, mark))
    ),
    ...pendingPressWindows(db).flatMap((w) =>
      claimDueJobsQuery(db, at, room, w).all()
    ),
  ];
  const ids = new Set<string>();
  return [...boosted, ...due]
    .filter((j) => {
      if (ids.has(j.id)) {
        return false;
      }
      ids.add(j.id);
      return true;
    })
    .slice(0, room);
};
