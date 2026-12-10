// One run per key at a time: a call while one runs makes it go round once more after it, and waits
// for that. `idle` resolves once none runs. ponytail: in memory, one replica, like every loop here.
export function singleFlight<K = void>(round: (key: K) => Promise<void>) {
  const runs = new Map<K, Promise<void>>();
  const again = new Set<K>();
  const start = (key: K): Promise<void> => {
    const running = runs.get(key);
    if (running) {
      again.add(key);
      return running;
    }
    // The run leaves `runs` in the same step as its last check of `again`: a call in between
    // would join a run that is over.
    const run = (async () => {
      try {
        do {
          // biome-ignore lint/performance/noAwaitInLoops: one round after the other
          await round(key);
        } while (again.delete(key));
      } finally {
        runs.delete(key);
        again.delete(key);
      }
    })();
    runs.set(key, run);
    return run;
  };
  const idle = () =>
    Promise.all([...runs.values()].map((r) => r.catch(() => undefined)));
  return Object.assign(start, { idle });
}
