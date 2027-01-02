import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { held, releasePath, takeOwned, waitToTake } from "../../core/lock";
import { OWNER_DATA_DIR } from "../../core/paths";
import { OUT } from "./memory-paths";

// Memory's one lock: everything that writes memory/ holds it (.claude/rules/memory.md, "One lock").

/** Its name in the data repo's root. */
const LOCK_NAME = ".nightly.lock";
/** In the data repo, not in derived/: every worktree shares one lock with production. */
export const memoryLockPath = (root: string): string => join(root, LOCK_NAME);
export const LOCK = memoryLockPath(OWNER_DATA_DIR);
/** The night's own lock beside memory's, held its whole run: `unlockedFor` lets memory's go, never this one. */
const NIGHT_LOCK = `${LOCK}.night.lock`;
/** When the run holding memory's lock took it, or null when none holds it. */
export const lockedSince = () => held(LOCK)?.since ?? null;
/** When the processing going on started: a night's, held across its sweep (`unlockedFor`), else memory's lock's; null when none runs. */
export const processingSince = () => held(NIGHT_LOCK)?.since ?? lockedSince();
/** True while a run holds the lock: the watcher then leaves memory/ and the index alone. */
export const isLocked = () => lockedSince() !== null;
/** Each `locked` run's own hold on the lock (`unlockedFor` lets it go and takes it back), never shared between runs. */
const hold = new AsyncLocalStorage<{ owner: string | null }>();
/** Runs `run` holding the lock, so nothing else writes memory/ meanwhile; `null`, without running, when a run holds it. */
export async function locked<T>(run: () => Promise<T>) {
  mkdirSync(OUT, { recursive: true });
  const owner = takeOwned(LOCK);
  if (owner === null) {
    process.stderr.write("another run is still going\n");
    return null;
  }
  return await holding(owner, run);
}

/** Runs `run` as the holder of memory's lock, taken as `owner`, and lets it go after. */
async function holding<T>(owner: string, run: () => Promise<T>) {
  const mine = { owner: owner as string | null };
  try {
    return await hold.run(mine, run);
  } finally {
    if (mine.owner !== null) {
      releasePath(LOCK, mine.owner);
    }
  }
}

/** Runs one night under both locks: a hand `--force` never starts a second night while the first's sweep runs unlocked. */
export async function nightLocked<T>(run: () => Promise<T>) {
  mkdirSync(dirname(NIGHT_LOCK), { recursive: true });
  const night = takeOwned(NIGHT_LOCK);
  if (typeof night !== "string" || night === "") {
    process.stderr.write("another night is still going\n");
    return null;
  }
  try {
    return await locked(run);
  } finally {
    releasePath(NIGHT_LOCK, night);
  }
}

/**
 * `nightLocked` for what he asked for and waits on (an import): it waits until the night and the watcher let go, however
 * long, instead of failing. The night's lock is waited for first, so a night's own `unlockedFor` always gets memory's back.
 */
export async function lockedWhenFree<T>(run: () => Promise<T>, everyMs = 500) {
  mkdirSync(OUT, { recursive: true });
  const night = await waitToTake(NIGHT_LOCK, undefined, everyMs);
  try {
    return await holding(await waitToTake(LOCK, undefined, everyMs), run);
  } finally {
    releasePath(NIGHT_LOCK, night);
  }
}

/** How long `unlockedFor` waits to take the lock back (the watcher's tick holds it a few seconds at a time), trying every `everyMs`. */
const RETAKE = { everyMs: 5000, waitMs: 10 * 60_000 };

/**
 * Runs `run` with the calling `locked` run's lock let go, for a lock-free pass that must not stop the watcher's day for
 * its length (the night's matter sweep), then takes it back, waiting up to `waitMs`; throws when it cannot (the pass's
 * own error as its cause), so the caller fails and its next try resumes. Holding none, it just runs.
 */
export async function unlockedFor<T>(run: () => Promise<T>, retake = RETAKE) {
  const mine = hold.getStore();
  if (mine === undefined || mine.owner === null || mine.owner === "") {
    return await run();
  }
  releasePath(LOCK, mine.owner);
  mine.owner = null;
  const outcome = await run().then(
    (value) => ({ value }),
    (error: unknown) => ({ error })
  );
  for (let waited = 0; ; waited += retake.everyMs) {
    mine.owner = takeOwned(LOCK);
    if (mine.owner !== null) {
      break;
    }
    if (waited >= retake.waitMs) {
      throw new Error("memory lock not taken back", {
        cause: "error" in outcome ? outcome.error : undefined,
      });
    }
    await Bun.sleep(retake.everyMs);
  }
  if ("error" in outcome) {
    throw outcome.error;
  }
  return outcome.value;
}

export { commitMemory } from "./commit-memory";
export { openProjection } from "./projection";
