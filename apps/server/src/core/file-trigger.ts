import { type FSWatcher, watch } from "node:fs";
import { basename, dirname } from "node:path";
import { realTime } from "./clock";
import { isSameStamp, readFileStamp } from "./files";
import { log } from "./log";
import { errorOf } from "./log-line";

// The one way a job runs when a file changes (a trigger), never a fast poll: a watch on the file's folder (a file
// replaced by an atomic rename keeps its name there, where a watch on the file itself goes deaf on macOS), its bursts
// run once after `debounceMs`, and a slower fallback run every `fallbackMs` that covers a watch that died or a Mac that
// slept; it also runs once at start. Runs never overlap: a change during one runs it once more after; none runs after
// its stop.
// Misses are counted apart from runs: the file as the watch last heard it (`heard`, read at each event) against the
// file now, at each fallback. A difference still there at a later fallback (and at least `GRACE_MS` old) is a change
// no watch event reported: one `trigger.missed` (the job's name only), and the watch is armed again.
// A watch hears a writer that opens and closes the file (appendFileSync, a rename), never one writing through a
// descriptor it keeps open (SQLite's WAL in a long-lived process: measured, no event until it closes): such a store
// needs a stamp file its writer touches, or only the fallback ever runs.

interface FileTrigger {
  debounceMs: number;
  fallbackMs: number;
  /** The job's name in `trigger.missed`. */
  job: string;
  path: string;
  run: () => Promise<unknown> | unknown;
}

/** How long a change may take through the watch before a fallback calls it missed. */
const GRACE_MS = 1000;

/** Starts `job`'s trigger; returns its stop. */
export function onFileChange(t: FileTrigger): () => void {
  const name = basename(t.path);
  /** The file as the watch last heard it (or as it was at start). */
  let heard = readFileStamp(t.path);
  /** A change no event reported yet: its stamp and when a fallback first found it. */
  let unheard: { since: number; stamp: typeof heard } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  let watcher: FSWatcher | undefined;
  let stopped = false;

  const runNow = async () => {
    clearTimeout(timer);
    timer = undefined;
    if (stopped) {
      return;
    }
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await t.run();
    } catch (e) {
      log("run.error", { ...errorOf(e), step: t.job });
    } finally {
      running = false;
      if (again) {
        again = false;
        runNow();
      }
    }
  };
  const onEvent = () => {
    heard = readFileStamp(t.path);
    unheard = undefined;
    if (!(timer || stopped)) {
      timer = setTimeout(runNow, t.debounceMs);
    }
  };
  const arm = () => {
    watcher?.close();
    watcher = undefined;
    if (stopped) {
      return;
    }
    try {
      watcher = watch(dirname(t.path), (_, file) => {
        // No name (some platforms): any change in the folder may be this file's.
        if (!file || file === name) {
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
    const now = readFileStamp(t.path);
    if (isSameStamp(now, heard)) {
      unheard = undefined;
      return;
    }
    if (!(unheard && isSameStamp(unheard.stamp, now))) {
      // First seen (or changed again unheard): its next fallback tells, its own grace first.
      unheard = { since: unheard?.since ?? realTime(), stamp: now };
    }
    if (realTime() - unheard.since >= GRACE_MS && unheard.since <= lastLook) {
      log("trigger.missed", { job: t.job, watching: watcher !== undefined });
      heard = now;
      unheard = undefined;
      arm();
    }
  };
  /** When the previous fallback ran: a change it found and no event has reported since is judged now. */
  let lastLook = Number.NEGATIVE_INFINITY;
  const fallback = () => {
    if (stopped) {
      return;
    }
    if (!watcher) {
      arm();
    }
    judge();
    lastLook = realTime();
    // Always runs (or once the current run ends): the fallback never waits on the watch.
    runNow();
  };

  arm();
  runNow();
  const every = setInterval(fallback, t.fallbackMs);
  return () => {
    stopped = true;
    clearInterval(every);
    clearTimeout(timer);
    watcher?.close();
  };
}
