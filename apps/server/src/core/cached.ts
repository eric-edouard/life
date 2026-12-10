import { serialize } from "node:v8";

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
  readonly maxWeight = RETAINED_BYTES_MAX;
  private readonly onEvict?: (value: V, key: K) => void;
  constructor(max: number, onEvict?: (value: V, key: K) => void) {
    this.max = max;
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
  get(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return;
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
    const same = old && old.value === value;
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
    this.onEvict?.(entry.value, key);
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
