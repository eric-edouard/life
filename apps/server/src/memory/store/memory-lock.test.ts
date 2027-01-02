import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";

import { held, releasePath, takeOwned } from "../../core/lock";
import {
  isLocked,
  LOCK,
  locked,
  lockedWhenFree,
  nightLocked,
  processingSince,
  unlockedFor,
} from "./memory-lock";

test("locked takes over a zero-byte lock and never releases a replacement holder's lock", async () => {
  rmSync(LOCK, { force: true });
  try {
    writeFileSync(LOCK, "");
    const state: { replacement: string | null } = { replacement: null };
    const ran = await locked(() => {
      rmSync(LOCK, { force: true });
      state.replacement = takeOwned(LOCK, "other-run");
      return Promise.resolve("ok");
    });
    expect(ran).toBe("ok");
    expect(state.replacement).not.toBeNull();
    expect(held(LOCK)).toMatchObject({
      note: "other-run",
      pid: String(process.pid),
    });
    expect(releasePath(LOCK, state.replacement ?? undefined)).toBe(true);
  } finally {
    rmSync(LOCK, { force: true });
  }
});

test("unlockedFor lets the run's lock go for the pass, waits out another holder, then holds it again", async () => {
  rmSync(LOCK, { force: true });
  try {
    const seen: boolean[] = [];
    const ran = await locked(async () => {
      const pass = await unlockedFor(
        () => {
          seen.push(isLocked());
          const other = takeOwned(LOCK, "watcher");
          setTimeout(() => {
            releasePath(LOCK, other ?? undefined);
          }, 30);
          return Promise.resolve("swept");
        },
        { everyMs: 10, waitMs: 1000 }
      );
      seen.push(isLocked());
      return pass;
    });
    expect(ran).toBe("swept");
    expect(seen).toEqual([false, true]);
    expect(isLocked()).toBe(false);
  } finally {
    rmSync(LOCK, { force: true });
  }
});

test("unlockedFor throws when the lock is never free again, the pass's error as its cause, and leaves another's lock alone", async () => {
  rmSync(LOCK, { force: true });
  const state: { other: string | null } = { other: null };
  try {
    const failed = await locked(() =>
      unlockedFor(
        () => {
          state.other = takeOwned(LOCK, "watcher");
          return Promise.reject(new Error("sweep broke"));
        },
        { everyMs: 5, waitMs: 20 }
      )
    ).catch((e: unknown) => e);
    const err = failed instanceof Error ? failed : new Error(String(failed));
    expect(err.message).toBe("memory lock not taken back");
    const cause =
      err.cause instanceof Error ? err.cause : new Error(String(err.cause));
    expect(cause.message).toBe("sweep broke");
    expect(held(LOCK)?.note).toBe("watcher");
  } finally {
    releasePath(LOCK, state.other ?? undefined);
    rmSync(LOCK, { force: true });
  }
});

test("two runs in one process each keep their own hold: one taken during another's pass is released by its own run", async () => {
  rmSync(LOCK, { force: true });
  try {
    let during = false;
    const inner = () => {
      during = isLocked();
      return Promise.resolve(true);
    };
    const first = await locked(() =>
      unlockedFor(() => locked(inner), {
        everyMs: 5,
        waitMs: 200,
      })
    );
    expect([during, first]).toEqual([true, true]);
    expect(isLocked()).toBe(false);
  } finally {
    rmSync(LOCK, { force: true });
  }
});

test("a second night never starts while the first's sweep has memory's lock let go; the watcher's write still does", async () => {
  rmSync(LOCK, { force: true });
  const during = await nightLocked(() =>
    unlockedFor(async () => ({
      night: await nightLocked(() => Promise.resolve("second night")),
      watcher: await locked(() => Promise.resolve("watcher")),
    }))
  );
  expect(during).toEqual({ night: null, watcher: "watcher" });
  expect(await nightLocked(() => Promise.resolve("next night"))).toBe(
    "next night"
  );
  expect(isLocked()).toBe(false);
});

test("a night reads as processing from its start, through its unlocked sweep and after it takes memory's lock back", async () => {
  rmSync(LOCK, { force: true });
  const seen: (Date | null)[] = [];
  await nightLocked(async () => {
    seen.push(processingSince());
    await unlockedFor(() => Promise.resolve(seen.push(processingSince())));
    seen.push(processingSince());
  });
  expect(seen.every((d) => d?.getTime() === seen[0]?.getTime())).toBe(true);
  expect(seen[0]).not.toBeNull();
  expect(processingSince()).toBeNull();
});

test("lockedWhenFree waits for the night, then for the watcher, and lets both go when its run fails", async () => {
  const order: string[] = [];
  const nightGate = Promise.withResolvers<void>();
  const night = nightLocked(async () => {
    await nightGate.promise;
    order.push("night");
  });
  const waiting = lockedWhenFree(async () => {
    order.push("import");
    expect(isLocked()).toBe(true);
    // A night that starts meanwhile gives way at once, as it does for any run.
    expect(await nightLocked(() => Promise.resolve("ran"))).toBeNull();
    throw new Error("stopped");
  }, 5);
  nightGate.resolve();
  await night;
  const watcher = takeOwned(LOCK, "watcher");
  expect(watcher).not.toBeNull();
  for (let i = 0; i < 400 && held(`${LOCK}.night.lock`) === null; i += 1) {
    await Bun.sleep(5);
  }
  expect(held(`${LOCK}.night.lock`)).not.toBeNull();
  expect(order).toEqual(["night"]);
  releasePath(LOCK, watcher ?? undefined);
  await expect(waiting).rejects.toThrow("stopped");
  expect(order).toEqual(["night", "import"]);
  expect(processingSince()).toBeNull();
});
