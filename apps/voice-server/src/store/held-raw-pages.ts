// A thin phone's raw pages the owner's choice keeps out of AUDIO_DIR: their rows stay in `raw_pages`, their bytes are a file
// under `holding/` until every page of it is processed. Then those placed in a time everyone's voice was kept move to
// AUDIO_DIR, the others' key is emptied and the file is deleted, in that order.
import { clock } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";
import { pagePieces, rawPages } from "@voice/db/schema";
import {
  and,
  asc,
  eq,
  getTableColumns,
  gte,
  inArray,
  lt,
  lte,
  sql,
} from "drizzle-orm";

import type { AudioStore } from "./audio-store";
import { pagesKey, storeAudio } from "./audio-store";
import { reportError } from "./error-reporting";
import { HELD, isHeldKey, isNamed } from "./held-keys";
import { sweepLater } from "./holding-sweep";
import {
  everKeptOnlySomeVoices,
  keepsOnlySomeVoices,
} from "./recording-choices";

const ASIDE = `${HELD}/kept`;
/** The key of a raw page whose bytes were deleted. */
export const RAW_PAGE_GONE = "";
/** The key of a raw page whose bytes were lost before they were processed (a restored archive): they may come again. */
export const RAW_PAGE_LOST = "lost";
// Pages with no audio Life could read or place wait this long for a better version of it, and so do silent ones nothing
// came after. Speech not cut yet is never let go.
const UNCUT_MS = 7 * 86_400_000;

export const heldRawPagesKey = (
  sourceId: string,
  firstPage: number,
  sha: string
) => `${HELD}/pages/${sourceId}/${firstPage}-${sha}.bin`;

// Files of raw pages a read failed on, and since when. Another program holds one for a moment (Windows), or a disk is away;
// what still can't be read an hour later won't be.
const unread = new Map<string, number>();
const UNREAD_MS = 3_600_000;

/**
 * A file of raw pages. Null when it won't be read any more, "later" while it still may. While everyone's voice is kept,
 * only what the store says.
 */
export async function readRawFile(db: Db, audio: AudioStore, key: string) {
  if (!everKeptOnlySomeVoices()) {
    return await audio.get(key);
  }
  const bytes = await audio.get(key).catch((error: unknown) => {
    reportError(db, "raw pages read", error);
    return "later" as const;
  });
  const isOver =
    bytes instanceof Uint8Array ||
    (bytes === null && key.startsWith(`${HELD}/`));
  const now = clock().getTime();
  const since = unread.get(key) ?? now;
  if (isOver || now - since >= UNREAD_MS) {
    unread.delete(key);
    return bytes === "later" ? null : bytes;
  }
  unread.set(key, since);
  return "later" as const;
}

/** Deletes a file under `holding/` no page's row names, or leaves it to the sweep. */
export async function deleteHeldRaw(db: Db, audio: AudioStore, key: string) {
  if (isNamed(db, key)) {
    return;
  }
  await audio.delete(key).catch((error: unknown) => {
    reportError(db, "held raw pages delete", error);
    sweepLater(db);
  });
}

// Pages whose file is gone without being processed. Their rows say they were held, so their bytes come back to the holding
// store alone (`restoreLostPages`). Until then labeling and the cut pass over them.
export function forgetLostRawPages(db: Db, keys: string[]) {
  if (keys.length > 0) {
    db.update(rawPages)
      .set({ objectKey: RAW_PAGE_LOST })
      .where(and(isHeldKey, inArray(rawPages.objectKey, keys)))
      .run();
  }
}

/**
 * Pages whose bytes are not as they came (one would be placed wrong, and those after it with it), or are gone, count as
 * lost, so nothing waits for them. A damaged file goes once no other page is in it. True when there are
 * some. Nothing is checked while everyone's voice is kept.
 */
export async function forgetLostPages(
  db: Db,
  audio: AudioStore,
  rows: (typeof rawPages.$inferSelect)[],
  bytes: Map<number, Uint8Array>
) {
  if (!everKeptOnlySomeVoices()) {
    return false;
  }
  const lost = rows.filter(
    (r) => sha256Hex(bytes.get(r.pageIndex) ?? "") !== r.sha256
  );
  for (const { objectKey, pageIndex, sourceId } of lost) {
    db.update(rawPages)
      .set({ objectKey: RAW_PAGE_LOST })
      .where(
        and(
          eq(rawPages.sourceId, sourceId),
          eq(rawPages.pageIndex, pageIndex),
          eq(rawPages.objectKey, objectKey)
        )
      )
      .run();
  }
  for (const key of new Set(lost.map((r) => r.objectKey))) {
    if (key.startsWith(`${HELD}/`)) {
      await deleteHeldRaw(db, audio, key);
    }
  }
  return lost.length > 0;
}

/** Some pages' bytes, back to back, and where each is in them. */
export function partOf<P extends { length: number }>(
  pages: P[],
  bytesOf: (page: P) => Uint8Array
) {
  let end = 0;
  const placed = pages.map((p) => {
    const offset = end;
    end += p.length;
    return { ...p, offset };
  });
  const bytes = new Uint8Array(Buffer.concat(pages.map(bytesOf)));
  return { bytes, pages: placed, sha256: sha256Hex(bytes) };
}

type PageWithBytes = {
  bytes: Uint8Array;
  row: typeof rawPages.$inferSelect;
};

/** Held pages placed in a time everyone's voice was kept go to AUDIO_DIR. False while their file must stay for them. */
export const keepPlacedPages = (
  db: Db,
  audio: AudioStore,
  pages: (PageWithBytes & { at: { end: number; start: number } })[]
) =>
  keepRawPages(
    db,
    audio,
    pages.filter(
      ({ at, row }) =>
        row.objectKey.startsWith(`${HELD}/`) && !keepsOnlySomeVoices(at)
    )
  );

/** Whether a file has only pages to keep, which wait for AUDIO_DIR: they were placed for the last time. */
export const isKeptAside = (key: string) => key.startsWith(`${ASIDE}/`);

export const pagesInFile = (db: Db, key: string) =>
  db
    .select()
    .from(rawPages)
    .where(and(isHeldKey, eq(rawPages.objectKey, key)))
    .orderBy(asc(rawPages.pageIndex))
    .all();

/** Moves held pages to AUDIO_DIR. While it can't be written they wait in a file of their own, so the rest of theirs goes. */
export async function keepRawPages(
  db: Db,
  audio: AudioStore,
  pages: PageWithBytes[]
) {
  const [first] = pages;
  if (!first) {
    return true;
  }
  const part = partOf(
    pages.map(({ bytes, row }) => ({
      bytes,
      index: row.pageIndex,
      length: row.length,
    })),
    ({ bytes }) => bytes
  );
  const { pageIndex, sourceId } = first.row;
  let key = pagesKey(sourceId, pageIndex, part.sha256);
  if (!(await storeAudio(audio, key, part.bytes, part.sha256))) {
    if (pages.every(({ row }) => isKeptAside(row.objectKey))) {
      return false;
    }
    key = `${ASIDE}/${sourceId}/${pageIndex}-${part.sha256}.bin`;
    if (!(await storeAudio(audio, key, part.bytes, part.sha256))) {
      sweepLater(db);
      return false;
    }
  }
  db.transaction((tx) => {
    for (const { index, offset } of part.pages) {
      tx.update(rawPages)
        .set({ objectKey: key, offset })
        .where(
          and(eq(rawPages.sourceId, sourceId), eq(rawPages.pageIndex, index))
        )
        .run();
    }
  });
  for (const old of new Set(pages.map(({ row }) => row.objectKey))) {
    await deleteHeldRaw(db, audio, old);
  }
  return true;
}

// The files of a source every page of which is done: labeled, and cut with every piece it is
// in. A piece is read whole (page-processing.ts), so nothing over any page of those pieces may still wait or be taken back:
// no recording that waits, no fragment or job the archive hasn't sent, and no lost page that may come again. A bare `+` keeps a query on the index of last pages:
// what is not done is near the newest.
export const doneFilesSql = (sourceId: string) => sql`
  with files as (
    select object_key as key, min(page_index) as first, max(page_index) as last, max(received_at) as received
    from raw_pages where source_id = ${sourceId} and ${isHeldKey}
    group by object_key having min(labeled) = 1
  ), reach as (
    select f.key, f.received,
      min(f.first, coalesce((select min(+p.first_page) from page_pieces p where p.source_id = ${sourceId}
        and +p.first_page <= f.last and p.last_page >= f.first), f.first)) as lo,
      max(f.last, coalesce((select max(p.last_page) from page_pieces p where p.source_id = ${sourceId}
        and +p.first_page <= f.last and p.last_page >= f.first), f.last)) as hi
    from files f
  )
  select f.key, f.received from reach f join sources s on s.id = ${sourceId}
  where not exists (select 1 from held_pages h where h.source_id = s.id and h.settled_at is null
      and +h.first_page <= f.hi and h.last_page >= f.lo)
    and not exists (select 1 from speech_fragments o where o.source_id = s.id and o.object_key is not null
      and +o.first_page <= f.hi and o.last_page >= f.lo)
    and not exists (select 1 from transcription_jobs j where j.source_id = s.id and j.state in ('queued', 'submitted')
      and +j.first_page <= f.hi and j.last_page >= f.lo)
    and case when f.received < ${clock().getTime() - UNCUT_MS}
      then not exists (select 1 from page_pieces p where p.source_id = s.id and p.speech <> '[]'
        and +p.first_page <= f.hi and p.last_page >= max(f.lo, s.pages_cut_from))
      else f.hi < s.pages_cut_from
        and not exists (select 1 from raw_pages l where l.source_id = s.id and l.page_index between f.lo and f.hi
          and l.object_key = ${RAW_PAGE_LOST})
        and not exists (select 1 from raw_pages where raw_pages.source_id = s.id and ${isHeldKey}
          and raw_pages.object_key = f.key
          and not exists (select 1 from page_pieces p where p.source_id = s.id
            and +p.first_page <= raw_pages.page_index and p.last_page >= raw_pages.page_index)) end`;
const doneFiles = (db: Pick<Db, "all">, sourceId: string) =>
  db.all<{ key: string; received: number }>(doneFilesSql(sourceId));

/**
 * A source's done files, each with the pieces its pages are in. Their pages can be placed for good now, and for the last
 * time: once the file goes, no other file's pages of the same pieces can be.
 */
export const doneRawFiles = (db: Db, sourceId: string) =>
  doneFiles(db, sourceId).map(({ key, received }) => ({
    /** It waited long enough for a read that works: what is in it was processed, so it goes as it is. */
    isOld: received < clock().getTime() - UNCUT_MS,
    key,
    pieces: db
      .selectDistinct(getTableColumns(pagePieces))
      .from(rawPages)
      .innerJoin(
        pagePieces,
        and(
          eq(pagePieces.sourceId, rawPages.sourceId),
          lte(pagePieces.firstPage, rawPages.pageIndex),
          gte(pagePieces.lastPage, rawPages.pageIndex)
        )
      )
      .where(
        and(
          eq(rawPages.sourceId, sourceId),
          isHeldKey,
          eq(rawPages.objectKey, key)
        )
      )
      .all(),
  }));

/**
 * Lets go of every held page of a source that came over 7 days ago, but those to keep, for the caller to call once its passes keep failing: a
 * fault never keeps voices for good.
 */
export async function letGoOfStuckPages(
  db: Db,
  audio: AudioStore,
  sourceId: string
) {
  const old = and(
    eq(rawPages.sourceId, sourceId),
    isHeldKey,
    sql`${rawPages.objectKey} not like ${`${ASIDE}/%`}`,
    lt(rawPages.receivedAt, new Date(clock().getTime() - UNCUT_MS))
  );
  const keys = db
    .selectDistinct({ key: rawPages.objectKey })
    .from(rawPages)
    .where(old)
    .all();
  db.update(rawPages)
    .set({ labeled: true, objectKey: RAW_PAGE_GONE })
    .where(old)
    .run();
  for (const { key } of keys) {
    await deleteHeldRaw(db, audio, key);
  }
}

/** Lets a source's `files` go, those still done. The rows first, then the file: a start deletes one no row names. */
export async function letGoOfRawPages(
  db: Db,
  audio: AudioStore,
  sourceId: string,
  files: string[]
) {
  const gone = db.transaction((tx) => {
    const keys = doneFiles(tx, sourceId)
      .map(({ key }) => key)
      .filter((key) => files.includes(key));
    if (keys.length > 0) {
      tx.update(rawPages)
        .set({ objectKey: RAW_PAGE_GONE })
        .where(and(isHeldKey, inArray(rawPages.objectKey, keys)))
        .run();
    }
    return keys;
  });
  for (const key of gone) {
    await deleteHeldRaw(db, audio, key);
  }
}

// Whether some page of [first, last] has no bytes, deleted once processed or lost: that stretch can't be read.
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
          inArray(rawPages.objectKey, [RAW_PAGE_GONE, RAW_PAGE_LOST])
        )
      )
      .limit(1)
      .get()
  );
