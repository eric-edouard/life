import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import {
  hasRawPages,
  PROCESSED_CODECS,
  pagePieces,
  rawPages,
  sources,
} from "@voice/db/schema";
import {
  and,
  asc,
  between,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lt,
  lte,
  max,
  min,
  ne,
  sql,
} from "drizzle-orm";

import type { SpanFacts } from "../../shared/index";
import { everKeptLess } from "../audio/recording-choices";
import { ledgerPages } from "../jobs/held-pages";
import { RAW_PAGE_LOST } from "../jobs/held-raw-pages";
import { heldPagesNear } from "../jobs/jobs";
import { saveSpans } from "./timeline-spans";

export function ingestState(db: Pick<Db, "select">, sourceId: string) {
  const highest = db
    .select({ index: max(rawPages.pageIndex) })
    .from(rawPages)
    .where(
      and(
        eq(rawPages.sourceId, sourceId),
        // A phone goes on after this one: lost pages are asked for again.
        ne(rawPages.objectKey, RAW_PAGE_LOST)
      )
    )
    .get()?.index;
  return {
    highestPage: highest ?? null,
    labeledUntil: labeledUntil(db, sourceId)?.toISOString() ?? null,
  };
}

export function unstored<T extends { index: number; sha256: string }>(
  db: Db,
  sourceId: string,
  pages: T[]
) {
  const first = pages[0]?.index ?? 0;
  const stored = new Map(
    db
      .select({
        index: rawPages.pageIndex,
        sha256: rawPages.sha256,
        key: rawPages.objectKey,
        offset: rawPages.offset,
        length: rawPages.length,
      })
      .from(rawPages)
      .where(
        and(
          eq(rawPages.sourceId, sourceId),
          between(rawPages.pageIndex, first, first + pages.length - 1)
        )
      )
      .all()
      .map((r) => [r.index, r])
  );
  const clash = pages.find(
    (p) => (stored.get(p.index)?.sha256 ?? p.sha256) !== p.sha256
  );
  if (clash) {
    return { conflict: clash.index };
  }
  // Lost bytes are taken in again as new ones are.
  const lost = new Set(
    [...stored.values()]
      .filter(({ key }) => key === RAW_PAGE_LOST)
      .map(({ index }) => index)
  );
  for (const index of lost) {
    stored.delete(index);
  }
  return { fresh: pages.filter((p) => !stored.has(p.index)), lost, stored };
}

export function commitPages(
  db: Db,
  sourceId: string,
  pages: {
    index: number;
    length: number;
    offset: number;
    key: string;
    sha256: string;
    startMs?: number;
  }[],
  batch: { codec: (typeof rawPages.$inferInsert)["codec"] },
  expectedFresh: number
) {
  return db.transaction((tx) => {
    const now = unstored(tx, sourceId, pages);
    if (now.conflict !== undefined) {
      return now;
    }
    // A competing upload may own different objects. Verify them on retry.
    if (now.fresh.length !== expectedFresh) {
      return "unavailable" as const;
    }
    // The source exists once its pages do (page-processing.ts finds its sources there).
    tx.insert(sources).values({ id: sourceId }).onConflictDoNothing().run();
    if (everKeptLess()) {
      restoreLostPages(tx, sourceId, now.fresh);
    }
    tx.insert(rawPages)
      .values(
        now.fresh.map((p) => ({
          codec: batch.codec,
          length: p.length,
          objectKey: p.key,
          offset: p.offset,
          pageIndex: p.index,
          sha256: p.sha256,
          sourceId,
          startAt: p.startMs === undefined ? null : new Date(p.startMs),
        }))
      )
      .onConflictDoNothing()
      .run();
    return ingestState(tx, sourceId);
  });
}

// Pages whose bytes were lost and came again: their rows are as they were, and the cut goes back to the piece
// they are in.
function restoreLostPages(
  tx: Db,
  sourceId: string,
  pages: { index: number; key: string; offset: number }[]
) {
  let first: number | null = null;
  for (const { index, key, offset } of pages) {
    const restored = tx
      .update(rawPages)
      // The 7 days a part of a piece waits for the rest (`doneFilesSql`) run from now.
      .set({ objectKey: key, offset, receivedAt: clock() })
      .where(
        and(
          eq(rawPages.sourceId, sourceId),
          eq(rawPages.pageIndex, index),
          eq(rawPages.objectKey, RAW_PAGE_LOST)
        )
      )
      .returning({ index: rawPages.pageIndex })
      .all();
    first ??= restored[0]?.index ?? null;
  }
  if (first !== null) {
    // A piece is read whole, so what came again earlier waited for these.
    const piece = tx
      .select({ first: min(pagePieces.firstPage) })
      .from(pagePieces)
      .where(
        and(
          eq(pagePieces.sourceId, sourceId),
          lte(pagePieces.firstPage, first),
          gte(pagePieces.lastPage, first)
        )
      )
      .get();
    const from = piece?.first ?? first;
    tx.update(sources)
      .set({
        pagesCutFrom: sql`min(coalesce(${sources.pagesCutFrom}, ${from}), ${from})`,
      })
      .where(eq(sources.id, sourceId))
      .run();
  }
}

export const pageObjectHeld = (db: Db, key: string) =>
  Boolean(
    db
      .select({ id: rawPages.pageIndex })
      .from(rawPages)
      .where(eq(rawPages.objectKey, key))
      .limit(1)
      .get()
  );

export function labeledUntil(db: Pick<Db, "select">, sourceId: string) {
  return (
    db
      .select({ end: max(pagePieces.endAt) })
      .from(pagePieces)
      .where(eq(pagePieces.sourceId, sourceId))
      .get()?.end ?? null
  );
}

export const allLabeled = (db: Db, sourceId: string) =>
  !db
    .select({ index: rawPages.pageIndex })
    .from(rawPages)
    .where(and(eq(rawPages.sourceId, sourceId), unlabeled))
    .limit(1)
    .get();

export const unlabeled = and(
  inArray(rawPages.codec, PROCESSED_CODECS),
  eq(rawPages.labeled, false),
  ne(rawPages.objectKey, RAW_PAGE_LOST)
);

export function lastPagePiece(db: Db, sourceId: string) {
  return db
    .select()
    .from(pagePieces)
    .where(eq(pagePieces.sourceId, sourceId))
    .orderBy(desc(pagePieces.firstPage))
    .limit(1)
    .get();
}

export function readUnlabeledPages(
  db: Db,
  sourceId: string,
  after: number,
  below: number,
  batchPages: number
) {
  return db
    .select()
    .from(rawPages)
    .where(
      and(
        eq(rawPages.sourceId, sourceId),
        unlabeled,
        gt(rawPages.pageIndex, after),
        lt(rawPages.pageIndex, below)
      )
    )
    .orderBy(asc(rawPages.pageIndex))
    .limit(batchPages)
    .all();
}

export function highestLabeledPage(db: Db, sourceId: string) {
  return (
    db
      .select({ index: max(rawPages.pageIndex) })
      .from(rawPages)
      .where(and(eq(rawPages.sourceId, sourceId), eq(rawPages.labeled, true)))
      .get()?.index ?? null
  );
}

export function spansOf(tx: Db, sourceId: string, first: number, last: number) {
  const rows = tx
    .select()
    .from(pagePieces)
    .where(
      and(
        eq(pagePieces.sourceId, sourceId),
        between(pagePieces.spanFirst, first, last)
      )
    )
    .orderBy(asc(pagePieces.spanFirst), asc(pagePieces.firstPage))
    .all();
  return [...Map.groupBy(rows, (r) => r.spanFirst).values()];
}

export function saveLabeledPages(
  db: Db,
  sourceId: string,
  rows: (typeof pagePieces.$inferInsert)[],
  first: number,
  last: number,
  late: boolean,
  factsOf: (
    tx: Db,
    sourceId: string,
    first: number,
    last: number
  ) => SpanFacts[]
) {
  return db.transaction((tx) => {
    if (rows.length > 0) {
      tx.insert(pagePieces).values(rows).onConflictDoNothing().run();
    }
    tx.update(rawPages)
      .set({ labeled: true })
      .where(
        and(
          eq(rawPages.sourceId, sourceId),
          gte(rawPages.pageIndex, first),
          lte(rawPages.pageIndex, last)
        )
      )
      .run();
    tx.insert(sources)
      .values({ id: sourceId, pagesCutFrom: first })
      .onConflictDoUpdate({
        set: {
          pagesCutFrom: late
            ? sql`min(coalesce(${sources.pagesCutFrom}, ${first}), ${first})`
            : sql`coalesce(${sources.pagesCutFrom}, ${first})`,
        },
        target: sources.id,
      })
      .run();
    // The spans these pieces are in, as grouping reads them.
    const pages = rows.map((r) => r.spanFirst);
    return pages.length > 0
      ? saveSpans(
          tx,
          sourceId,
          factsOf(tx, sourceId, Math.min(...pages), Math.max(...pages))
        )
      : [];
  });
}

export function pagesForPiece(db: Db, piece: typeof pagePieces.$inferSelect) {
  return db
    .select()
    .from(rawPages)
    .where(
      and(
        eq(rawPages.sourceId, piece.sourceId),
        gte(rawPages.pageIndex, piece.firstPage),
        lt(rawPages.pageIndex, piece.lastPage + 1)
      )
    )
    .orderBy(asc(rawPages.pageIndex))
    .all();
}

export function pageCutCursor(db: Db, sourceId: string) {
  return db
    .select({ at: sources.pagesCutFrom })
    .from(sources)
    .where(eq(sources.id, sourceId))
    .get();
}

export function savePageCutCursor(
  db: Db,
  sourceId: string,
  from: number,
  to: number
) {
  return db
    .update(sources)
    .set({ pagesCutFrom: to })
    .where(and(eq(sources.id, sourceId), eq(sources.pagesCutFrom, from)))
    .returning({ id: sources.id })
    .all();
}

export function nearbyPagePieces(
  db: Db,
  sourceId: string,
  wide: [number, number]
) {
  return db
    .select()
    .from(pagePieces)
    .where(
      and(
        eq(pagePieces.sourceId, sourceId),
        lt(pagePieces.startAt, new Date(wide[1] + 1000)),
        gt(pagePieces.endAt, new Date(wide[0] - 1000))
      )
    )
    .all();
}

export function sourceHeardThrough(db: Db, sourceId: string) {
  return db
    .select({ heard: sources.heardThrough })
    .from(sources)
    .where(eq(sources.id, sourceId))
    .get();
}

export function newestPageReceived(db: Db, sourceId: string) {
  return db
    .select({ received: max(rawPages.receivedAt) })
    .from(rawPages)
    .where(eq(rawPages.sourceId, sourceId))
    .get();
}

export function saveSourceProgress(
  db: Db,
  sourceId: string,
  heard: number,
  sent: number | null
) {
  return db
    .update(sources)
    .set({
      heardThrough: new Date(heard),
      sentThrough: new Date(sent ?? heard),
    })
    .where(eq(sources.id, sourceId))
    .run();
}

export function rawPageSources(db: Db) {
  return db.select({ id: sources.id }).from(sources).where(hasRawPages()).all();
}

const pieceQuery = (db: Db, sourceId: string, page: number, until: number) =>
  db
    .select()
    .from(pagePieces)
    .where(
      and(
        eq(pagePieces.sourceId, sourceId),
        gte(pagePieces.lastPage, page),
        lt(pagePieces.startAt, new Date(until))
      )
    )
    .orderBy(asc(pagePieces.firstPage));
export const firstPieceFrom = (
  db: Db,
  sourceId: string,
  page: number,
  until: number
) => pieceQuery(db, sourceId, page, until).limit(1).get();
export const piecesFrom = (
  db: Db,
  sourceId: string,
  page: number,
  until: number
) => pieceQuery(db, sourceId, page, until).all();
export const heldWindowPages = (
  db: Db,
  sourceId: string,
  wanted: [number, number][],
  from: number,
  until: number
) => [
  ...heldPagesNear(db, sourceId, wanted, (start, end) =>
    and(gt(end, new Date(from)), lt(start, new Date(until)))
  ),
  ...ledgerPages(db, sourceId, wanted[0]?.[0] ?? 0),
];
