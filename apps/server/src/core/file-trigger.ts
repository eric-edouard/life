import type { FSWatcher } from "node:fs";
import { readdirSync, watch } from "node:fs";
import { basename, dirname, join } from "node:path";

import { realTime } from "./clock";
import { isSameStamp, readFileStamp } from "./file-stamp";
import { log } from "./log";
import { errorOf } from "./log-line";

// The one way a job runs when a file changes (a trigger), never a fast poll: a watch on the files' folder (a file
// replaced by an atomic rename keeps its name there, where a watch on the file itself goes deaf on macOS), its bursts
// run once after `debounceMs`, and a slower fallback run every `fallbackMs` that covers a watch that died or a Mac that
// slept; it also runs once at start. Runs never overlap: a change heard during one runs it once more, `debounceMs`
// after it ends (a stream of writes runs it at most once per run and `debounceMs`); none runs after its stop.
// Misses are counted apart from runs: the file as the watch last heard it (`heard`, read at each event) against the
// file now, at each fallback. A difference still there at a later fallback (and at least `GRACE_MS` old) is a change
// no watch event reported: one `trigger.missed` (the job's name, the files that changed), and the watch is armed again.
// A watch hears a writer that opens and closes the file (appendFileSync, a rename), never one writing through a
// descriptor it keeps open (SQLite's WAL in a long-lived process: measured, no event until it closes, FSEvents' either):
// such a store is read by stat instead (`statEveryMs`, stats only), a change heard as a watch event would be.

type Ran = { againInMs?: number } | undefined | void;

interface FileTrigger {
  debounceMs: number;
  /** The folder watched. */
  dir: string;
  fallbackMs: number;
  /** The job's name in `trigger.missed`. */
  job: string;
  /** Whether a file in `dir` is one whose change runs the job (read again each time: a new one counts). */
  named: (file: string) => boolean;
  /**
   * The job; `byFallback` when the fallback ran it, so a job can count what it finds there as missed. `againInMs` runs
   * it once more that long from now (work it had to leave for later).
   */
  run: (byFallback: boolean) => Promise<Ran> | Ran;
  /** Files a writer holds open: no watch, their stat read this often instead. */
  statEveryMs?: number;
}

/** `files` as triggers take them: one per folder, naming each of its files. */
export const foldersOf = (files: readonly string[]) =>
  [...new Set(files.map((f) => dirname(f)))].map((dir) => {
    const names = new Set(
      files.filter((f) => dirname(f) === dir).map((f) => basename(f))
    );
    return { dir, named: (n: string) => names.has(n) };
  });

/** One file, as a trigger takes it: its folder, and its name alone. */
export const fileAt = (path: string) => ({
  dir: dirname(path),
  named: (n: string) => n === basename(path),
});

type Stamps = [string, ReturnType<typeof readFileStamp>][];

/** The matching files as a stat sees them, by name (none when the folder is absent or unreadable). Stats only. */
function readStamps(t: Pick<FileTrigger, "dir" | "named">): Stamps {
  try {
    return readdirSync(t.dir)
      .filter(t.named)
      .sort()
      .map((n) => [n, readFileStamp(join(t.dir, n))]);
  } catch {
    return [];
  }
}
/** The names whose file differs between `a` and `b` (changed, made or gone), sorted. */
function changedOf(a: Stamps, b: Stamps) {
  const was = new Map(a);
  const now = new Map(b);
  return [...new Set([...was.keys(), ...now.keys()])]
    .filter((n) => !isSameStamp(was.get(n), now.get(n)))
    .sort();
}
const isSameStamps = (a: Stamps, b: Stamps) => changedOf(a, b).length === 0;

/** How long a change may take through the watch before a fallback calls it missed. */
const GRACE_MS = 1000;

/** Starts `job`'s trigger; returns its stop. */
export function onFileChange(t: FileTrigger): () => void {
  /** The files as the watch last heard them (or as they were at start). */
  let heard = readStamps(t);
  /** A change no event reported yet: its stamp and when a fallback first found it. */
  let unheard: { since: number; stamp: typeof heard } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** A run the job asked for later. */
  let later: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  /** Whether the run queued behind the current one is the fallback's alone (no change heard for it). */
  let againByFallback = false;
  let watcher: FSWatcher | undefined;
  let stopped = false;
  const isStopped = () => stopped;
  const hasStat = t.statEveryMs !== undefined && t.statEveryMs !== 0;

  const runNow = async (byFallback = false) => {
    // A heard change still settling: its own run, at the end of its wait, covers any other.
    if (isStopped() || timer) {
      return;
    }
    if (running) {
      againByFallback = again ? againByFallback && byFallback : byFallback;
      again = true;
      return;
    }
    // This run covers a run asked for later.
    clearTimeout(later);
    later = undefined;
    running = true;
    try {
      const ran = await t.run(byFallback);
      if (ran?.againInMs !== undefined && !isStopped()) {
        later = setTimeout(() => {
          void runNow();
        }, ran.againInMs);
      }
    } catch (e) {
      log("run.error", { ...errorOf(e), step: t.job });
    } finally {
      running = false;
      runQueued();
    }
  };
  /** The run queued behind the one that ended: the fallback's at once; a heard change's settles again from the run's end, so a stream of writes never runs it back to back. */
  const runQueued = () => {
    // A change heard while it ran: settled again from now, whether its wait passed during the run or still runs.
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
      again = false;
      settle();
      return;
    }
    if (!again) {
      return;
    }
    again = false;
    if (againByFallback) {
      void runNow(true);
    } else {
      settle();
    }
  };
  /** The run `debounceMs` from now, unless one is already settling. */
  const settle = () => {
    if (!(timer || isStopped())) {
      timer = setTimeout(() => {
        timer = undefined;
        void runNow();
      }, t.debounceMs);
    }
  };
  const onEvent = () => {
    heard = readStamps(t);
    unheard = undefined;
    againByFallback = false;
    settle();
  };
  const arm = () => {
    watcher?.close();
    watcher = undefined;
    if (isStopped() || hasStat) {
      return;
    }
    try {
      watcher = watch(t.dir, (_, file) => {
        // No name (some platforms): any change in the folder may be one of its files'.
        if (typeof file !== "string" || file === "" || t.named(file)) {
          onEvent();
        }
      });
      // A watch that fails is armed again by the next fallback.
      watcher.on("error", () => {
        watcher?.close();
        watcher = undefined;
      });
    } catch {
      watcher = undefined;
    }
  };
  const judge = () => {
    const now = readStamps(t);
    if (isSameStamps(now, heard)) {
      unheard = undefined;
      return;
    }
    if (!(unheard && isSameStamps(unheard.stamp, now))) {
      // First seen (or changed again unheard): its next fallback tells, its own grace first.
      unheard = { since: unheard?.since ?? realTime(), stamp: now };
    }
    if (realTime() - unheard.since >= GRACE_MS && unheard.since <= lastLook) {
      log("trigger.missed", {
        file: changedOf(heard, now).join(","),
        job: t.job,
        watching: watcher !== undefined || hasStat,
      });
      heard = now;
      unheard = undefined;
      arm();
    }
  };
  /** When the previous fallback ran: a change it found and no event has reported since is judged now. */
  let lastLook = Number.NEGATIVE_INFINITY;
  const fallback = () => {
    if (isStopped()) {
      return;
    }
    if (!(watcher || hasStat)) {
      arm();
    }
    if (hasStat) {
      // Read by stat: the fallback's own stat hears a change the next look would have, never a miss.
      look();
    }
    judge();
    lastLook = realTime();
    // A run already due (a heard change settling, or one the job asked for later) covers the fallback: it keeps its
    // wait. Otherwise it always runs (or once the current run ends): the fallback never waits on the watch.
    if (!(timer || later)) {
      void runNow(true);
    }
  };
  /** Read by stat: a change is heard as a watch event would be. */
  const look = () => {
    if (!isSameStamps(readStamps(t), heard)) {
      onEvent();
    }
  };

  arm();
  void runNow();
  const every = setInterval(fallback, t.fallbackMs);
  const looks = hasStat ? setInterval(look, t.statEveryMs) : undefined;
  return () => {
    stopped = true;
    clearInterval(every);
    clearInterval(looks);
    clearTimeout(timer);
    clearTimeout(later);
    watcher?.close();
  };
}
