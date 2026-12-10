import type { Db } from "@voice/db";
import { conversations, live } from "@voice/db/schema";
import { latestSeqOf, VOICE_CHANGE_KINDS } from "./change-log";

export function liveNamingConversations(db: Db) {
  return db
    .select({ id: conversations.id })
    .from(conversations)
    .where(live)
    .all();
}

export function readNamingSnapshot<T>(db: Db, build: () => T) {
  return db.transaction(() => {
    const seen = latestSeqOf(db, VOICE_CHANGE_KINDS);
    return {
      seen,
      value: build(),
    };
  });
}
