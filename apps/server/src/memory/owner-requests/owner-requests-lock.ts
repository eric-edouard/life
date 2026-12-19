import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { oneAtATime, releasePath, takeOwned } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notDone } from "../../core/refused";

// The one short turn of every writer that checks a card and then writes on it (`requests-for-owner.jsonl`), across
// processes: the connector, the CLI and the sign-in routes all take it. It holds a read, its check and the append,
// never a bridge's send. Order: this lock outside, the agent service's database transaction inside; nothing holding
// that database waits on it.

/** The lock file every process's owner-request writer takes (`inOwnerRequestsTurn`). */
export const OWNER_REQUESTS_LOCK = join(LIFE_STATE_DIR, "owner-requests.lock");
/** How long a writer waits for the turn before it is refused: the turn holds only reads and one append. */
export const OWNER_REQUESTS_LOCK_WAIT_MS = 10_000;
/** What a writer that never got its turn says: nothing was written. */
export const OWNER_REQUESTS_BUSY =
  "another change to these cards is being recorded; try again.";
/** How often a waiting writer tries the lock file again. */
const RETRY_MS = 20;

/** Within this process, one turn after another (a failure included); across processes, the lock file. */
const inProcessTurn = oneAtATime();
/** Set inside a turn, `active` until it ends: a writer called from within it (the same async chain) runs in it, never waits on itself; work the turn started that outlives it waits like any other. */
const insideTurn = new AsyncLocalStorage<{ active: boolean }>();

/** Whether this async chain is inside the owner-requests turn now (a turn already ended counts as outside). */
export const isInOwnerRequestsTurn = () =>
  insideTurn.getStore()?.active === true;

/** Takes the lock file within `deadline` (`performance.now()`), or null once it passed. */
async function takeBefore(deadline: number) {
  mkdirSync(dirname(OWNER_REQUESTS_LOCK), { recursive: true });
  for (;;) {
    const owner = takeOwned(OWNER_REQUESTS_LOCK, "owner-requests");
    if (owner !== null) {
      return owner;
    }
    if (performance.now() >= deadline) {
      return null;
    }
    await Bun.sleep(RETRY_MS);
  }
}

/**
 * Runs `run` holding the owner-requests turn: this process's chain and the lock file across processes, both released
 * when it ends or throws. A writer already inside the turn runs at once. Refused `Not done` (nothing written) when the
 * turn is not taken within `waitMs`.
 */
export function inOwnerRequestsTurn<T>(
  run: () => T | Promise<T>,
  waitMs = OWNER_REQUESTS_LOCK_WAIT_MS
): Promise<T> {
  if (isInOwnerRequestsTurn()) {
    return Promise.try(run);
  }
  const deadline = performance.now() + waitMs;
  return inProcessTurn(async () => {
    const owner = await takeBefore(deadline);
    if (owner === null) {
      throw notDone(OWNER_REQUESTS_BUSY);
    }
    const turn = { active: true };
    try {
      return await insideTurn.run(turn, () => Promise.try(run));
    } finally {
      turn.active = false;
      releasePath(OWNER_REQUESTS_LOCK, owner);
    }
  });
}
