// Labels a raw-page source's speech (page-processing.ts runs it): the next stored pages, in index
// order, are placed in time, cut into pieces and labeled by Silero in the VAD worker; each piece is
// a `page_pieces` row and its pages are `labeled`. No packet a quiet range
// touches is ever decoded. A piece
// still growing when a batch ends stays open in the worker and goes on with the next batch, as one
// piece would on the phone. A page stored after labeling passed it (a late page) is labeled on its
// own, and the cut goes back to it.

import type { Db } from "@voice/db";
import type { pagePieces, rawPages } from "@voice/db/schema";

import type { Interval, SpanFacts } from "../shared/index";
import { subtracting, unioned } from "../shared/index";
import type { AudioStore } from "../store/index";
import {
  everKeptOnlySomeVoices,
  highestLabeledPage,
  keepPlacedPages,
  lastPagePiece,
  quietOf,
  spansOf as readSpanGroups,
  readUnlabeledPages,
  record,
  saveLabeledPages,
} from "../store/index";
import type { DecodedPage } from "./limitless-page";
import { limitlessPage } from "./limitless-page";
import type { PacketsOf, VadWorker } from "./page-audio";
import { packetsIn } from "./page-audio";
import { PageLabelState } from "./page-label-state";
import type { CaptureSpan, Piece, PlacedRun } from "./page-rules";
import {
  energyAudible,
  isTimed,
  OMI_STEP_MS,
  omiRecord,
  PACKET_MS,
  pieces,
  placeBatch,
  runEnd,
  sileroSpeech,
} from "./page-rules";

// A missing page is waited for this long (the phone sends its pages in order), then labeling
// goes on past it: a record the ring overwrote never comes.
const HOLE_WAIT_MS = 2 * 60_000;
// Decoding starts this early so the codec has converged (`SourceAudio.prerollPackets`).
const PREROLL_MS = 10 * PACKET_MS;

// How far a Limitless page's time may run ahead of the server's clock when it came.
const CLOCK_AHEAD_MS = 86_400_000;

type Row = typeof rawPages.$inferSelect;

// The bytes of stored pages, read from their batch objects. Null when one is missing.
export async function pageBytes(audio: AudioStore, rows: Row[]) {
  const out = new Map<number, Uint8Array>();
  for (const [key, group] of Map.groupBy(rows, (r) => r.objectKey)) {
    const bytes = await audio.get(key);
    if (!bytes) {
      return null;
    }
    for (const r of group) {
      out.set(r.pageIndex, bytes.subarray(r.offset, r.offset + r.length));
    }
  }
  return out;
}

// One page by its codec. A Limitless page plays from where the phone placed it (it set the Pendant's clock, so it knows
// how far that clock drifted), else from its own stamp.
function readPage(
  r: Pick<Row, "codec" | "receivedAt" | "startAt">,
  page: Uint8Array
): DecodedPage {
  const placedMs = r.startAt?.getTime() ?? null;
  if (r.codec === "limitless") {
    const read = limitlessPage(page);
    const stampMs = placedMs ?? read.stampMs;
    // No page plays after it came: a clock that says so would carry heard-through, which never moves back.
    const isPast =
      stampMs !== null && stampMs <= r.receivedAt.getTime() + CLOCK_AHEAD_MS;
    return { ...read, stampMs: isPast ? stampMs : null };
  }
  const read = omiRecord(page);
  return read?.frames
    ? { frames: read.frames, gap: null, stampMs: read.stampMs }
    : { frames: [], gap: "unreadable", stampMs: null };
}

/** The stamp a page will be placed by, or null when it has none to trust: it never plays much before it, but may play later. */
export const stampOf = (...page: Parameters<typeof readPage>) => {
  const { stampMs } = readPage(...page);
  return isTimed(stampMs) ? stampMs : null;
};

// Stored pages as records, ready to place: an unreadable page has no audio (a break). `skipped`: why a page's audio
// never plays.
export const records = (rows: Row[], bytes: Map<number, Uint8Array>) =>
  rows.map((r) => {
    const read = readPage(r, bytes.get(r.pageIndex) ?? new Uint8Array());
    const packets = read.frames.length;
    const untimed = packets > 0 && !isTimed(read.stampMs);
    return {
      ...read,
      index: r.pageIndex,
      packets,
      skipped: read.gap ?? (untimed ? ("untimed" as const) : null),
      stepMs: r.codec === "omi" ? OMI_STEP_MS : 0,
    };
  });

type PieceRow = typeof pagePieces.$inferSelect;
// Where a piece fell: its pages, its place in capture time and its breaks.
const placeKey = (
  p: Pick<Piece, "breaks" | "end" | "first" | "last" | "start">
) => JSON.stringify([p.first, p.last, p.start, p.end, p.breaks]);
const pieceOf = (r: typeof pagePieces.$inferInsert) => ({
  breaks: r.breaks ?? [],
  end: r.endAt.getTime(),
  first: r.firstPage,
  last: r.lastPage,
  start: r.startAt.getTime(),
});
// One span's facts from its pieces, in page order (never none: they were grouped by span). Speech
// and audible clipped to the span, what no piece covers for a second or more unanalyzed, its
// first piece's breaks at its start, no pauses (an Omi confirms none).
function spanFacts(group: PieceRow[]): SpanFacts {
  const covered = unioned(
    group.map((p): Interval => [p.startAt.getTime(), p.endAt.getTime()])
  );
  const span: Interval = [covered[0]?.[0] ?? 0, covered.at(-1)?.[1] ?? 0];
  const [head] = group;
  const at = (ms: number) => new Date(ms).toISOString();
  const iso = (ranges: Interval[]) =>
    ranges.map(([s, e]): [string, string] => [at(s), at(e)]);
  const within = (ranges: Interval[]) =>
    iso(subtracting([span], subtracting([span], unioned(ranges))));
  return {
    audible: within(group.flatMap((p) => p.audible)),
    breaks: (head?.breaks ?? [])
      .toSorted()
      .map((kind) => ({ at: at(span[0]), kind })),
    endAt: at(span[1]),
    firstPage: head?.spanFirst ?? 0,
    pauses: [],
    speech: within(group.flatMap((p) => p.speech)),
    startAt: at(span[0]),
    unanalyzed: iso(
      subtracting([span], covered).filter(([s, e]) => e - s >= 1000)
    ),
  };
}

// The packets of records read in index order, by page.
function framesOf(read: ReturnType<typeof records>): PacketsOf {
  const base = read[0]?.index ?? 0;
  return (page) => read[page - base]?.frames ?? [];
}

// What one batch reads: contiguous pages, whether they came late (below a labeled page), whether
// the pages after them follow on (`more`), and whether a hole stopped it.
interface Batch {
  hole: boolean;
  late: boolean;
  more: boolean;
  take: [Row, ...Row[]];
}

export function pageLabeler(
  db: Db,
  audio: AudioStore,
  {
    batchPages,
    now,
    vad,
  }: {
    batchPages: number;
    now: () => number;
    vad: VadWorker;
  }
) {
  const state = new PageLabelState();
  const openPiece = (sourceId: string) => state.openPiece(sourceId, vad.life());

  const rowsFrom = (
    sourceId: string,
    after: number,
    below = Number.MAX_SAFE_INTEGER
  ) => readUnlabeledPages(db, sourceId, after, below, batchPages);

  // The highest labeled page, if any.
  const highestLabeled = (sourceId: string) => highestLabeledPage(db, sourceId);

  // Late pages (unlabeled, below a labeled one), else the pages after the open piece or the last
  // labeled one (`after`).
  function candidates(sourceId: string) {
    const highest = highestLabeled(sourceId);
    const late = highest === null ? [] : rowsFrom(sourceId, -1, highest);
    const after = openPiece(sourceId)?.last ?? highest ?? -1;
    return late.length > 0
      ? { after, late: true, rows: late }
      : { after, late: false, rows: rowsFrom(sourceId, after) };
  }

  // The next batch: late pages first (unlabeled, below a labeled one), else the pages after the
  // open piece or the last labeled one, up to a hole, which is waited for first. Null when none
  // may go.
  function nextBatch(sourceId: string): Batch | null {
    const { after, late, rows } = candidates(sourceId);
    const [first] = rows;
    const hole = !late && after >= 0 && first?.pageIndex !== after + 1;
    const young = now() - (first?.receivedAt.getTime() ?? 0) < HOLE_WAIT_MS;
    if (!first || (hole && young)) {
      return null;
    }
    const take: Batch["take"] = [
      first,
      ...rows.filter((r, i) => i > 0 && r.pageIndex === first.pageIndex + i),
    ];
    return {
      hole: take.length < rows.length,
      late,
      more: rows.length === batchPages && take.length === rows.length,
      take,
    };
  }

  // Labels `piece` in the worker; its row when it closes, null while it stays open.
  async function labelPiece(
    sourceId: string,
    piece: Piece,
    {
      carried,
      final,
      packets,
      runs,
    }: {
      carried: Piece | undefined;
      final: boolean;
      packets: PacketsOf;
      runs: PlacedRun[];
    }
  ) {
    const from = carried
      ? carried.end
      : piece.start - PREROLL_MS - PACKET_MS + 1;
    const reach: Interval = [from, piece.end + PACKET_MS];
    // Read when the worker takes it: the quiet ranges then.
    const packetsNow = () => [
      ...packetsIn(runs, packets, reach, quietOf(db, sourceId, reach)),
    ];
    const labels = await vad.label(
      {
        continues: carried !== undefined,
        end: piece.end,
        final,
        start: piece.start,
        stream: `${sourceId}#${piece.first}`,
      },
      packetsNow
    );
    if (!labels) {
      state.holdOpen(sourceId, { life: vad.life(), piece });
      return null;
    }
    const millis = piece.end - piece.start;
    return {
      audible: energyAudible(labels.power, piece.start, millis),
      breaks: piece.breaks,
      endAt: new Date(piece.end),
      firstPage: piece.first,
      lastPage: piece.last,
      sourceId,
      spanFirst: piece.span,
      speech: sileroSpeech(labels.probabilities, piece.start, millis),
      startAt: new Date(piece.start),
    };
  }

  // The pieces written and their pages marked labeled, with the pages among them that held no
  // audio; the cut goes back to the first of them when they came late.
  function save(
    sourceId: string,
    rows: (typeof pagePieces.$inferInsert)[],
    [first, last]: [number, number],
    late: boolean
  ) {
    const moved = saveLabeledPages(
      db,
      sourceId,
      rows,
      first,
      last,
      late,
      spansOf
    );
    for (const fields of moved) {
      record(db, "job.span_moved", fields);
    }
    if (late) {
      record(db, "pages.late", { first, last, source: sourceId });
    }
  }

  // Pages passed without their audio, so words that never come have a reason on record.
  function recordSkipped(
    sourceId: string,
    skipped: { page: number; why: "encrypted" | "unreadable" | "untimed" }[]
  ) {
    for (const [why, pages] of Map.groupBy(skipped, (s) => s.why)) {
      record(db, "pages.skipped", {
        count: pages.length,
        first: pages[0]?.page ?? 0,
        source: sourceId,
        why,
      });
    }
  }

  // Where a batch goes on from: the open piece, else the last piece written. A late batch stands
  // alone, placed by its own stamps.
  function seedOf(sourceId: string, late: boolean) {
    const going = openPiece(sourceId);
    if (late || going) {
      return going && !late
        ? { end: going.end, page: going.last, span: going.span }
        : undefined;
    }
    const last = lastPagePiece(db, sourceId);
    return (
      last && {
        end: last.endAt.getTime(),
        // The pages read since, and the breaks they left. After a restart nobody knows them: whatever came between
        // counts as missing, never as quiet.
        ...(state.trail(sourceId) ?? { page: last.lastPage }),
        span: last.spanFirst,
      }
    );
  }

  // The open piece closed as it stands: nothing more comes for it.
  async function close(sourceId: string) {
    const piece = openPiece(sourceId);
    if (!piece) {
      return;
    }
    state.releaseOpen(sourceId);
    const row = await labelPiece(sourceId, piece, {
      carried: piece,
      final: true,
      packets: () => [],
      runs: [],
    });
    save(sourceId, row ? [row] : [], [piece.first, piece.last], false);
  }

  // Each page of a batch with where it was placed: those of a time everyone's voice was kept leave the holding store.
  function keepPlaced(
    rows: Row[],
    bytes: Map<number, Uint8Array>,
    spans: CaptureSpan[]
  ) {
    const runs = Map.groupBy(
      spans.flatMap((s) => s.runs),
      (r) => r.page
    );
    return keepPlacedPages(
      db,
      audio,
      rows.map((row) => {
        const own = runs.get(row.pageIndex);
        return {
          at: own
            ? {
                end: Math.max(...own.map(runEnd)),
                start: Math.min(...own.map((r) => r.start)),
              }
            : null,
          bytes: bytes.get(row.pageIndex) ?? new Uint8Array(),
          row,
        };
      })
    );
  }

  // A batch's pages read and placed. Null when their bytes can't be read. Nor when they can't be kept.
  async function place(sourceId: string, batch: Batch) {
    const bytes = await pageBytes(audio, batch.take);
    if (!bytes) {
      const page = batch.take[0].pageIndex;
      record(db, "pages.unreadable", { page, source: sourceId });
      return null;
    }
    const read = records(batch.take, bytes);
    const seed = seedOf(sourceId, batch.late);
    const { breaks, spans } = placeBatch(read, seed);
    if (
      everKeptOnlySomeVoices() &&
      !(await keepPlaced(batch.take, bytes, spans))
    ) {
      return null;
    }
    return {
      breaks,
      first: batch.take[0].pageIndex,
      last: batch.take.at(-1)?.pageIndex ?? batch.take[0].pageIndex,
      packets: framesOf(read),
      seed,
      skipped: read.flatMap((r) =>
        r.skipped ? [{ page: r.index, why: r.skipped }] : []
      ),
      spans,
    };
  }

  // Labels `list` in order: its first piece goes on from `going`, its last stays open if `stays`.
  // Stops at a piece the worker fails on: the rows done before it, that piece and why.
  async function labelAll(
    sourceId: string,
    list: Piece[],
    {
      done,
      going,
      packets,
      runs,
      stays,
    }: {
      done: Map<string, typeof pagePieces.$inferInsert> | undefined;
      going: Piece | undefined;
      packets: PacketsOf;
      runs: PlacedRun[];
      stays: boolean;
    }
  ) {
    const rows: (typeof pagePieces.$inferInsert)[] = [];
    for (const [i, piece] of list.entries()) {
      const kept = done?.get(placeKey(piece));
      if (kept) {
        rows.push(kept);
        continue;
      }
      try {
        const row = await labelPiece(sourceId, piece, {
          carried: i === 0 ? going : undefined,
          final: !(stays && i === list.length - 1),
          packets,
          runs,
        });
        rows.push(...(row ? [row] : []));
      } catch (error) {
        return { failed: { error, piece }, rows };
      }
    }
    return { failed: null, rows };
  }

  // The open piece a batch goes on from, or none: one whose span the batch breaks closes first.
  async function goingOn(
    sourceId: string,
    late: boolean,
    spans: CaptureSpan[]
  ) {
    // A late batch stands alone: the open piece stays open, in its own stream.
    if (late) {
      return;
    }
    const carried = openPiece(sourceId);
    const going = spans[0]?.breaks.length === 0 ? carried : undefined;
    if (carried && !going) {
      await close(sourceId);
    }
    state.releaseOpen(sourceId);
    return going;
  }

  // Labels a placed batch: the open piece goes on when its span does (else it closes first), and
  // the last piece stays open while more of its span waits. The pieces done before one the worker
  // fails on are saved, so none goes to Silero twice, and the next round starts at the failed one.
  async function labelPlaced(
    sourceId: string,
    batch: Batch,
    placed: NonNullable<Awaited<ReturnType<typeof place>>>
  ) {
    const going = await goingOn(sourceId, batch.late, placed.spans);
    // The first span goes on from the open piece, or from the last one written.
    const after = going ? undefined : placed.seed;
    const list = placed.spans.flatMap((s, i) =>
      i === 0 && s.breaks.length === 0 ? pieces(s, going, after) : pieces(s)
    );
    const stays = !batch.late && batch.more;
    const { failed, rows } = await labelAll(sourceId, list, {
      done: batch.late ? state.completedLate(sourceId) : undefined,
      going,
      packets: placed.packets,
      runs: placed.spans.flatMap((s) => s.runs),
      stays,
    });
    if (batch.late && failed) {
      state.retryLate(
        sourceId,
        new Map(rows.map((r) => [placeKey(pieceOf(r)), r]))
      );
    } else {
      state.commitLate(sourceId);
      const kept = batch.late ? undefined : openPiece(sourceId)?.first;
      const end = failed?.piece.first ?? kept ?? placed.last + 1;
      save(sourceId, rows, [going?.first ?? placed.first, end - 1], batch.late);
      recordSkipped(
        sourceId,
        placed.skipped.filter((s) => s.page < end)
      );
    }
    if (!batch.late) {
      const isDone = !failed && !openPiece(sourceId);
      state.setTrail(
        sourceId,
        isDone ? { breaks: placed.breaks, page: placed.last } : undefined
      );
    }
    if (failed) {
      throw failed.error;
    }
  }

  // Labels the next batch of a source; true when more wait.
  return async function labelBatch(sourceId: string) {
    const batch = nextBatch(sourceId);
    if (!batch) {
      await close(sourceId);
      return false;
    }
    const placed = await place(sourceId, batch);
    if (!placed) {
      return false;
    }
    await labelPlaced(sourceId, batch, placed);
    return batch.more || batch.late || batch.hole;
  };
}

const spansOf = (tx: Db, sourceId: string, first: number, last: number) =>
  readSpanGroups(tx, sourceId, first, last).map(spanFacts);
