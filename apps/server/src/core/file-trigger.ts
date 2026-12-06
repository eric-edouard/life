import { type FSWatcher, statSync, watch } from "node:fs";
import { basename, dirname } from "node:path";
import { clock } from "./clock";
import { log } from "./log";
import { errorOf } from "./log-line";

// The one way a job runs when a file changes (a trigger), never a fast poll: a watch on the file's folder (a file
// replaced by an atomic rename keeps its name there, where a watch on the file itself goes deaf on macOS), its bursts
// run once after `debounceMs`, and a slower fallback run every `fallbackMs` that covers a watch that died or a Mac that
// slept; it also runs once at start. A fallback that finds the file changed since the last run, with no run pending, logs `trigger.missed` (the job's
// name only) and arms the watch again. Runs never overlap: a change during one runs it once more after.

interface FileTrigger {
  debounceMs: number;
  fallbackMs: number;
  /** The job's name in `trigger.missed`. */
  job: string;
  path: string;
  run: () => Promise<unknown> | unknown;
}

/** What the file looks like to a stat: changed when it differs. Stats only. */
const stampOf = (path: string) => {
  const s = statSync(path, { throwIfNoEntry: false });
  return s ? `${s.mtimeMs}:${s.size}:${s.ino}` : "none";
};

/** How long a change may take through the watch before the fallback counts it missed. */
const GRACE_MS = 1000;

/** Starts `job`'s trigger; returns its stop. */
export function onFileChange(t: FileTrigger): () => void {
  const name = basename(t.path);
  let ranAt = stampOf(t.path);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  let watcher: FSWatcher | undefined;
  let stopped = false;

  const runNow = async () => {
    timer = undefined;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      // Read before the run: a change during it differs, and runs it again.
      ranAt = stampOf(t.path);
      await t.run();
    } catch (e) {
      log("run.error", { ...errorOf(e), step: t.job });
    } finally {
      running = false;
      if (again && !stopped) {
        again = false;
        runNow();
      }
    }
  };
  const soon = () => {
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
  const fallback = () => {
    if (!watcher) {
      arm();
    }
    if (timer || running) {
      return;
    }
    const s = statSync(t.path, { throwIfNoEntry: false });
    if (stampOf(t.path) !== ranAt) {
      // A change this recent may still be on its way through the watch: the next fallback tells.
      if (clock().getTime() - (s?.mtimeMs ?? 0) < GRACE_MS) {
        return;
      }
      log("trigger.missed", { job: t.job, watching: watcher !== undefined });
      arm();
    }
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
