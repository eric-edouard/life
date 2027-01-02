import type { Db } from "@voice/db";
import { conversations, settled } from "@voice/db/schema";
import { sql } from "drizzle-orm";

import { runDue } from "../housekeeping/runs";
import { waitingSpans } from "../jobs/held-recordings";
import { conversationFactsSql } from "./conversation-reads";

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

// The most conversations one facts read fingerprints and answers.
export const CONVERSATION_FACTS_PAGE = 200;

export function readConversationFacts<T extends object>(
  db: Db,
  stalledBefore: number,
  ids: string[]
) {
  if (ids.length > CONVERSATION_FACTS_PAGE) {
    throw new RangeError(
      `readConversationFacts reads at most ${CONVERSATION_FACTS_PAGE} conversations`
    );
  }
  return db.all<T>(
    conversationFactsSql(stalledBefore, ids, runDue(db, ids), waitingSpans(db))
  );
}
