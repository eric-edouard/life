import { serialize } from "node:v8";

import { z } from "zod";

// Bounded LRU caches and a read redone at most every `ms`.

const RETAINED_BYTES_MAX = 64 * 1024 * 1024;
/** One accounting policy for nested values, Maps, Sets, buffers and cycles. Opaque values have nominal weight and remain strong under the entry bound. */
const retainedBytesOf = (value: unknown) => {
  try {
    return serialize(value).byteLength;
  } catch {
    return 64;
  }
};

interface CacheEntry<V> {
  value: V;
  weight: number;
}

/** Entry-bounded strong values; serialized or explicitly weighted values also share the byte budget. */
export class BoundedCache<K, V> {
  private readonly entries = new Map<K, CacheEntry<V>>();
  private retained = 0;
  readonly max: number;
  readonly maxWeight: number;
  private readonly onEvict?: (value: V, key: K) => void;
  constructor(
    max: number,
    onEvict?: (value: V, key: K) => void,
    maxWeight = RETAINED_BYTES_MAX
  ) {
    this.max = max;
    this.maxWeight = maxWeight;
    this.onEvict = onEvict;
    if (!(Number.isFinite(max) && max > 0)) {
      throw new Error("cache bounds must be positive");
    }
  }
  get size() {
    return this.entries.size;
  }
  get weight() {
    return this.retained;
  }
  peek(key: K): V | undefined {
    return this.entries.get(key)?.value;
  }
  get(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }
  set(key: K, value: V, weight?: number) {
    const old = this.entries.get(key);
    const keyWeight = retainedBytesOf(key);
    const bytes = weight ?? retainedBytesOf(value);
    const entry: CacheEntry<V> = { value, weight: keyWeight + bytes };
    const same = old !== undefined && old.value === value;
    if (same) {
      this.retained -= old.weight;
      this.entries.delete(key);
    } else {
      this.delete(key);
    }
    if (entry.weight > this.maxWeight || !(entry.weight >= 0)) {
      if (same) {
        this.onEvict?.(value, key);
      }
      return;
    }
    this.entries.set(key, entry);
    this.retained += entry.weight;
    while (this.entries.size > this.max || this.retained > this.maxWeight) {
      const first = this.entries.keys().next();
      if (first.done === true) {
        break;
      }
      this.delete(first.value);
    }
  }

  delete(key: K) {
    const entry = this.entries.get(key);
    if (!entry) {
      return false;
    }
    this.entries.delete(key);
    this.retained -= entry.weight;
    this.onEvict?.(entry.value, key);
    return true;
  }
  keys() {
    return this.entries.keys();
  }
}

const MAX_CACHED_KEYS = 256;

const memo = new BoundedCache<
  string,
  {
    at: number;
    revision?: string;
    settled?: { value: unknown };
    value: Promise<unknown>;
  }
>(MAX_CACHED_KEYS);

const pendingBackground = new BoundedCache<string, boolean>(MAX_CACHED_KEYS);

/** The read's value, redone at most every `ms` (the status stream asks every few seconds, the push every minute). */
export function cached<T>(
  key: string,
  ms: number,
  read: () => Promise<T> | T,
  revision?: string,
  retryNullAfter = ms
) {
  const now = performance.now();
  const hit = memo.get(key);
  if (hit && hit.revision === revision && now - hit.at < ms) {
    return z.custom<Promise<T>>((v) => v instanceof Promise).parse(hit.value);
  }
  const value: Promise<T> = Promise.resolve().then(async () => {
    try {
      const resolved = await read();
      entry.settled = { value: resolved };
      if (
        (resolved === null || resolved === undefined) &&
        retryNullAfter !== ms
      ) {
        entry.at = now - ms + retryNullAfter;
      }
      if (memo.peek(key) === entry) {
        memo.set(key, entry, retainedBytesOf(resolved));
      }
      return resolved;
    } catch (error) {
      if (memo.peek(key) === entry) {
        memo.delete(key);
      }
      throw error;
    }
  });
  const entry: {
    at: number;
    revision?: string;
    settled?: { value: unknown };
    value: Promise<unknown>;
  } = { at: now, revision, value };
  // Promise wrappers are non-serializable; record nominal weight while in flight and re-weigh on settlement.
  memo.set(key, entry, 64);
  return value;
}

/** Options for `cachedNonBlockingState`. */
export interface NonBlockingCacheOptions<T> {
  readonly fallback: T;
  readonly key: string;
  readonly ms: number;
  readonly read: () => Promise<T> | T;
  readonly retryNullAfter?: number;
  readonly schedule?: (fn: () => Promise<void>) => void;
}

const safeRead = async <T>(
  read: () => Promise<T> | T,
  fallback: T
): Promise<T> => {
  try {
    return await read();
  } catch {
    return fallback;
  }
};

const settledTyped = <T>(
  settled: { value: unknown } | undefined,
  fallback: T
): T => (settled ? z.custom<T>().parse(settled.value) : fallback);

const deferRefresh = (fn: () => Promise<void>): void => {
  const timer = setTimeout(() => {
    void fn();
  }, 0);
  timer.unref();
};

/**
 * Returns the settled cached value and whether a settled entry exists (`isSettled`); on a miss or expiry, schedules a
 * background refresh off the current request turn and returns the last settled value (or `fallback`) without blocking.
 */
export const cachedNonBlockingState = <T>(
  o: NonBlockingCacheOptions<T>
): { isSettled: boolean; value: T } => {
  const now = performance.now();
  const hit = memo.get(o.key);
  if (hit?.settled && now - hit.at < o.ms) {
    return { isSettled: true, value: settledTyped(hit.settled, o.fallback) };
  }
  if (pendingBackground.get(o.key) !== true) {
    pendingBackground.set(o.key, true);
    const schedule = o.schedule ?? deferRefresh;
    schedule(async (): Promise<void> => {
      pendingBackground.delete(o.key);
      await cached(
        o.key,
        o.ms,
        () => safeRead(o.read, o.fallback),
        undefined,
        o.retryNullAfter ?? o.ms
      );
    });
  }
  return {
    isSettled: Boolean(hit?.settled),
    value: settledTyped(hit?.settled, o.fallback),
  };
};

/** Drops one cached key so the next reader fetches fresh state immediately. */
export function forgetCached(key: string): void {
  pendingBackground.delete(key);
  memo.delete(key);
}
