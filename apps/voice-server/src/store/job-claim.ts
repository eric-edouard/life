import type { Db } from "@voice/db";
import { transcriptionJobs as jobs } from "@voice/db/schema";
import { and, isNull, lte, or, sql } from "drizzle-orm";

/** The bounded eligible claim, ordered by attempts before age. */
export const claimDueJobsQuery = (
  db: Db,
  at: Date,
  vouched: Date,
  room: number
) =>
  db
    .select()
    .from(jobs)
    .where(
      and(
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
  room: number
): (typeof jobs.$inferSelect)[] =>
  claimDueJobsQuery(db, at, vouched, room).all();
