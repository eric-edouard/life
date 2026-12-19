import type { Db } from "@voice/db";
import { buttonPresses, transcriptionJobs as jobs } from "@voice/db/schema";
import { and, asc, eq, gte, isNull, lte, or, sql } from "drizzle-orm";

// How many pending presses a claim looks at for priority; an unsettled one expires within the hour (presses.ts).
const PRESS_PRIORITY_LIMIT = 10;

// A possible greeting on a source: `start` when the phrase began, `end` when the phone's detector
// fired (epoch ms, routes/timeline.ts). Only `start` places it in a job.
export interface WakeMark {
  end: number;
  sourceId: string;
  start: number;
}

// A pending button press as a mark at `pressedAt`, oldest first: its job is claimed first like a wake's, for
// priority only (its words stay local: only the worker's wake mark has a clip, jobs.ts `hear`).
const pendingPressMarks = (db: Db): WakeMark[] =>
  db
    .select({ at: buttonPresses.pressedAt, sourceId: buttonPresses.sourceId })
    .from(buttonPresses)
    .where(isNull(buttonPresses.readyAt))
    .orderBy(asc(buttonPresses.pressedAt))
    .limit(PRESS_PRIORITY_LIMIT)
    .all()
    .map(({ at, sourceId }) => ({
      end: at.getTime(),
      sourceId,
      start: at.getTime(),
    }));

// A mark inside trimmed silence does not identify a job. Priority never changes authorization.
export const coversWake = (
  job: typeof jobs.$inferSelect,
  mark: WakeMark | undefined
) =>
  !!mark &&
  job.sourceId === mark.sourceId &&
  !!job.map?.segments.some(
    ([start, end]) => start <= mark.start && mark.start <= end
  );

/** The bounded eligible claim, ordered by attempts before age. */
export const claimDueJobsQuery = (
  db: Db,
  at: Date,
  vouched: Date,
  room: number,
  mark?: WakeMark
) =>
  db
    .select()
    .from(jobs)
    .where(
      and(
        mark && eq(jobs.sourceId, mark.sourceId),
        mark && lte(jobs.captureStart, new Date(mark.start)),
        mark && gte(jobs.captureEnd, new Date(mark.start)),
        sql`${jobs.state} = 'queued'`,
        sql`${jobs.objectKey} is not null`,
        or(isNull(jobs.captureEnd), lte(jobs.captureEnd, vouched)),
        or(isNull(jobs.nextAttemptAt), lte(jobs.nextAttemptAt, at))
      )
    )
    .orderBy(jobs.lastAttemptAt, jobs.createdAt, jobs.id)
    .limit(room);

export const claimDueJobs = (
  db: Db,
  at: Date,
  vouched: Date,
  room: number,
  mark?: WakeMark
): (typeof jobs.$inferSelect)[] => {
  // Keep the normal indexed claim bounded. The marked job must independently pass the same gates: the wake's
  // first, else the oldest pending press's.
  const due = claimDueJobsQuery(db, at, vouched, room).all();
  if (!room) {
    return due;
  }
  for (const m of [...(mark ? [mark] : []), ...pendingPressMarks(db)]) {
    const first = claimDueJobsQuery(db, at, vouched, 1, m).get();
    if (first && coversWake(first, m)) {
      return [first, ...due.filter((j) => j.id !== first.id)].slice(0, room);
    }
  }
  return due;
};
