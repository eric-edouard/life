import type { Db } from "@voice/db";
import { conversations } from "@voice/db/schema";
import { eq } from "drizzle-orm";

export function storeTurnsFingerprint(db: Db, id: string, fp: string | null) {
  return db
    .update(conversations)
    .set({ turnsFp: fp })
    .where(eq(conversations.id, id))
    .run();
}
