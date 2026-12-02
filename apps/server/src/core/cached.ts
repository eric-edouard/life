// A read redone at most every `ms`; a read that may fail, its error kept rather than thrown.

const memo = new Map<
  string,
  { at: number; revision?: string; value: Promise<unknown> }
>();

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
