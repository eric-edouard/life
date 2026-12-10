import type { Db } from "@voice/db";
import { isPendant, sources } from "@voice/db/schema";
import { inArray, sql } from "drizzle-orm";
export function markDirty(
  tx: Pick<Db, "update">,
  sourceIds: string[],
  [from, to]: [Date | number, Date | number]
) {
  if (sourceIds.length === 0) {
    return;
  }
  const [a, b] = [new Date(from).getTime(), new Date(to).getTime()];
  tx.update(sources)
    .set({
      dirtyFrom: sql`min(coalesce(${sources.dirtyFrom}, ${a}), ${a})`,
      dirtyTo: sql`max(coalesce(${sources.dirtyTo}, ${b}), ${b})`,
    })
    .where(inArray(sources.id, sourceIds))
    .run();
}
export const pendantSources = (db: Pick<Db, "select">) =>
  db
    .select({ id: sources.id })
    .from(sources)
    .where(isPendant)
    .all()
    .map((r) => r.id);
