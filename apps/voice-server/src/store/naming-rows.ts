import type { Db } from "@voice/db";
import { conversations, live } from "@voice/db/schema";
import { and, sql } from "drizzle-orm";
import { latestSeqOf, VOICE_CHANGE_KINDS } from "./change-log";

export function* liveNamingConversations(
  db: Db,
  limit = 128
): Generator<{ id: string; started: Date }> {
  let after: { id: string; started: Date } | undefined;
  while (true) {
    const rows = db
      .select({ id: conversations.id, started: conversations.captureStartedAt })
      .from(conversations)
      .where(
        and(
          live,
          after
            ? sql`(${conversations.captureStartedAt}, ${conversations.id}) > (${after.started.getTime()}, ${after.id})`
            : undefined
        )
      )
      .orderBy(conversations.captureStartedAt, conversations.id)
      .limit(limit)
      .all();
    yield* rows;
    if (rows.length < limit) {
      return;
    }
    after = rows.at(-1);
  }
}

export const readNamingSnapshot = <T>(
  db: Db,
  build: () => T
): { seen: number; value: T } =>
  db.transaction(() => {
    const seen = latestSeqOf(db, VOICE_CHANGE_KINDS);
    return {
      seen,
      value: build(),
    };
  });
