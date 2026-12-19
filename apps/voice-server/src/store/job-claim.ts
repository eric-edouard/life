import type { Db } from "@voice/db";
import { transcriptionJobs as jobs } from "@voice/db/schema";
import { and, eq, gte, isNull, lte, or, sql } from "drizzle-orm";

export interface WakeMark {
  at: number;
  sourceId: string;
}

// A mark inside trimmed silence does not identify a job. Priority never changes authorization.
export const coversWake = (
  job: typeof jobs.$inferSelect,
  mark: WakeMark | undefined
) =>
  !!mark &&
  job.sourceId === mark.sourceId &&
  !!job.map?.segments.some(
    ([start, end]) => start <= mark.at && mark.at <= end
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
        mark && lte(jobs.captureStart, new Date(mark.at)),
        mark && gte(jobs.captureEnd, new Date(mark.at)),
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
  // Keep the normal indexed claim bounded. The marked job must independently pass the same gates.
  const due = claimDueJobsQuery(db, at, vouched, room).all();
  if (!mark || !room) return due;
  const first = claimDueJobsQuery(db, at, vouched, 1, mark).get();
  if (!first || !coversWake(first, mark)) {
    return due;
  }
  return [first, ...due.filter((j) => j.id !== first.id)].slice(0, room);
};
