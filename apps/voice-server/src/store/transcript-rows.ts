import type { Db } from "@voice/db";
import { transcripts, turns as turnRows } from "@voice/db/schema";
import { and, asc, desc, eq, gte, inArray, lt } from "drizzle-orm";

export function jobTurns(db: Db, jobId: string) {
  return db.select().from(turnRows).where(eq(turnRows.jobId, jobId)).all();
}

export const readTurn = (db: Db, jobId: string, turnIndex: number) =>
  db
    .select()
    .from(turnRows)
    .where(and(eq(turnRows.jobId, jobId), eq(turnRows.turnIndex, turnIndex)))
    .get();

export function turnsIn(db: Db, start: Date, end: Date) {
  return db
    .select()
    .from(turnRows)
    .where(and(gte(turnRows.startAt, start), lt(turnRows.startAt, end)))
    .orderBy(asc(turnRows.startAt))
    .all();
}

export function storedTranscript(db: Db, jobId: string) {
  return db.query.transcripts
    .findFirst({ where: eq(transcripts.jobId, jobId) })
    .sync();
}

/** How many of the newest turns the phone's Pendant page is made from (reads/latest-turns.ts, naming/sounds-like.ts). */
export const RECENT_TURNS = 160;

/** The newest turns in [since, until), newest first: by the start index, so it reads no more than `limit`. */
export const newestTurns = (db: Db, range: [Date, Date], limit: number) =>
  newestTurnsQuery(db, range, limit).all();

export function newestTurnsQuery(
  db: Db,
  [since, until]: [Date, Date],
  limit: number
) {
  return db
    .select()
    .from(turnRows)
    .where(and(gte(turnRows.startAt, since), lt(turnRows.startAt, until)))
    .orderBy(desc(turnRows.startAt), desc(turnRows.turnIndex))
    .limit(limit);
}

/** When each job's voices were listened to, null while they were not (excerpts.ts). */
export const listenedAtOf = (db: Db, jobIds: string[]) =>
  new Map(
    db
      .select({ at: transcripts.excerptsAt, jobId: transcripts.jobId })
      .from(transcripts)
      .where(inArray(transcripts.jobId, jobIds))
      .all()
      .map((r) => [r.jobId, r.at])
  );
