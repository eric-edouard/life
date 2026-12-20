import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { alertPushToken } from "@voice/db/schema";
import { desc, eq, max, notInArray } from "drizzle-orm";

// Cap stored tokens so stale uninstalled devices cannot accumulate unboundedly before APNs drops them.
const MAX_PUSH_TOKENS = 10;

export function storePushToken(db: Db, pushToken: string) {
  const now = clock();
  db.transaction((tx) => {
    const existing = tx
      .select({ id: alertPushToken.id })
      .from(alertPushToken)
      .where(eq(alertPushToken.pushToken, pushToken))
      .get();
    if (existing) {
      tx.update(alertPushToken)
        .set({ updatedAt: now })
        .where(eq(alertPushToken.id, existing.id))
        .run();
      return;
    }
    const maxId =
      tx
        .select({ maxId: max(alertPushToken.id) })
        .from(alertPushToken)
        .get()?.maxId ?? 0;
    tx.insert(alertPushToken)
      .values({ id: maxId + 1, pushToken, updatedAt: now })
      .run();
    const newest = tx
      .select({ id: alertPushToken.id })
      .from(alertPushToken)
      .orderBy(desc(alertPushToken.updatedAt), desc(alertPushToken.id))
      .limit(MAX_PUSH_TOKENS);
    tx.delete(alertPushToken)
      .where(notInArray(alertPushToken.id, newest))
      .run();
  });
}

export function listPushTokens(db: Db): string[] {
  return db
    .select({ pushToken: alertPushToken.pushToken })
    .from(alertPushToken)
    .orderBy(desc(alertPushToken.updatedAt), desc(alertPushToken.id))
    .all()
    .map((r) => r.pushToken);
}

export function latestPushToken(db: Db) {
  return listPushTokens(db)[0] ?? null;
}

export function deletePushToken(db: Db, pushToken: string) {
  return db
    .delete(alertPushToken)
    .where(eq(alertPushToken.pushToken, pushToken))
    .run();
}
