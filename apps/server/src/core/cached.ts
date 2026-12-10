import { serialize } from "node:v8";

// Bounded LRU caches and a read redone at most every `ms`.

const RETAINED_BYTES_MAX = 64 * 1024 * 1024;
/** One accounting policy for nested values, Maps, Sets, buffers and cycles. Opaque objects use weak retention. */
const retainedBytesOf = (value: unknown) => {
  try {
    return serialize(value).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
};

interface CacheEntry<V> {
  strong?: V;
  weak?: WeakRef<object>;
  weight: number;
}
const entryValueOf = <V>(entry: CacheEntry<V>) =>
  (entry.weak ? entry.weak.deref() : entry.strong) as V | undefined;

/** Byte-bounded strong values; opaque closures/promises have only weak retention and may be collected at any time. */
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
    if (![max, maxWeight].every((n) => Number.isFinite(n) && n > 0)) {
      throw new Error("cache bounds must be positive");
    }
  }
  get size() {
    return this.entries.size;
  }
  get weight() {
    return this.retained;
  }
  get(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return;
    }
    const value = entryValueOf(entry);
    if (value === undefined) {
      this.delete(key);
      return;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return value;
  }
  set(key: K, value: V, weight?: number) {
    const old = this.entries.get(key);
    const keyWeight = retainedBytesOf(key);
    const bytes = weight ?? retainedBytesOf(value);
    const opaque =
      bytes === Number.POSITIVE_INFINITY &&
      !this.onEvict &&
      value !== null &&
      (typeof value === "object" || typeof value === "function");
    const entry: CacheEntry<V> = opaque
      ? { weak: new WeakRef(value as object), weight: keyWeight + 64 }
      : { strong: value, weight: keyWeight + bytes };
    const same = old && entryValueOf(old) === value;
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
      this.delete(this.entries.keys().next().value as K);
    }
  }

  delete(key: K) {
    const entry = this.entries.get(key);
    if (!entry) {
      return false;
    }
    this.entries.delete(key);
    this.retained -= entry.weight;
    const value = entryValueOf(entry);
    if (value !== undefined) {
      this.onEvict?.(value, key);
    }
    return true;
  }
  keys() {
    return this.entries.keys();
  }
}

const memo = new BoundedCache<
  string,
  { at: number; revision?: string; value: Promise<unknown> }
>(256);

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
    return hit.value as Promise<T>;
  }
  const entry = {
    at: now,
    revision,
    value: Promise.resolve().then(async () => {
      const value = await read();
      if (value === null && retryNullAfter !== ms) {
        entry.at = now - ms + retryNullAfter;
      }
      return value;
    }),
  };
  memo.set(key, entry);
  return entry.value;
}

/** Drops one cached key so the next reader fetches fresh state immediately. */
export function forgetCached(key: string) {
  memo.delete(key);
}
