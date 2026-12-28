// A thin phone's raw pages the owner's choice keeps out of AUDIO_DIR: their rows stay in `raw_pages`, their bytes are a file
// under `holding/` until every page of it is processed. Then the row's key is emptied and the file deleted, in that order.
import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { rawPages } from "@voice/db/schema";
import { and, eq, inArray, like, sql } from "drizzle-orm";

import { everKeptOnlySomeVoices } from "./recording-choices";

export const HELD = "holding";
const LIKE_HELD = `${HELD}/%`;
/** The key of a raw page whose bytes were deleted. */
export const GONE = "";
// Pages with no audio Life could read or place wait this long for a better version of it, and so do silent ones nothing
// came after. Speech not cut yet is never let go.
const UNCUT_MS = 7 * 86_400_000;

export const heldRawPagesKey = (
  sourceId: string,
  firstPage: number,
  sha: string
) => `${HELD}/pages/${sourceId}/${firstPage}-${sha}.bin`;

export const heldRawKeys = (db: Db) =>
  db
    .selectDistinct({ key: rawPages.objectKey })
    .from(rawPages)
    .where(like(rawPages.objectKey, LIKE_HELD))
    .all()
    .map(({ key }) => key);

// Pages whose file is gone without being processed: one never labeled may come again from its phone, and one that was
// labeled is passed over.
export function forgetLostRawPages(db: Db, keys: string[]) {
  if (keys.length === 0) {
    return;
  }
  db.transaction((tx) => {
    const lost = inArray(rawPages.objectKey, keys);
    tx.delete(rawPages)
      .where(and(lost, eq(rawPages.labeled, false)))
      .run();
    tx.update(rawPages).set({ objectKey: GONE }).where(lost).run();
  });
}

// The files of a source every page of which is done: labeled, cut (with each piece it is in), and in no recording that
// still waits. Their rows are emptied here; the caller deletes the files, and a start does if it is cut off.
export const letGoOfRawPages = (db: Db, sourceId: string) => {
  if (!everKeptOnlySomeVoices()) {
    return [];
  }
  return db.transaction((tx) => {
    const done = tx
      .all<{ key: string }>(
        sql`
      select f.key from (
        select object_key as key, min(page_index) as first, max(page_index) as last, max(received_at) as received
        from raw_pages where source_id = ${sourceId} and object_key like ${LIKE_HELD}
        group by object_key having min(labeled) = 1
      ) f join sources s on s.id = ${sourceId}
      where not exists (select 1 from held_pages h where h.source_id = s.id and h.settled_at is null
          and h.first_page <= f.last and h.last_page >= f.first)
        and case when f.received < ${clock().getTime() - UNCUT_MS}
          then not exists (select 1 from page_pieces p where p.source_id = s.id and p.speech <> '[]'
            and p.first_page <= f.last and p.last_page >= max(f.first, s.pages_cut_from))
          else f.last < s.pages_cut_from
            and not exists (select 1 from page_pieces p where p.source_id = s.id
              and p.first_page <= f.last and p.last_page >= s.pages_cut_from)
            and not exists (select 1 from raw_pages r where r.source_id = s.id and r.object_key = f.key
              and not exists (select 1 from page_pieces p where p.source_id = s.id
                and p.first_page <= r.page_index and p.last_page >= r.page_index)) end`
      )
      .map(({ key }) => key);
    if (done.length > 0) {
      tx.update(rawPages)
        .set({ objectKey: GONE })
        .where(inArray(rawPages.objectKey, done))
        .run();
    }
    return done;
  });
};

// Whether some page of [first, last] had its bytes deleted: that stretch was processed and can't be read again.
export const isRawGone = (
  db: Db,
  sourceId: string,
  first: number,
  last: number
) =>
  everKeptOnlySomeVoices() &&
  Boolean(
    db
      .select({ page: rawPages.pageIndex })
      .from(rawPages)
      .where(
        and(
          eq(rawPages.sourceId, sourceId),
          sql`${rawPages.pageIndex} between ${first} and ${last}`,
          eq(rawPages.objectKey, GONE)
        )
      )
      .limit(1)
      .get()
  );
