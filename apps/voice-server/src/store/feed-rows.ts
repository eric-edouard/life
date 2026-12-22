import type { Db } from "@voice/db";
import {
  changeLog,
  conversations,
  ownerEdits,
  people,
  turns,
} from "@voice/db/schema";
import { and, asc, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";

export function loadAll<T extends SQLiteTable & { id: SQLiteColumn }>(
  db: Db,
  table: T,
  ids: string[]
) {
  return (
    ids.length > 0
      ? db
          .select()
          .from(table as SQLiteTable)
          .where(inArray(table.id, ids))
          .all()
      : []
  ) as T["$inferSelect"][];
}

export function neighboursOf(db: Db, ids: string[]) {
  const rows = db.all<{
    after: number | null;
    before: number | null;
    id: string;
  }>(sql`
    select c.id,
      (select max(p.capture_ended_at) from conversations p where p.retired_at is null
        and p.source_id is c.source_id and p.id <> c.id
        and p.capture_ended_at <= c.capture_started_at) as before,
      (select min(n.capture_started_at) from conversations n where n.retired_at is null
        and n.source_id is c.source_id and n.id <> c.id
        and n.capture_started_at >= c.capture_ended_at) as after
    from conversations c where c.id in (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `
    )})`);
  return new Map(rows.map(({ id, ...around }) => [id, around]));
}

export function changePage(db: Db, since: number, page: number) {
  return db
    .select({ kind: changeLog.kind, ref: changeLog.ref, seq: changeLog.seq })
    .from(changeLog)
    .where(gt(changeLog.seq, since))
    .orderBy(asc(changeLog.seq))
    .limit(page)
    .all();
}

export function feedOwner(db: Db) {
  return db
    .select({ id: people.id })
    .from(people)
    .where(sql`${people.isOwner}`)
    .get();
}

export function conversationsByIds(db: Db, ids: string[]) {
  return db
    .select()
    .from(conversations)
    .where(inArray(conversations.id, ids))
    .all();
}

export function liveOwnerEdits(db: Db) {
  return db.select().from(ownerEdits).where(isNull(ownerEdits.undoneAt)).all();
}

export function holdersAroundInstants(
  db: Db,
  latest: number,
  earliest: number
) {
  return db
    .select({
      end: conversations.captureEndedAt,
      id: conversations.id,
      start: conversations.captureStartedAt,
    })
    .from(conversations)
    .where(
      and(
        isNull(conversations.retiredAt),
        lte(conversations.captureStartedAt, new Date(latest)),
        gt(conversations.captureEndedAt, new Date(earliest))
      )
    )
    .orderBy(asc(conversations.captureStartedAt))
    .all();
}

export function feedTurns(db: Db, refs: string[], conversationIds: string[]) {
  const asked = refs.flatMap((r) => {
    const [jobId = "", index = ""] = r.split(":");
    return [sql`(${jobId}, ${Number(index)})`];
  });
  // One read over the conversations, never an OR per range: one person's change names every conversation they speak
  // in, thousands, past SQLite's expression depth (1,000). From each conversation to its turns by their start: asked
  // per turn, it read every turn of the archive for each page of the feed.
  const inConversations = sql`${turns}.rowid in (select held.rowid from ${conversations}
    cross join ${turns} held on held.start_at >= ${conversations.captureStartedAt} and held.start_at < ${conversations.captureEndedAt}
    where ${inArray(conversations.id, conversationIds)})`;
  const rows =
    asked.length > 0 || conversationIds.length > 0
      ? db
          .select()
          .from(turns)
          .where(
            or(
              asked.length > 0
                ? sql`(${turns.jobId}, ${turns.turnIndex}) in (values ${sql.join(asked, sql`, `)})`
                : undefined,
              conversationIds.length > 0 ? inConversations : undefined
            )
          )
          .orderBy(sql`${turns}.rowid`)
          .all()
      : [];

  return rows;
}
