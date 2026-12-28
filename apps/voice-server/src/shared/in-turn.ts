// One run per key at a time, each after the one before it ended, however that went. ponytail: in memory, one replica.
const lasts = new Map<string, Promise<unknown>>();

export function inTurn<T>(key: string, run: () => Promise<T>): Promise<T> {
  const turn = (lasts.get(key) ?? Promise.resolve()).then(run);
  const last = Promise.allSettled([turn]).then(() => {
    if (lasts.get(key) === last) {
      lasts.delete(key);
    }
  });
  lasts.set(key, last);
  return turn;
}
