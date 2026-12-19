import { statSync } from "node:fs";

import { BoundedCache } from "./cached";
import { seenOf } from "./file-stamp";

/** Bounded shared file values, invalidated by inode/birth/size/mtime; callers never mutate the result. */
export function keptReader<T>(read: (path: string) => T, max = 512) {
  return keptOver(
    (path: string) => {
      const s = statSync(path, { throwIfNoEntry: false });
      return s && JSON.stringify(seenOf(s));
    },
    read,
    max
  );
}

/** Bounded shared values by arguments and every source's own stamp; an absent stamp evicts. Never mutate the result. */
export function keptOver<A extends unknown[], T>(
  stampOf: (...args: A) => string | undefined,
  read: (...args: A) => T,
  max = 64
) {
  const kept = new BoundedCache<string, { stamp: string; value: T }>(max);
  return (...args: A): T => {
    const key = JSON.stringify(args);
    const stamp = stampOf(...args);
    if (stamp === undefined) {
      kept.delete(key);
      return read(...args);
    }
    const last = kept.get(key);
    if (last?.stamp === stamp) {
      return last.value;
    }
    const value = read(...args);
    kept.set(key, { stamp, value });
    return value;
  };
}
