import { chmodSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { writeHeapSnapshot } from "node:v8";
import { isMainThread } from "node:worker_threads";

import { SECOND } from "./clock";

const HEAP_STEP_MB = 100;
const RSS_FLOOR_MB = 200;
const MB = 1024 * 1024;
const TRIM_EVERY_TICKS = 60;
const NOT_A_NAME = /[^a-z0-9-]/gu;
const TEST_FILE = /[._](?:test|spec)\.[cm]?[jt]sx?$/u;

const isTestProcess = (): boolean =>
  process.env.NODE_ENV === "test" || TEST_FILE.test(Bun.main);

/** One heap movement reading passed to `tendHeap`'s optional logger. */
export type HeapMark = {
  command: string | undefined;
  heapMb: number;
  rssMb: number;
};

/** The mark after a heap reading, and whether it moved `HEAP_STEP_MB` or more from the last one, up or down. */
export const heapMarkOf = (markMb: number, nowMb: number) =>
  Math.abs(nowMb - markMb) >= HEAP_STEP_MB
    ? ([nowMb, true] as const)
    : ([markMb, false] as const);

/**
 * Whether a process is worth a trim: either its JS heap reached `HEAP_STEP_MB` and grew by at least
 * `min(left, HEAP_STEP_MB)` past what the last trim left alive (so large heaps cap garbage headroom at 100 MB instead
 * of doubling), or its RSS grew at least `HEAP_STEP_MB` past what the last trim left while exceeding the live JS heap
 * by at least `min(heap, HEAP_STEP_MB)` (reclaiming incremental-GC pinned pages without looping on native RSS).
 */
export const isTrimDue = (
  heapMb: number,
  leftByLastTrimMb: number,
  rssMb = 0,
  leftRssByLastTrimMb = 0
): boolean =>
  heapMb >=
    Math.max(
      HEAP_STEP_MB,
      Math.min(2 * leftByLastTrimMb, leftByLastTrimMb + HEAP_STEP_MB)
    ) ||
  rssMb >=
    Math.max(
      RSS_FLOOR_MB,
      Math.min(2 * heapMb, heapMb + HEAP_STEP_MB),
      leftRssByLastTrimMb + HEAP_STEP_MB
    );

/**
 * A developer's `kill -USR2 <pid>` writes this process's heap snapshot, to see what holds its memory. The file holds
 * what the process holds, his words and keys included, so it goes to his own temporary folder, readable by him alone:
 * outside the state folder, which exports and backups copy. Whoever asked for it deletes it. The process stops while
 * it is written (about 2 s per 100 MB of heap), so anything waiting on a lock it holds may answer busy.
 */
function writeHeapSnapshotFile(command: string | undefined): void {
  try {
    const name = (command ?? "life").replace(NOT_A_NAME, "");
    const file = join(
      tmpdir(),
      `life-heap-${name}-${process.pid}.heapsnapshot`
    );
    writeHeapSnapshot(file);
    chmodSync(file, 0o600);
  } catch {
    // A failed diagnostic must never take the process down.
  }
}

/**
 * Tends this process's JavaScript heap, read each second, without pulling in `core/log` or `core/paths`. When `onLog`
 * is given, reports each time the heap has moved 100 MB from its last mark (numbers and the command's name only). Each
 * minute a heap or bloated RSS worth it (`isTrimDue`) is trimmed: `Bun.gc(true)` collects and `Bun.shrink()` hands the
 * freed pages back to the system (`Bun.shrink()` alone leaves incremental-GC pages pinned in RSS). A busy process
 * otherwise keeps a whole-history pass's garbage for many minutes.
 */
export function tendHeap(
  command: string | undefined,
  onLog?: (fields: HeapMark) => void
): void {
  if (isTestProcess()) {
    return;
  }
  if (isMainThread && "SIGUSR2" in constants.signals) {
    try {
      process.on("SIGUSR2", () => writeHeapSnapshotFile(command));
    } catch {
      // SIGUSR2 is not available on every platform (e.g. Windows).
    }
  }
  let mark = 0;
  let ticks = 0;
  let left = 0;
  let leftRss = 0;
  let hasJustTrimmed = false;
  setInterval(() => {
    const { heapUsed, rss } = process.memoryUsage();
    const heapMb = Math.round(heapUsed / MB);
    // In a Bun worker thread, `rss` is process-wide: trim workers on their own `heapMb` alone so unrelated main-thread
    // RSS growth never triggers worker GC storms.
    const rssMb = isMainThread ? Math.round(rss / MB) : 0;
    // A lower reading proves less is alive: a trim that landed mid-pass must not raise the bar for good.
    left = hasJustTrimmed ? heapMb : Math.min(left, heapMb);
    leftRss = hasJustTrimmed ? rssMb : Math.min(leftRss, rssMb);
    hasJustTrimmed = false;
    const [next, hasMoved] = heapMarkOf(mark, heapMb);
    mark = next;
    if (hasMoved && onLog) {
      onLog({ command, heapMb, rssMb });
    }
    ticks += 1;
    if (
      ticks % TRIM_EVERY_TICKS === 0 &&
      isTrimDue(heapMb, left, rssMb, leftRss)
    ) {
      hasJustTrimmed = true;
      Bun.gc(true);
      Bun.shrink();
    }
  }, SECOND).unref();
}
