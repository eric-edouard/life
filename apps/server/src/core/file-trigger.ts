import { type FSWatcher, statSync, watch } from "node:fs";
import { basename, dirname } from "node:path";
import { realTime } from "./clock";
import { log } from "./log";
import { errorOf } from "./log-line";

// The one way a job runs when a file changes (a trigger), never a fast poll: a watch on the file's folder (a file
// replaced by an atomic rename keeps its name there, where a watch on the file itself goes deaf on macOS), its bursts
// run once after `debounceMs`, and a slower fallback run every `fallbackMs` that covers a watch that died or a Mac that
// slept; it also runs once at start. A fallback that finds the file changed since the last run with no watch event for
// it logs `trigger.missed` (the job's name only) and arms the watch again. Runs never overlap: a change during one runs
// it once more after; none runs after its stop.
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

/** The file as a stat sees it: its stamp (changed when it differs) and its age. Stats only; an unreadable one is "none". */
const statOf = (path: string) => {
  try {
    const s = statSync(path, { throwIfNoEntry: false });
    return s
      ? { mtimeMs: s.mtimeMs, stamp: `${s.mtimeMs}:${s.size}:${s.ino}` }
      : { mtimeMs: 0, stamp: "none" };
  } catch {
    return { mtimeMs: 0, stamp: "none" };
  }
};

/** How long a change may take through the watch: a fallback that finds a younger one counts it missed only if no watch event follows by the next. */
const GRACE_MS = 1000;

/** Starts `job`'s trigger; returns its stop. */
export function onFileChange(t: FileTrigger): () => void {
  const name = basename(t.path);
  let ranAt = statOf(t.path).stamp;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  let watcher: FSWatcher | undefined;
  let stopped = false;
  /** A fallback that came during a run: it judges the file once the run ends. */
  let fallbackDue = false;
  /** A change a fallback found too young to call missed: the watch's event for it clears it, else the next fallback counts it. */
  let unheard = false;

  /** `seen`: the stamp a fallback just judged, so a change after it is never taken by this run unjudged. */
  const runNow = async (seen?: string) => {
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
      // Read before the run: a change during it differs, and runs it again.
      ranAt = seen ?? statOf(t.path).stamp;
      await t.run();
    } catch (e) {
      log("run.error", { ...errorOf(e), step: t.job });
    } finally {
      running = false;
      // A change the watch heard meanwhile runs again (nothing missed); else a fallback that came judges the file.
      if (again) {
        again = false;
        fallbackDue = false;
        runNow();
      } else if (fallbackDue) {
        fallbackDue = false;
        fallback();
      }
    }
  };
  const soon = () => {
    unheard = false;
    if (!(timer || stopped)) {
      timer = setTimeout(() => runNow(), t.debounceMs);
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
          soon();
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
  const missed = () => {
    log("trigger.missed", { job: t.job, watching: watcher !== undefined });
    arm();
  };
  const fallback = () => {
    if (stopped) {
      return;
    }
    if (unheard) {
      unheard = false;
      missed();
    } else if (!watcher) {
      arm();
    }
    if (timer) {
      return;
    }
    if (running) {
      // Kept, not dropped: it judges and runs once the current run ends.
      fallbackDue = true;
      return;
    }
    const now = statOf(t.path);
    if (now.stamp !== ranAt) {
      if (realTime() - now.mtimeMs < GRACE_MS) {
        unheard = true;
      } else {
        missed();
      }
    }
    // Always runs: the fallback never waits on the watch.
    runNow(now.stamp);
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
