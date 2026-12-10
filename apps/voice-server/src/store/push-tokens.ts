import type { Db } from "@voice/db";
import { alertPushToken } from "@voice/db/schema";
import { eq } from "drizzle-orm";

export function storePushToken(db: Db, pushToken: string) {
  db.insert(alertPushToken)
    .values({ id: 1, pushToken })
    .onConflictDoUpdate({ set: { pushToken }, target: alertPushToken.id })
    .run();
}

export function latestPushToken(db: Db) {
  const row = db
    .select({ pushToken: alertPushToken.pushToken })
    .from(alertPushToken)
    .where(eq(alertPushToken.id, 1))
    .get();
  return row?.pushToken ?? null;
}

export function deletePushToken(db: Db, pushToken: string) {
  return db
    .delete(alertPushToken)
    .where(eq(alertPushToken.pushToken, pushToken))
    .run();
}
