import { clock } from "@life/server/src/core/clock";
import { CONVERSATION_ENDS_AFTER } from "@life/server/src/core/quiet";
import type { Db } from "@voice/db";
import {
  conversations,
  ownerEdits,
  sources,
  timelineSpans,
  turns,
} from "@voice/db/schema";
import type { SQL } from "drizzle-orm";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  sql,
} from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { classifyConversationsSql } from "./conversation-reads";
import { readJobWordsIn } from "./jobs";

export function conversationsBefore(tx: Db, sourceId: string, from: number) {
  return tx
    .select({
      end: conversations.captureEndedAt,
      start: conversations.captureStartedAt,
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.sourceId, sourceId),
        isNull(conversations.retiredAt),
        lte(conversations.captureStartedAt, new Date(from))
      )
    )
    .orderBy(desc(conversations.captureStartedAt))
    .all();
}

export function nextClosedConversation(tx: Db, sourceId: string, to: number) {
  return tx
    .select({ start: conversations.captureStartedAt })
    .from(conversations)
    .where(
      and(
        eq(conversations.sourceId, sourceId),
        isNull(conversations.retiredAt),
        isNotNull(conversations.closedAt),
        gt(conversations.captureStartedAt, new Date(to))
      )
    )
    .orderBy(asc(conversations.captureStartedAt))
    .limit(1)
    .get();
}

export function liveGroupingEdits(db: Pick<Db, "select">) {
  return db
    .select()
    .from(ownerEdits)
    .where(
      and(
        isNull(ownerEdits.undoneAt),
        inArray(ownerEdits.kind, ["split", "merge"])
      )
    )
    .orderBy(asc(ownerEdits.editedAt), asc(ownerEdits.createdAt))
    .all();
}

export function groupingSource(tx: Db, sourceId: string) {
  return tx.select().from(sources).where(eq(sources.id, sourceId)).get();
}

export function clearSourceDirty(tx: Db, sourceId: string) {
  return tx
    .update(sources)
    .set({ dirtyFrom: null, dirtyTo: null })
    .where(eq(sources.id, sourceId))
    .run();
}

export function dirtySources(db: Db) {
  return db
    .select({ id: sources.id })
    .from(sources)
    .where(isNotNull(sources.dirtyFrom))
    .all();
}

export function groupingSpans(
  tx: Db,
  sourceId: string,
  bounds: { cut: number; stop: number }
) {
  return tx
    .select()
    .from(timelineSpans)
    .where(
      and(
        eq(timelineSpans.sourceId, sourceId),
        overlapping(timelineSpans.startAt, timelineSpans.endAt, bounds)
      )
    )
    .orderBy(asc(timelineSpans.startAt))
    .all();
}

export function groupingConversations(
  tx: Db,
  sourceId: string,
  bounds: { cut: number; stop: number }
) {
  return tx
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.sourceId, sourceId),
        ne(conversations.kind, "imported"),
        overlapping(
          conversations.captureStartedAt,
          conversations.captureEndedAt,
          bounds
        )
      )
    )
    .all();
}

export function retireGroupedConversation(
  tx: Db,
  conversationId: string,
  successorId: string | null
) {
  return tx
    .update(conversations)
    .set({ retiredAt: clock(), successorId })
    .where(eq(conversations.id, conversationId))
    .run();
}

export function upsert(
  tx: Db,
  sourceId: string,
  id: string,
  g: { start: number; end: number }
) {
  const range = {
    captureEndedAt: new Date(g.end),
    captureStartedAt: new Date(g.start),
    retiredAt: null,
    successorId: null,
  };
  tx.insert(conversations)
    .values({ ...range, id, sourceId })
    .onConflictDoUpdate({ set: range, target: conversations.id })
    .run();
}

export function closeAndClassify(
  tx: Db,
  { heardThrough, id: sourceId }: typeof sources.$inferSelect,
  regrouped: { cut: number; stop: number } | null,
  written: { conversations: string[] }
) {
  const bound = (finite: boolean, test: SQL) => (finite ? test : sql`true`);
  const window = regrouped
    ? sql`(${bound(
        Number.isFinite(regrouped.cut),
        sql`c.capture_ended_at > ${regrouped.cut}`
      )} and ${bound(
        Number.isFinite(regrouped.stop),
        sql`c.capture_started_at < ${regrouped.stop}`
      )})`
    : sql`false`;
  const closeBy = heardThrough
    ? heardThrough.getTime() - CONVERSATION_ENDS_AFTER
    : null;
  const rows = tx.all<{ id: string }>(
    classifyConversationsSql(sourceId, window, closeBy, clock().getTime())
  );
  written.conversations.push(...rows.map((r) => r.id));
}

export const readGroupingWords = (
  tx: Db,
  sourceId: string,
  bounds: { cut: number; stop: number }
) =>
  readJobWordsIn(tx, sourceId, overlapping(turns.startAt, turns.endAt, bounds));

export const writeSourceGrouping = <T>(
  db: Db,
  decide: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0]) => T
) => db.transaction(decide);

export const overlapping = (
  start: SQLiteColumn,
  end: SQLiteColumn,
  { cut, stop }: { cut: number; stop: number }
) =>
  and(
    Number.isFinite(cut) ? gt(end, new Date(cut)) : undefined,
    Number.isFinite(stop) ? lt(start, new Date(stop)) : undefined
  );
