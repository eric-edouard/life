import type { Db } from "@voice/db";
import { transcripts, turns as turnRows } from "@voice/db/schema";
import { and, asc, eq, gte, lt } from "drizzle-orm";

export function jobTurns(db: Db, jobId: string) {
  return db.select().from(turnRows).where(eq(turnRows.jobId, jobId)).all();
}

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
