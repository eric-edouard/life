import type { Db } from "@voice/db";
import { hasRawPages, isPendant, sources } from "@voice/db/schema";
import { and, inArray, max, not, sql } from "drizzle-orm";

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
// Every Pendant source: an edit is in capture time, which any of them may hold. Imported
// recordings stay as handed over.
// ponytail: one Pendant today; find the source by the edit's instant when there are several.
export const pendantSources = (db: Pick<Db, "select">) =>
  db
    .select({ id: sources.id })
    .from(sources)
    .where(isPendant)
    .all()
    .map((r) => r.id);

export function phoneHeardThrough(db: Db) {
  return db
    .select({ heard: max(sources.heardThrough) })
    .from(sources)
    .where(and(isPendant, not(hasRawPages())))
    .get();
}
