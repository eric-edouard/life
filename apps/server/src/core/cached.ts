// Bounded LRU cache, a read redone at most every `ms`, and a read that keeps its error rather than throwing.

/** Fixed-capacity LRU map: evicts the least recently used entry past `max`, calling `onEvict` if given. */
export class BoundedCache<K, V> {
  readonly max: number;
  private readonly entries = new Map<K, V>();
  private readonly onEvict?: (value: V, key: K) => void;
  constructor(max: number, onEvict?: (value: V, key: K) => void) {
    this.max = max;
    this.onEvict = onEvict;
  }
  get size() {
    return this.entries.size;
  }
  get(key: K): V | undefined {
    const value = this.entries.get(key);
    if (value === undefined && !this.entries.has(key)) {
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, value as V);
    return value;
  }
  set(key: K, value: V) {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else {
      while (this.entries.size >= this.max) {
        const oldest = this.entries.keys().next();
        if (oldest.done) {
          break;
        }
        const evicted = this.entries.get(oldest.value) as V;
        this.entries.delete(oldest.value);
        this.onEvict?.(evicted, oldest.value);
      }
    }
    this.entries.set(key, value);
  }
  delete(key: K) {
    return this.entries.delete(key);
  }
  keys() {
    return this.entries.keys();
  }
}

const MEMO_MAX = 256;
const memo = new BoundedCache<
  string,
  { at: number; ms: number; revision?: string; value: Promise<unknown> }
>(MEMO_MAX);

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
  if (hit) {
    memo.delete(key);
  }
  if (memo.size >= MEMO_MAX) {
    for (const k of [...memo.keys()]) {
      const e = memo.get(k);
      if (e && now - e.at >= e.ms) {
        memo.delete(k);
      }
    }
  }
  const entry = {
    at: now,
    ms,
    revision,
    value: Promise.resolve().then(read),
  };
  entry.value = entry.value.then((v) => {
    if (v === null && retryNullAfter !== ms) {
      entry.at = now - ms + retryNullAfter;
    }
    return v;
  });
  memo.set(key, entry);
  return entry.value;
}

/** Drops one cached key so the next reader fetches fresh state immediately. */
export function forgetCached(key: string) {
  memo.delete(key);
}

/** A read that may fail: its error, never a throw (one broken store never blanks the status snapshot). */
export async function safe<T>(read: () => Promise<T> | T) {
  try {
    return { ok: true as const, value: await read() };
  } catch (e) {
    return { error: (e as Error).message, ok: false as const };
  }
}
