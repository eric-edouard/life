// The archive's invariants (docs/sync.md), in `GET /status`, checked every hour (index.ts) and by
// `bun run --cwd apps/server check:archive`. Each count should be 0:
// - strayTurns: turns that start in no live conversation (one ordered pass: a turn is held while the
//   latest end among the live conversations started at or before it is after its start);
// - overlaps: pairs of live conversations of one recorder (`isOwnRecorder`), or of none, whose ranges overlap, so a turn would show in both;
// - deadPassages: search passages of a conversation that isn't live;
// - strandedNames: the owner's speaker names on a job no live conversation holds;
// - pagesTwice: Pendant page ranges a source's job holds that another job not failed holds too
//   (paid work happens once), and speech fragments the same (`twice`).

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";

import { readArchiveCounts, readLiveRanges, record } from "../store/index";
import { runArchiveWorker } from "./archive-copy";

const HOUR_MS = 3600 * 1000;

/**
 * Counts pairs `(i, j)` (`i < j`) of intervals with `start_i < end_j && start_j < end_i` in O(n log n) via an ordered
 * endpoint sweep (`-1` ends before `0` zero-width points before `+1` starts at equal timestamps, so touching intervals
 * `[a, b]` and `[b, c]` have 0 overlap while nested and simultaneous intervals count every overlapping pair once).
 */
export function overlappingPairs(
  intervals: readonly { end: number; start: number }[]
): number {
  const points: [number, -1 | 0 | 1][] = [];
  for (const { end, start } of intervals) {
    if (start < end) {
      points.push([start, 1], [end, -1]);
    } else if (start === end) {
      points.push([start, 0]);
    }
  }
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let active = 0;
  let pairs = 0;
  for (const [, delta] of points) {
    if (delta === -1) {
      active -= 1;
    } else if (delta === 0) {
      pairs += active;
    } else {
      pairs += active;
      active += 1;
    }
  }
  return pairs;
}

/** Reads most of the archive: the server runs it in its worker (`healthWatch`), never on its own thread. */
export function archiveHealth(db: Db) {
  const counts = readArchiveCounts(db);
  const liveRanges = readLiveRanges(db);
  // A recorder of its own overlaps the others in the same room, and holds its own turns alone (`holdsTurn`).
  const overlaps = [...Map.groupBy(liveRanges, (r) => r.recorder).values()]
    .map(overlappingPairs)
    .reduce((sum, n) => sum + n, 0);
  return { ...counts, overlaps };
}

export type ArchiveHealth = ReturnType<typeof archiveHealth>;

// Checks once an hour and records the archive's health counts for `GET /status`.
export function healthWatch(db: Db, workerUrl: string) {
  let checkedAt = 0;
  let running: Promise<ArchiveHealth> | null = null;
  // The counts now, read by the worker; who asks while it reads shares its answer.
  const check = () => {
    running ??= runArchiveWorker<ArchiveHealth>(db, workerUrl).finally(() => {
      running = null;
    });
    return running;
  };
  return {
    check,
    async hourly(at = clock().getTime()) {
      if (at - checkedAt < HOUR_MS) {
        return null;
      }
      checkedAt = at;
      const health = await check();
      record(db, "archive.checked", health);
      return health;
    },
  };
}
export type HealthWatch = ReturnType<typeof healthWatch>;
