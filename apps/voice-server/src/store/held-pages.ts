// The page ledger (`held_pages`): which pages went to the holding store (holding.ts) instead of the archive, and how it ended.
// Read only once a choice was ever stored, so an owner who made none pays nothing for it.
import type { Db } from "@voice/db";
import { heldPages, holdsPages } from "@voice/db/schema";
import { and, eq, sql } from "drizzle-orm";

import type { BlockIdentity } from "./jobs";
import { hasRecordingChoice } from "./recording-choices";

// The ledger's rows that hold any of these pages. Those it lost don't: the phone may send them again.
const ledgerOf = (
  db: Pick<Db, "select">,
  { pages, sourceId }: Pick<BlockIdentity, "pages" | "sourceId">
) =>
  db
    .select()
    .from(heldPages)
    .where(
      and(
        eq(heldPages.sourceId, sourceId),
        holdsPages("held_pages", pages),
        sql`${heldPages.outcome} is not 'lost'`
      )
    )
    .all();

// What the ledger answers an upload: the recording it is, sent again; "held" when it shares only some pages; null when
// the ledger holds none.
export function heldAlready(
  db: Pick<Db, "select">,
  upload: Pick<BlockIdentity, "pages" | "sourceId">
) {
  if (!hasRecordingChoice()) {
    return null;
  }
  const rows = ledgerOf(db, upload);
  const wanted = JSON.stringify(upload.pages);
  const same = rows.find(({ pages }) => JSON.stringify(pages) === wanted);
  return same
    ? { id: same.id, jobId: null, pages: same.pages }
    : rows.length > 0
      ? ("held" as const)
      : null;
}

// The page ranges the ledger holds from `from` on, as a phone or the page processor must leave them out.
export const ledgerPages = (db: Db, sourceId: string, from: number) =>
  hasRecordingChoice()
    ? db
        .select({ pages: heldPages.pages })
        .from(heldPages)
        .where(
          and(
            eq(heldPages.sourceId, sourceId),
            sql`${heldPages.lastPage} >= ${from}`,
            sql`${heldPages.outcome} is not 'lost'`
          )
        )
        .all()
    : [];
