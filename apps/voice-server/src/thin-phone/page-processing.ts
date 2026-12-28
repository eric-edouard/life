// A thin phone's raw pages (pages.ts) become speech fragments on the server, by the iPhone's rules
// (page-rules.ts; docs/processing.md, "Phones send pages"). Each source gets bounded passes, which
// the tick, every stored batch and every word from the Mac start (`poke`):
// 1. Label (page-labels.ts): the next pages placed in time and labeled by Silero.
//    Its timeline spans (timeline-spans.ts) are written from the pieces, as the iPhone sends its own.
// 2. Cut: from `sources.pagesCutFrom`, the kept speech of pages no job or fragment holds becomes
//    fragments (`SpeechFragment.next`) stored through cutter.ts `storeFragment`, the same door the
//    iPhone's uploads use, so `holderOf`, the quiet ranges, `claim`, blocks and paid-once hold
//    unchanged. The cursor moves by compare-and-set: a fragment withdrawn meanwhile moved it back
//    (cutter.ts `withdrawRows`), and a late page does too.
// This is the one writer of a page source's heard-through and sent-through; the iPhone's timeline
// writes its own sources' (routes/timeline.ts).

import { clock } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import { CONVERSATION_ENDS_AFTER } from "@life/server/src/core/quiet";
import type { Db } from "@voice/db";
import type { pagePieces } from "@voice/db/schema";

import { regroupAfterCommit, storeFragment } from "../cut/index";
import type { Interval } from "../shared/index";
import { singleFlight, unioned } from "../shared/index";
import type { AudioStore } from "../store/index";
import {
  allLabeled,
  doneRawFiles,
  everKeptOnlySomeVoices,
  firstPieceFrom,
  heldWindowPages,
  isRawGone,
  labeledUntil,
  isKeptAside,
  keepPlacedPages,
  keepRawPages,
  pagesInFile,
  letGoOfRawPages,
  letGoOfStuckPages,
  nearbyPagePieces,
  newestPageReceived,
  pageCutCursor,
  pagesForPiece,
  piecesFrom,
  quietOf,
  rawPageSources,
  record,
  reportError,
  savePageCutCursor,
  saveSourceProgress,
  sourceHeardThrough,
  withHeldPages,
} from "../store/index";
import type { PacketsOf, VadWorker } from "./page-audio";
import { fragmentAudio } from "./page-audio";
import { pageBytes, pageLabeler, records } from "./page-labels";
import type { Fragment, PlacedRun } from "./page-rules";
import {
  keptAudio,
  nextFragment,
  placePages,
  runEnd,
  unheld,
} from "./page-rules";

// Capture read at once while cutting (`Uploader.windowMillis`), and fragments stored in one pass.
const WINDOW_MS = 3_600_000;
const FRAGMENTS_PER_PASS = 20;
// The record being written and the drain's edge (`FactsBuilder.savedMarginMillis`): speech going
// on at the newest audio never ends a fragment.
const MARGIN_MS = 3000;
// Nothing new for this long and everything labeled: the device was quiet, so its newest audio is
// heard through (`FactsBuilder.quietAllowanceMillis`).
const QUIET_MS = 10 * 60_000;
// `TimelineScanner.kept(in:)`: a margin wide enough that nothing outside changes what is kept.
const KEPT_MARGIN_MS = 5000;
// How far a page held past the window's end may play (a page is a fraction of a second).
const PAGE_REACH_MS = 60_000;

// Passes that fail this long are a fault, not a bad moment.
const FAILING_MS = 3_600_000;

type PieceRow = typeof pagePieces.$inferSelect;
type Loaded = Map<
  string,
  {
    bytes: Map<number, Uint8Array>;
    packets: Map<number, Uint8Array[]>;
    rows: ReturnType<typeof pagesForPiece>;
    runs: PlacedRun[];
  }
>;
type Step =
  | { kind: "moved"; page: number; stored: boolean }
  | { kind: "wider" }
  | { kind: "stop"; waiting: number | null }
  | { kind: "held"; waiting: number | null };

// No fragment yet: nothing kept in whole pages moves the cursor past them; else a wider window,
// or, at the labeled end, it stops and the speech waits.
function withoutFragment(
  w: { complete: PlacedRun[]; free: { kept: Interval[] } },
  cursor: number,
  atEnd: boolean,
  waiting: number | null
): Step {
  const last = Math.max(-1, ...w.complete.map((r) => r.page));
  if (w.free.kept.length === 0 && w.complete.length > 0) {
    return last < cursor
      ? { kind: "stop", waiting: null }
      : { kind: "moved", page: last + 1, stored: false };
  }
  return atEnd ? { kind: "stop", waiting } : { kind: "wider" };
}

export function pageProcessor(
  db: Db,
  fragmentAudioStore: AudioStore,
  worker: { poke: () => void },
  {
    batchPages = 3000,
    now = () => clock().getTime(),
    // Silero's worker; services.ts passes the one it holds.
    vad,
  }: {
    batchPages?: number;
    now?: () => number;
    vad: VadWorker;
  }
) {
  const audio = withHeldPages(db, fragmentAudioStore);
  const labelBatch = pageLabeler(db, audio, { batchPages, now, vad });
  let afterRegroup: () => void = () => undefined;

  // A piece's runs placed again (its pages play from its start as their stamps say) and their
  // packets, read once a pass.
  async function readPieceRuns(piece: PieceRow, loaded: Loaded) {
    const key = `${piece.sourceId}/${piece.firstPage}`;
    const known = loaded.get(key);
    if (known) {
      return known;
    }
    const rows = pagesForPiece(db, piece);
    const bytes = await pageBytes(db, audio, rows);
    if (!bytes) {
      throw new Error(`pages of piece ${key} can't be read`);
    }
    const read = records(rows, bytes);
    const runs = placePages(read, {
      end: piece.startAt.getTime(),
      page: piece.firstPage - 1,
    }).flatMap((s) => s.runs);
    const out = {
      bytes,
      packets: new Map(read.map((r) => [r.index, r.frames])),
      rows,
      runs,
    };
    loaded.set(key, out);
    return out;
  }

  // A piece whose pages were processed and deleted: the cut passes over it when something older takes the cursor back.
  const isGone = ({ firstPage, lastPage, sourceId }: PieceRow) =>
    isRawGone(db, sourceId, firstPage, lastPage);

  const cursorOf = (sourceId: string) =>
    pageCutCursor(db, sourceId)?.at ?? null;
  // Compare-and-set: false when the cursor moved meanwhile (a withdrawal, a late page).
  const save = (sourceId: string, from: number, to: number) =>
    savePageCutCursor(db, sourceId, from, to).length > 0;
  // Pieces from `page` on, starting before `until`.

  // The page ranges a job or an open fragment holds among `pages`, near [from, until).
  function heldIn(
    sourceId: string,
    pages: [number, number],
    [from, until]: Interval
  ) {
    const wanted = [pages];
    // From the window's start on (an index on the end): the archive before it is never read.
    const held = heldWindowPages(
      db,
      sourceId,
      wanted,
      from,
      until + PAGE_REACH_MS
    );
    return held.flatMap((h) => h.pages ?? []);
  }

  // What `Uploader.sendSpeech` reads of `span` ms of capture from the cursor's page: the runs of
  // whole pages, the kept audio a little past them (so speech going on across their end shows)
  // without the pages the server holds, and the speech. Null when nothing from it is labeled.
  async function windowAt(
    sourceId: string,
    cursor: number,
    { end, loaded, span }: { end: number; loaded: Loaded; span: number }
  ) {
    const head = firstPieceFrom(db, sourceId, cursor, end);
    if (head && isGone(head)) {
      return { goneThrough: head.lastPage };
    }
    const from =
      head &&
      (await readPieceRuns(head, loaded)).runs.find((r) => r.page >= cursor)
        ?.start;
    if (from === undefined || from >= end) {
      return null;
    }
    const until = Math.min(from + span, end);
    const window = piecesFrom(db, sourceId, cursor, until).filter(
      (p) => !isGone(p)
    );
    const loadedRuns = await Promise.all(
      window.map((p) => readPieceRuns(p, loaded))
    );
    const all = loadedRuns.flatMap((l) => l.runs);
    // Whole pages only: one still playing at the window's end waits for a wider window.
    const open = new Set(
      all.filter((r) => runEnd(r) > until).map((r) => r.page)
    );
    const complete = all.filter((r) => !open.has(r.page));
    const whole = Math.max(from, ...complete.map(runEnd));
    const reach = Math.min(whole + 10_000, end);
    const last = Math.max(cursor, ...all.map((r) => r.page));
    const ranges = heldIn(sourceId, [cursor, last], [from, until]);
    const held = (page: number) =>
      page < cursor || ranges.some(([a, z]) => a <= page && page <= z);
    const free = unheld(
      from < reach ? keptIn(sourceId, [from, reach]) : [],
      all,
      held
    );
    const packets: PacketsOf = (page) =>
      loadedRuns.find((l) => l.packets.has(page))?.packets.get(page) ?? [];
    return {
      complete,
      free,
      packets,
      runs: free.runs.filter((r) => !open.has(r.page)),
      speech: unioned(
        window
          .flatMap((p) => p.speech)
          .filter(([s, e]) => s < whole && e > from)
      ),
      until,
    };
  }

  // A fragment's audio stored through the cutter's door: "empty" when no whole packet is kept.
  async function send(
    sourceId: string,
    fragment: Fragment,
    { packets, runs }: { packets: PacketsOf; runs: PlacedRun[] }
  ) {
    const rendered = fragmentAudio(fragment.segments, runs, packets);
    if (!rendered) {
      return "empty" as const;
    }
    const result = await storeFragment(
      db,
      fragmentAudioStore,
      {
        audioSha256: sha256Hex(rendered.audio),
        map: rendered.map,
        pages: fragment.pages,
        sourceId,
      },
      rendered.audio
    );
    if (typeof result === "string") {
      return result;
    }
    worker.poke();
    return "stored" as const;
  }

  // One step of `Uploader.sendSpeech` from `cursor`: a fragment stored (or nothing kept in whole
  // pages) moves the cursor to `page`; or the window widens; or it stops, with where the first
  // kept second not sent starts (null: none waits).
  async function step(
    sourceId: string,
    cursor: number,
    opts: {
      end: number;
      heard: number | null;
      loaded: Loaded;
      room: boolean;
      span: number;
    }
  ): Promise<Step> {
    const w = await windowAt(sourceId, cursor, opts);
    if (!w) {
      return { kind: "stop", waiting: null };
    }
    if (w.goneThrough !== undefined) {
      return { kind: "moved", page: w.goneThrough + 1, stored: false };
    }
    const fragment = nextFragment(w.free.kept, w.runs, w.speech, opts.heard);
    const waiting = w.free.kept[0]?.[0] ?? null;
    if (!fragment) {
      return withoutFragment(w, cursor, opts.end === w.until, waiting);
    }
    const outcome = opts.room
      ? await send(sourceId, fragment, w)
      : "unavailable";
    if (opts.room && outcome === "unavailable") {
      unstored.add(sourceId);
    }
    if (outcome === "unavailable" || outcome === "held") {
      return { kind: outcome === "held" ? "held" : "stop", waiting };
    }
    return {
      kind: "moved",
      page: fragment.last + 1,
      stored: outcome === "stored",
    };
  }

  // `Uploader.sendSpeech`: kept speech from the cursor on, an hour of capture read at a time,
  // around the pages the server holds, at most 20 fragments a pass. Returns where the first kept
  // second not sent starts (null: none waits).
  async function cut(sourceId: string, heard: number | null, end: number) {
    const loaded: Loaded = new Map();
    let span = WINDOW_MS;
    let refused: number | null = null;
    let stored = 0;
    for (
      let cursor = cursorOf(sourceId);
      cursor !== null;
      cursor = cursorOf(sourceId)
    ) {
      const room = stored < FRAGMENTS_PER_PASS;
      const next = await step(sourceId, cursor, {
        end,
        heard,
        loaded,
        room,
        span,
      });
      if (next.kind === "stop") {
        return next.waiting;
      }
      if (next.kind === "held") {
        // The pages held changed meanwhile: read them again once.
        if (refused === cursor) {
          record(db, "pages.held", { page: cursor, source: sourceId });
          return next.waiting;
        }
        refused = cursor;
      } else if (next.kind === "wider") {
        span += WINDOW_MS;
      } else {
        stored += next.stored ? 1 : 0;
        // A miss reads the cursor again: a withdrawal took it back meanwhile.
        save(sourceId, cursor, next.page);
        span = WINDOW_MS;
      }
    }
    return null;
  }

  // `TimelineScanner.kept(in:)`: the pieces near `range` as spans and labels, the quiet ranges cut.
  function keptIn(sourceId: string, [start, end]: Interval) {
    const wide: Interval = [start - KEPT_MARGIN_MS, end + KEPT_MARGIN_MS];
    const near = nearbyPagePieces(db, sourceId, wide).filter((p) => !isGone(p));
    const quiet = quietOf(db, sourceId, [start, end]);
    const intervals = near.map((p): Interval => [
      p.startAt.getTime(),
      p.endAt.getTime(),
    ]);
    return keptAudio(
      intervals.map(([s, e]): Interval => [
        Math.max(s, wide[0]),
        Math.min(e, wide[1]),
      ]),
      near.flatMap((p) => p.speech),
      intervals,
      quiet
    )
      .map(([s, e]): Interval => [Math.max(s, start), Math.min(e, end)])
      .filter(([s, e]) => s < e);
  }

  // `cut`: how far the labeled audio ends speech: less the margin, or all of it once every page is labeled and the
  // source has sent nothing for 10 minutes. `through`: heard-through, never back. No later page may ever carry it on (a
  // computer between calls, an Omi put away, a source an updated app no longer sends to), so after those 10 minutes the
  // silence counts as heard, as far as its last conversation needs to close (grouping.ts). The cut never takes that
  // silence for heard: what a pendant kept meanwhile may still come, in the middle of a word.
  function heardThrough(sourceId: string, end: number) {
    const before = sourceHeardThrough(db, sourceId)?.heard;
    const newest = newestPageReceived(db, sourceId)?.received;
    const quiet =
      allLabeled(db, sourceId) &&
      now() - (newest?.getTime() ?? now()) >= QUIET_MS;
    const heard = quiet ? end : end - MARGIN_MS;
    const silent = Math.min(now(), end + CONVERSATION_ENDS_AFTER);
    return {
      cut: heard,
      through: Math.max(before?.getTime() ?? 0, quiet ? silent : heard),
    };
  }

  // Raw pages the holding store is done with: each is placed by its saved piece, as the cut placed it, and only what is not
  // of a time everyone's voice was kept is deleted. A piece with pages gone was placed when they went. A file whose pages
  // can't be read as they came is tried again for 7 days, one whose kept pages can't be written until they are, and neither
  // holds back another.
  async function letGo(sourceId: string) {
    const files: string[] = [];
    for (const { isOld, key, pieces } of doneRawFiles(db, sourceId)) {
      if (isKeptAside(key)) {
        await keepAside(key);
        continue;
      }
      const placed = await placedIn(pieces).catch((error: unknown) => {
        reportError(db, "held raw pages read", error);
        return null;
      });
      if (placed ? await keepPlacedPages(db, audio, placed) : isOld) {
        files.push(key);
      }
    }
    await letGoOfRawPages(db, audio, sourceId, files);
  }
  async function keepAside(key: string) {
    const rows = pagesInFile(db, key);
    const bytes = await pageBytes(db, audio, rows);
    if (bytes) {
      await keepRawPages(
        db,
        audio,
        rows.map((row) => ({
          bytes: bytes.get(row.pageIndex) ?? new Uint8Array(),
          row,
        }))
      );
    }
  }
  async function placedIn(pieces: PieceRow[]) {
    const placed: Awaited<ReturnType<typeof placedPages>>[] = [];
    for (const piece of pieces.filter((p) => !isGone(p))) {
      placed.push(await placedPages(piece));
    }
    return placed.flat();
  }
  async function placedPages(piece: PieceRow) {
    const { bytes, rows, runs } = await readPieceRuns(piece, new Map());
    const byPage = Map.groupBy(runs, (r) => r.page);
    return rows.flatMap((row) => {
      const own = byPage.get(row.pageIndex);
      const page = bytes.get(row.pageIndex);
      return own && page
        ? [
            {
              at: {
                end: Math.max(...own.map(runEnd)),
                start: Math.min(...own.map((r) => r.start)),
              },
              bytes: page,
              row,
            },
          ]
        : [];
    });
  }

  async function cutLabeled(sourceId: string) {
    const end = labeledUntil(db, sourceId)?.getTime();
    if (end !== undefined) {
      const heard = heardThrough(sourceId, end);
      const sent = await cut(sourceId, heard.cut, end);
      saveSourceProgress(db, sourceId, heard.through, sent);
      // What it sent through may close a block (cutter.ts); the spans labeling wrote, and
      // heard-through, regroup its conversations (grouping.ts), as the iPhone's timeline does.
      worker.poke();
      regroupAfterCommit(db, [sourceId]);
      afterRegroup();
    }
  }

  async function labelAndCut(sourceId: string) {
    let more: boolean;
    try {
      more = await labelBatch(sourceId);
    } catch (error) {
      // Held pages have only so long: what is labeled is cut all the same.
      if (everKeptOnlySomeVoices()) {
        await cutLabeled(sourceId);
      }
      throw error;
    }
    await cutLabeled(sourceId);
    return more;
  }

  // Since when no pass of a source went through, and the sources whose speech couldn't be stored in this one.
  const failing = new Map<string, number>();
  const unstored = new Set<string>();
  async function letGoIfStuck(sourceId: string, isStuck: boolean) {
    const time = clock().getTime();
    const since = failing.get(sourceId) ?? time;
    if (!isStuck) {
      failing.delete(sourceId);
      return;
    }
    failing.set(sourceId, since);
    if (time - since >= FAILING_MS) {
      await letGoOfStuckPages(db, audio, sourceId);
    }
  }

  const pass = singleFlight<string>(async (sourceId) => {
    let more = false;
    let isStuck = true;
    unstored.delete(sourceId);
    try {
      more = await labelAndCut(sourceId);
      isStuck = unstored.has(sourceId);
    } finally {
      // Whatever stopped this round, what others finished goes.
      if (everKeptOnlySomeVoices()) {
        await letGo(sourceId);
        await letGoIfStuck(sourceId, isStuck);
      }
    }
    // Another round once this one ends (`singleFlight`), so a backlog goes on without a wait.
    if (more) {
      pass(sourceId).catch(() => undefined);
    }
  });

  // Every source with raw pages, one pass each.
  const run = () => Promise.all(rawPageSources(db).map((s) => pass(s.id)));
  return {
    idle: pass.idle,
    // What follows a regroup (services.ts: the voices read, waiting reasons).
    onRegrouped(then: () => void) {
      afterRegroup = then;
    },
    // A pass for `sourceId`, or every page source; a failure is logged.
    poke(sourceId?: string) {
      (sourceId === undefined ? run() : pass(sourceId)).catch(
        (error: unknown) => reportError(db, "page processing", error)
      );
    },
    run,
  };
}

export type PageProcessor = ReturnType<typeof pageProcessor>;
