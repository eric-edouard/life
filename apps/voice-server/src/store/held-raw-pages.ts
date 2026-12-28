// A thin phone's raw pages the owner's choice keeps out of AUDIO_DIR: their rows stay in `raw_pages`, their bytes are a file
// under `holding/` until every page of it is processed. Then those placed in a time everyone's voice was kept move to
// AUDIO_DIR, the other rows' key is emptied and the file is deleted.
import { clock } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";
import { pagePieces, rawPages } from "@voice/db/schema";
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  like,
  lte,
  max,
  min,
  sql,
} from "drizzle-orm";

import type { AudioStore } from "./audio-store";
import { pagesKey, storeAudio } from "./audio-store";
import {
  everKeptOnlySomeVoices,
  keepsOnlySomeVoices,
} from "./recording-choices";

export const HELD = "holding";
/** Where the keys of raw pages kept in AUDIO_DIR start (`pagesKey`). */
export const PLAIN = "pages";
const LIKE_HELD = `${HELD}/%`;
/** The key of a raw page whose bytes were deleted. */
export const RAW_PAGE_GONE = "";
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
    tx.update(rawPages).set({ objectKey: RAW_PAGE_GONE }).where(lost).run();
  });
}

/** Some pages' bytes, back to back, and where each is in them. */
export function partOf<P extends { offset: number; length: number }>(
  pages: P[],
  from: Uint8Array
) {
  let end = 0;
  const placed = pages.map((p) => {
    const offset = end;
    end += p.length;
    return { ...p, offset };
  });
  const bytes = new Uint8Array(
    Buffer.concat(
      pages.map((p) => from.subarray(p.offset, p.offset + p.length))
    )
  );
  return { bytes, pages: placed, sha256: sha256Hex(bytes) };
}

// The files of a source every page of which is done: labeled, and cut with every piece it is in. A piece is read whole
// (page-processing.ts), so nothing over any page of those pieces may still wait or be taken back: no recording that waits,
// no fragment or job the archive hasn't sent.
const doneFiles = (db: Pick<Db, "all">, sourceId: string) =>
  db
    .all<{ key: string }>(
      sql`
      with files as (
        select object_key as key, min(page_index) as first, max(page_index) as last, max(received_at) as received
        from raw_pages where source_id = ${sourceId} and object_key like ${LIKE_HELD}
        group by object_key having min(labeled) = 1
      ), reach as (
        select f.key, f.received, f.last,
          min(f.first, coalesce(min(p.first_page), f.first)) as lo, max(f.last, coalesce(max(p.last_page), f.last)) as hi
        from files f left join page_pieces p on p.source_id = ${sourceId}
          and p.first_page <= f.last and p.last_page >= f.first
        group by f.key, f.received, f.first, f.last
      )
      select f.key from reach f join sources s on s.id = ${sourceId}
      where not exists (select 1 from held_pages h where h.source_id = s.id and h.settled_at is null
          and h.first_page <= f.hi and h.last_page >= f.lo)
        and not exists (select 1 from speech_fragments o where o.source_id = s.id and o.object_key is not null
          and o.first_page <= f.hi and o.last_page >= f.lo)
        and not exists (select 1 from transcription_jobs j where j.source_id = s.id and j.state in ('queued', 'submitted')
          and j.first_page <= f.hi and j.last_page >= f.lo)
        and case when f.received < ${clock().getTime() - UNCUT_MS}
          then not exists (select 1 from page_pieces p where p.source_id = s.id and p.speech <> '[]'
            and p.first_page <= f.hi and p.last_page >= max(f.lo, s.pages_cut_from))
          else f.hi < s.pages_cut_from
            and not exists (select 1 from raw_pages r where r.source_id = s.id and r.object_key = f.key
              and not exists (select 1 from page_pieces p where p.source_id = s.id
                and p.first_page <= r.page_index and p.last_page >= r.page_index)) end`
    )
    .map(({ key }) => key);

// A done file's pages that turned out, once placed, to be of a time everyone's voice was kept: these stay, in AUDIO_DIR.
const pagesToKeep = (db: Db, sourceId: string, key: string) =>
  db
    .select({
      end: max(pagePieces.endAt),
      index: rawPages.pageIndex,
      length: rawPages.length,
      offset: rawPages.offset,
      start: min(pagePieces.startAt),
    })
    .from(rawPages)
    .innerJoin(
      pagePieces,
      and(
        eq(pagePieces.sourceId, rawPages.sourceId),
        lte(pagePieces.firstPage, rawPages.pageIndex),
        gte(pagePieces.lastPage, rawPages.pageIndex)
      )
    )
    .where(and(eq(rawPages.sourceId, sourceId), eq(rawPages.objectKey, key)))
    .groupBy(rawPages.pageIndex)
    .orderBy(asc(rawPages.pageIndex))
    .all()
    .filter(
      ({ end, start }) =>
        end !== null &&
        start !== null &&
        !keepsOnlySomeVoices({ end: end.getTime(), start: start.getTime() })
    );

/** Lets a source's done files go. The rows first, then the file: a start deletes one whose rows name it no more. */
export async function letGoOfRawPages(
  db: Db,
  audio: AudioStore,
  sourceId: string
) {
  if (!everKeptOnlySomeVoices()) {
    return;
  }
  for (const key of doneFiles(db, sourceId)) {
    const keep = pagesToKeep(db, sourceId, key);
    const bytes = keep.length > 0 ? await audio.get(key) : new Uint8Array();
    if (!bytes) {
      continue;
    }
    const part = partOf(keep, bytes);
    const kept = pagesKey(sourceId, keep[0]?.index ?? 0, part.sha256);
    if (
      keep.length > 0 &&
      !(await storeAudio(audio, kept, part.bytes, part.sha256))
    ) {
      continue;
    }
    const isLetGo = db.transaction((tx) => {
      // Something may have been taken back while the file was written.
      if (!doneFiles(tx, sourceId).includes(key)) {
        return false;
      }
      for (const { index, offset } of part.pages) {
        tx.update(rawPages)
          .set({ objectKey: kept, offset })
          .where(
            and(eq(rawPages.sourceId, sourceId), eq(rawPages.pageIndex, index))
          )
          .run();
      }
      tx.update(rawPages)
        .set({ objectKey: RAW_PAGE_GONE })
        .where(
          and(eq(rawPages.sourceId, sourceId), eq(rawPages.objectKey, key))
        )
        .run();
      return true;
    });
    if (isLetGo) {
      await audio.delete(key);
    }
  }
}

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
          eq(rawPages.objectKey, RAW_PAGE_GONE)
        )
      )
      .limit(1)
      .get()
  );
