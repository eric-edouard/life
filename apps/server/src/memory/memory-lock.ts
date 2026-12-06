import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { held, releasePath, takeOwned } from "../core/lock";
import { OWNER_DATA_DIR } from "../core/paths";
import { OUT } from "./memory-files";

// Memory's one lock: everything that writes memory/ holds it (.claude/rules/memory.md, "One lock").

/** Its name in the data repo's root. */
const LOCK_NAME = ".nightly.lock";
/** In the data repo, not in derived/: every worktree shares one lock with production. */
export const LOCK = join(OWNER_DATA_DIR, LOCK_NAME);
/** When the run holding memory's lock took it, or null when none holds it. */
export const lockedSince = () => held(LOCK)?.since ?? null;
/** True while a run holds the lock: the watcher then leaves memory/ and the index alone. */
export const isLocked = () => lockedSince() !== null;
/** This process's hold on the lock, while `locked` runs (`unlockedFor` lets it go and takes it back). */
let owned: string | null = null;
/** Runs `run` holding the lock, so nothing else writes memory/ meanwhile; `null`, without running, when a run holds it. */
export async function locked<T>(run: () => Promise<T>) {
  mkdirSync(OUT, { recursive: true });
  const owner = takeOwned(LOCK);
  if (!owner) {
    console.error("another run is still going");
    return null;
  }
  owned = owner;
  try {
    return await run();
  } finally {
    if (owned) {
      releasePath(LOCK, owned);
    }
    owned = null;
  }
}

/** How long `unlockedFor` waits to take the lock back (the watcher's tick holds it a few seconds at a time). */
const RETAKE_MS = 10 * 60_000;
const RETRY_MS = 5000;

/**
 * Runs `run` with this process's held lock let go, for a lock-free pass that must not stop the watcher's day for its
 * length (the night's attention sweep), then takes it back, waiting up to `RETAKE_MS`; throws when it cannot, so the
 * caller fails and its next try resumes. Holding none, it just runs.
 */
export async function unlockedFor<T>(run: () => Promise<T>) {
  if (!owned) {
    return run();
  }
  releasePath(LOCK, owned);
  owned = null;
  try {
    return await run();
  } finally {
    for (let waited = 0; ; waited += RETRY_MS) {
      owned = takeOwned(LOCK);
      if (owned) {
        break;
      }
      if (waited >= RETAKE_MS) {
        // biome-ignore lint/correctness/noUnsafeFinally: a night that lost its lock must stop, whatever the pass did
        throw new Error("memory lock not taken back");
      }
      // biome-ignore lint/performance/noAwaitInLoops: one try every few seconds until it is free
      await Bun.sleep(RETRY_MS);
    }
  }
}
