import type { Db } from "@voice/db";
import { appleHealth } from "@voice/db/schema";
import { eq, gt } from "drizzle-orm";

export type AppleHealthRow = typeof appleHealth.$inferInsert;

// Stores each measurement unless an identical one is held; a changed one replaces it. The count stored.
export function storeAppleHealth(
  db: Db,
  rows: (AppleHealthRow & { id: string })[]
) {
  return db.transaction((tx) => {
    let count = 0;
    for (const row of rows) {
      const previous = tx
        .select()
        .from(appleHealth)
        .where(eq(appleHealth.id, row.id))
        .get();
      if (previous) {
        const heldByKey = new Map<string, unknown>(Object.entries(previous));
        if (
          Object.entries(row).every(([key, value]) => {
            const held = heldByKey.get(key);
            return value instanceof Date && held instanceof Date
              ? value.getTime() === held.getTime()
              : value === held;
          })
        ) {
          continue;
        }
      }
      tx.delete(appleHealth).where(eq(appleHealth.id, row.id)).run();
      tx.insert(appleHealth).values(row).run();
      count += 1;
    }
    return count;
  });
}

// The measurements after a cursor (`seq`), in sequence order.
export const readAppleHealth = (
  db: Pick<Db, "select">,
  after: number,
  limit: number
) =>
  db
    .select()
    .from(appleHealth)
    .where(gt(appleHealth.seq, after))
    .orderBy(appleHealth.seq)
    .limit(limit)
    .all();
