import type { Db } from "@voice/db";
import { conversations, settled } from "@voice/db/schema";
import { sql } from "drizzle-orm";
import { conversationFactsSql } from "./conversation-reads";
import { runDue } from "./runs";

export function openConversations(db: Db) {
  return db.all<{ id: string }>(
    sql`select c.id from conversations c where c.retired_at is null and not ${settled()}`
  );
}

export function updateConversationState(
  tx: Db,
  id: string,
  values: Partial<typeof conversations.$inferInsert>
) {
  return tx
    .update(conversations)
    .set(values)
    .where(sql`${conversations.id} = ${id}`)
    .run();
}

export function readConversationFacts<T extends object>(
  db: Db,
  stalledBefore: number,
  stuck: Date | null,
  scopedIds: string[] | null
) {
  return db.all<T>(
    conversationFactsSql(stalledBefore, stuck, scopedIds, runDue(db, scopedIds))
  );
}

export const commitConversationStates = <T>(db: Db, decide: (tx: Db) => T) =>
  db.transaction(decide);
