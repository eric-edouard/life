import { setImmediate } from "node:timers/promises";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";

// One fact of the overview, bounded in time. A slow or failing read costs its own fact, never the answer: `undefined`
// means "could not be read", which the overview says or leaves out, never 0.

/** How long the first read of a fact may hold the answer. */
export const WAIT_MS = 2500;
/** A read running longer than this hangs: the next ask starts another. */
const HUNG_MS = 60_000;
/** A failed read is tried again after this, not on every poll. */
const RETRY_MS = 10_000;

interface FactTimes {
  /** Read again at most this often. */
  everyMs: number;
  /** A value this young is served at once while it is read again. */
  staleMs?: number;
  waitMs?: number;
}

/** A bounded cached fact reader that can also be explicitly invalidated when underlying state changes. */
export interface FactReader<T> {
  (): Promise<T | undefined>;
  forget: () => void;
}

/** `read` as a fact: each ask gives its newest value within `waitMs`, or undefined. One read of it at a time. */
export function factWithin<T>(
  key: string,
  read: () => Promise<T | undefined> | T | undefined,
  { everyMs, staleMs = everyMs * 6, waitMs = WAIT_MS }: FactTimes
): FactReader<T> {
  let value: T | undefined;
  let at = Number.NEGATIVE_INFINITY;
  let failedAt = Number.NEGATIVE_INFINITY;
  let pending: { done: Promise<void>; since: number } | undefined;
  let generation = 0;

  const start = () => {
    const since = performance.now();
    const started = generation;
    const run = async () => {
      // Lets a request in between two reads: this process also serves the phone.
      await setImmediate();
      let next: T | undefined;
      let failed = Number.NEGATIVE_INFINITY;
      try {
        next = await read();
      } catch (e) {
        failed = performance.now();
        log("source.read", {
          ...errorOf(e),
          ok: false,
          what: `overview: ${key}`,
        });
      }
      // A read replaced because it hung or was invalidated never overwrites a newer one.
      if (pending?.since === since && generation === started) {
        // What was true before it failed is not known to be true now.
        value = next;
        at = performance.now();
        failedAt = failed;
        pending = undefined;
      }
    };
    pending = { done: run(), since };
    return pending.done;
  };
  const valueWithin = (ms: number) =>
    performance.now() - at < ms ? value : undefined;

  const reader = async () => {
    const now = performance.now();
    if (now - failedAt < RETRY_MS) {
      return undefined;
    }
    if (now - at < everyMs && failedAt === Number.NEGATIVE_INFINITY) {
      return value;
    }
    const done =
      pending !== undefined && now - pending.since < HUNG_MS
        ? pending.done
        : start();
    const stale = valueWithin(staleMs);
    if (stale !== undefined) {
      return stale;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const isRead = await Promise.race([
      done.then(() => true),
      new Promise<boolean>((late) => {
        timer = setTimeout(() => {
          late(false);
        }, waitMs);
      }),
    ]);
    clearTimeout(timer);
    return isRead ? value : valueWithin(staleMs);
  };
  reader.forget = () => {
    generation += 1;
    value = undefined;
    at = Number.NEGATIVE_INFINITY;
    failedAt = Number.NEGATIVE_INFINITY;
    pending = undefined;
  };
  return reader;
}
