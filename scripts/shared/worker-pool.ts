/** A bounded pool takes the next item as soon as a worker finishes, retaining input order in its results. */
export const mapPool = async <T, R>(
  items: T[],
  workers: number,
  run: (item: T) => Promise<R>
): Promise<R[]> => {
  const results: R[] = [];
  const queue = items.entries();
  await Promise.all(
    Array.from(
      { length: Math.min(workers, items.length) },
      async (): Promise<void> => {
        for (const [index, item] of queue) {
          // biome-ignore lint/performance/noAwaitInLoops: each worker takes one item at a time
          results[index] = await run(item);
        }
      }
    )
  );
  return results;
};
