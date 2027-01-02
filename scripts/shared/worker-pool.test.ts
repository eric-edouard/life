import { describe, expect, it } from "bun:test";

import { mapPool } from "./worker-pool";

describe("worker-pool", (): void => {
  it("worker pool starts the next item immediately and keeps result order", async (): Promise<void> => {
    const first = Promise.withResolvers<void>();
    const third = Promise.withResolvers<void>();
    const state = { starts: [] as number[], active: 0, peak: 0 };
    const done = mapPool(
      [0, 1, 2],
      2,
      async (item: number): Promise<number> => {
        state.starts.push(item);
        state.active += 1;
        state.peak = Math.max(state.peak, state.active);
        if (item === 0) {
          await first.promise;
        } else if (item === 2) {
          third.resolve();
        }
        state.active -= 1;
        return item * 2;
      }
    );
    await third.promise;
    expect(state.starts).toStrictEqual([0, 1, 2]);
    expect(state.peak).toBe(2);
    first.resolve();
    expect(await done).toStrictEqual([0, 2, 4]);
    expect(
      await mapPool([], 2, (n: number): Promise<number> => Promise.resolve(n))
    ).toStrictEqual([]);
  });
});
