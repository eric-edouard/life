import { closeSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { readFileStamp, readJson, writeJson } from "../../core/files";
import { digest } from "../../core/hash";
import { MatterEvent, type MatterNow } from "../../records/matter-event";
import { type Deletions, isCut } from "../deletions";
import { deletionsNow, MATTER_LOG, OUT } from "../memory-files";
import {
  emptyMatterFold,
  foldMatterEvents,
  isEventDeleted,
  type MatterFold,
  projectMatterLog,
} from "./matter-events";

// The open-matter index (#2443, A2): the log's open and closing matters as folded so far, kept in `derived/memory/`
// with where the fold stopped, so a read folds only the lines appended since: O(open matters), not 10 years of closed
// ones. Rebuildable: missing, unreadable, of another version, of another log file (replaced, shrunk) or another set of
// deletions, it is folded again from the whole log.

export const MATTER_INDEX = join(OUT, "matter-index.json");

/** Bump on any change to the index's shape or to the fold it caches (`foldMatterEvents`, `isEventDeleted`). */
// When the log's read is given a record's real instant (today `projectMatterLog`'s none), it folds here too and bumps
// this. 2: `MatterNow` holds its reading, its sources and his hold's instant (#2443, E2b-1). 3: a closure's instruction
// is no record a deletion takes (`citedOf`).
const INDEX_VERSION = 3;
const NO_INSTANTS = () => undefined;

interface MatterIndex {
  /** The ids of closed matters: an event on one is folded only from the whole log (it may reopen it). */
  closedIds: string[];
  /** The deletions the fold left out (`deletionsStampOf`). */
  deletions: string;
  /** Just past the last complete line folded. */
  end: number;
  holds: [string, MatterEvent][];
  /** The log file it folded: the same inode and birth time, so a replaced log (`writeWhole`) folds again whole. */
  log: { birthtimeMs: number; ino: number };
  /** The open and closing matters. */
  matters: MatterNow[];
  version: number;
}

/** What `isEventDeleted` reads of `d`: the refs deleted whole and the refs cut. Pure. */
const deletionsStampOf = (d: Deletions) =>
  digest(
    "sha256",
    JSON.stringify([
      [...d.refs].sort(),
      [...d.cuts.keys()].filter((r) => isCut(r, d)).sort(),
    ]),
    16
  );

/** The complete lines of `file` from byte `from` to `size`: parsed, and the byte just past the last newline. */
function readNewEvents(file: string, from: number, size: number) {
  const fd = openSync(file, "r");
  try {
    const bytes = Buffer.alloc(size - from);
    let n = 0;
    while (n < bytes.length) {
      const got = readSync(fd, bytes, n, bytes.length - n, from + n);
      if (got === 0) {
        break;
      }
      n += got;
    }
    const last = bytes.subarray(0, n).lastIndexOf(10);
    const lines = bytes
      .subarray(0, last + 1)
      .toString("utf8")
      .split("\n");
    return {
      end: from + last + 1,
      events: lines
        .filter(Boolean)
        .map((l) => MatterEvent.parse(JSON.parse(l))),
    };
  } finally {
    closeSync(fd);
  }
}

/** The index as last written, when it is of this version and this log file and deletions; else undefined. */
function readIndexOf(
  path: string,
  log: { birthtimeMs: number; ino: number; size: number },
  deletions: string
) {
  // Any shape: a corrupt index reads as none.
  const ix = readJson<Partial<MatterIndex>>(path);
  const isOf =
    ix?.version === INDEX_VERSION &&
    Array.isArray(ix.matters) &&
    Array.isArray(ix.holds) &&
    Array.isArray(ix.closedIds) &&
    ix.deletions === deletions &&
    ix.log?.ino === log.ino &&
    ix.log.birthtimeMs === log.birthtimeMs &&
    typeof ix.end === "number" &&
    ix.end <= log.size;
  return isOf ? (ix as MatterIndex) : undefined;
}

/** `fold` written as the index: its closed matters (with `closedIds`, the ones folded before) as ids only, holds left out. */
function indexOf(
  fold: MatterFold,
  closedIds: readonly string[],
  end: number,
  log: { birthtimeMs: number; ino: number },
  deletions: string
): MatterIndex {
  const all = [...fold.byId.values()];
  const closed = new Set([
    ...closedIds,
    ...all.filter((m) => m.lifecycle === "closed").map((m) => m.id),
  ]);
  return {
    closedIds: [...closed],
    deletions,
    end,
    holds: [...fold.holds].filter(([k]) => !closed.has(k.split(" ")[0] ?? "")),
    log: { birthtimeMs: log.birthtimeMs, ino: log.ino },
    matters: all.filter((m) => m.lifecycle !== "closed"),
    version: INDEX_VERSION,
  };
}

/** `events` less what `d` deletes, folded onto `fold` (`projectMatterLog`'s fold). */
const foldKept = (fold: MatterFold, events: MatterEvent[], d: Deletions) =>
  foldMatterEvents(
    fold,
    events.filter((e) => !isEventDeleted(e, d)),
    NO_INSTANTS
  );

/** The whole log folded, up to its last complete line. */
function rebuiltOf(file: string, d: Deletions, size: number) {
  const { end, events } = readNewEvents(file, 0, size);
  return { end, fold: foldKept(emptyMatterFold(), events, d) };
}

/**
 * `ix` with the log's lines past it folded on, or undefined when one touches a closed matter (it may reopen it, or be
 * his correction of its ending): only the whole log knows that matter.
 */
function grownOf(ix: MatterIndex, file: string, size: number, d: Deletions) {
  const { end, events } = readNewEvents(file, ix.end, size);
  const closed = new Set(ix.closedIds);
  if (events.some((e) => closed.has(e.matterId))) {
    return;
  }
  const fold = foldKept(
    {
      byId: new Map(ix.matters.map((m) => [m.id, m])),
      holds: new Map(ix.holds),
      refused: [],
    },
    events,
    d
  );
  return { closedIds: ix.closedIds, end, fold };
}

/**
 * The log's open and closing matters, through the index at `index`: folded only from the lines appended since it was
 * written (`grownOf`), then written back; folded from the whole log when it can't be trusted (`readIndexOf`) or a new
 * line touches a closed matter. Without a log, none.
 */
// ponytail: a new line on a closed matter (a reopen, his correction of an ending) folds the whole log again; keep closed
// matters' last state per id if those grow common.
export function readOpenMattersIndexed(
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = MATTER_INDEX
): MatterNow[] {
  const log = readFileStamp(file);
  if (!log) {
    return [];
  }
  const deletions = deletionsStampOf(d);
  const ix = readIndexOf(index, log, deletions);
  if (ix?.end === log.size) {
    return ix.matters;
  }
  const next = (ix && grownOf(ix, file, log.size, d)) ?? {
    closedIds: [],
    ...rebuiltOf(file, d, log.size),
  };
  const written = indexOf(next.fold, next.closedIds, next.end, log, deletions);
  writeJson(index, written);
  return written.matters;
}

/** The open and closing matters whose watch's `until` passed at `now`: what the watch loop looks at. */
export const readDueWatchesIndexed = (
  now: Date,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = MATTER_INDEX
) =>
  readOpenMattersIndexed(d, file, index).filter(
    (m) =>
      m.watch?.until !== undefined && Date.parse(m.watch.until) <= now.getTime()
  );

/** Matter `id` as the log reads it: from the index while open, else from the whole log (closed, merged, never). */
export const readMatterByIdIndexed = (
  id: string,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = MATTER_INDEX
) =>
  readOpenMattersIndexed(d, file, index).find((m) => m.id === id) ??
  projectMatterLog(d, undefined, file).matters.find((m) => m.id === id);
