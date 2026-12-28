// The page ledger (`held_pages`): which pages went to the holding store (holding.ts) instead of the archive, and how it ended.
// Read only once a choice kept only some voices, so an owner who never made one pays nothing for it.
import type { Db } from "@voice/db";
import { heldPages, holdsPages, speechFragments } from "@voice/db/schema";
import { and, eq, gt, lt, sql } from "drizzle-orm";

import { everKeptOnlySomeVoices } from "./recording-choices";

interface PagesOfSource {
  pages: [number, number][];
  sourceId: string;
}

// The ledger's rows that hold any of these pages. Those it lost don't: the phone may send them again.
const ledgerOf = (db: Pick<Db, "select">, { pages, sourceId }: PagesOfSource) =>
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

/** Whether any of these pages ever went to the holding store, those lost from it too. */
export const wasHeld = (
  db: Pick<Db, "select">,
  { pages, sourceId }: PagesOfSource
) =>
  Boolean(
    db
      .select({ id: heldPages.id })
      .from(heldPages)
      .where(
        and(eq(heldPages.sourceId, sourceId), holdsPages("held_pages", pages))
      )
      .limit(1)
      .get()
  );

// What the ledger answers an upload: the recording it is, sent again; "held" when it shares only some pages; null when
// the ledger holds none. Asked only once a choice kept only some voices.
export function heldAlready(db: Pick<Db, "select">, upload: PagesOfSource) {
  const rows = ledgerOf(db, upload);
  const wanted = JSON.stringify(upload.pages);
  const same = rows.find(({ pages }) => JSON.stringify(pages) === wanted);
  return same
    ? { id: same.id, jobId: null, pages: same.pages }
    : rows.length > 0
      ? ("held" as const)
      : null;
}

/** What the archive gives back (a late quiet range, audio it lost) may come again: it waits and is judged as the first time. */
export const reopenReleased = (
  tx: Pick<Db, "update">,
  { pages, sourceId }: { [K in keyof PagesOfSource]: PagesOfSource[K] | null }
) => {
  if (pages !== null && sourceId !== null && everKeptOnlySomeVoices()) {
    tx.update(heldPages)
      .set({ outcome: "lost" })
      .where(
        and(
          eq(heldPages.sourceId, sourceId),
          eq(heldPages.outcome, "released"),
          holdsPages("held_pages", pages)
        )
      )
      .run();
  }
};

/** Whether something of [start, end] was let into the archive from the holding store: a recording keeps its id there. */
export const isPartReleased = (
  db: Pick<Db, "select">,
  sourceId: string,
  { end, start }: { end: number; start: number }
) =>
  db
    .select({ map: speechFragments.map })
    .from(speechFragments)
    .innerJoin(heldPages, eq(heldPages.id, speechFragments.id))
    .where(
      and(
        eq(speechFragments.sourceId, sourceId),
        gt(speechFragments.captureEnd, new Date(start)),
        lt(speechFragments.captureStart, new Date(end)),
        eq(heldPages.outcome, "released")
      )
    )
    .all()
    .some(({ map }) => map.segments.some(([a, b]) => a < end && b > start));

// The page ranges the ledger holds from `from` on, as a phone or the page processor must leave them out.
export const ledgerPages = (db: Db, sourceId: string, from: number) =>
  everKeptOnlySomeVoices()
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
