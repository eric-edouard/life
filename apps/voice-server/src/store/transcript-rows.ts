import type { Db } from "@voice/db";
import {
  conversationJobs,
  isOwnRecorder,
  isOwnRecorderSql,
  transcripts,
  turns as turnRows,
} from "@voice/db/schema";
import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";

export function jobTurns(db: Db, jobId: string) {
  return db.select().from(turnRows).where(eq(turnRows.jobId, jobId)).all();
}

export const readTurn = (db: Db, jobId: string, turnIndex: number) =>
  db
    .select()
    .from(turnRows)
    .where(and(eq(turnRows.jobId, jobId), eq(turnRows.turnIndex, turnIndex)))
    .get();

/** Which of these jobs a recorder of its own recorded, and which (`isOwnRecorder`): those of the shared timeline are not in it. */
export const ownRecorderJobs = (db: Pick<Db, "all">, jobIds: string[]) =>
  new Map(
    db
      .all<{ id: string; sourceId: string }>(
        sql`select j.id, j.source_id as "sourceId" from transcription_jobs j
          where j.id in (select value from json_each(${JSON.stringify([...new Set(jobIds)])}))
            and ${sql.raw(isOwnRecorderSql("+j.source_id"))}`
      )
      .map((j) => [j.id, j.sourceId])
  );

/** The turns a conversation holds, in order (`holdsTurn`'s rule): those starting inside it, of its own recorder or of none. */
export function turnsIn(
  db: Db,
  c: { captureEndedAt: Date; captureStartedAt: Date; sourceId: string | null }
) {
  const rows = db
    .select()
    .from(turnRows)
    .where(
      and(
        gte(turnRows.startAt, c.captureStartedAt),
        lt(turnRows.startAt, c.captureEndedAt)
      )
    )
    .orderBy(asc(turnRows.startAt))
    .all();
  const recorders = ownRecorderJobs(
    db,
    rows.map((t) => t.jobId)
  );
  const own = isOwnRecorder(c.sourceId) ? c.sourceId : undefined;
  return rows.filter((t) => recorders.get(t.jobId) === own);
}

export function storedTranscript(db: Db, jobId: string) {
  return db.query.transcripts
    .findFirst({ where: eq(transcripts.jobId, jobId) })
    .sync();
}

/** How many of the newest turns the phone's Pendant page is made from (reads/latest-turns.ts, naming/sounds-like.ts). */
export const RECENT_TURNS = 160;

/** The newest turns the Pendant heard in [since, until) (never a computer's call), newest first: by the start index, so it reads no more than `limit`. */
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
    .where(
      and(
        gte(turnRows.startAt, since),
        lt(turnRows.startAt, until),
        sql`${turnRows.jobId} not in (select id from transcription_jobs
          where source_id >= 'computer:' and source_id < 'computer;' and capture_end > ${since.getTime()})`
      )
    )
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

/** Distinct conversation ids holding `jobIds` (indexed by `conversation_jobs.job_id`). */
export const conversationIdsOf = (db: Db, jobIds: string[]): string[] => {
  if (jobIds.length === 0) {
    return [];
  }
  return db
    .selectDistinct({ id: conversationJobs.conversationId })
    .from(conversationJobs)
    .where(inArray(conversationJobs.jobId, jobIds))
    .all()
    .map((r) => r.id);
};
