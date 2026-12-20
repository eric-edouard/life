import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { alertPushToken } from "@voice/db/schema";
import { desc, eq, inArray, max } from "drizzle-orm";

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
    const stale = tx
      .select({ id: alertPushToken.id })
      .from(alertPushToken)
      .orderBy(desc(alertPushToken.updatedAt), desc(alertPushToken.id))
      .all()
      .slice(MAX_PUSH_TOKENS)
      .map((r) => r.id);
    if (stale.length > 0) {
      tx.delete(alertPushToken).where(inArray(alertPushToken.id, stale)).run();
    }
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
