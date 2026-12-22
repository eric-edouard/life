import { expect, spyOn, test } from "bun:test";

import * as logs from "../../core/log";
import { factWithin } from "./fact-within";

const SOON = { everyMs: 1000, waitMs: 20 };

test("a hanging read costs its wait, and one read runs however many ask", async () => {
  let starts = 0;
  const hang = () => {
    starts += 1;
    return Promise.withResolvers<number>().promise;
  };
  const read = factWithin("a", hang, SOON);
  const began = performance.now();
  expect(await Promise.all([read(), read(), read()])).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
  expect(performance.now() - began).toBeLessThan(1000);
  expect(starts).toBe(1);
});

test("a slow read's value is there for the next ask; a fresh one is not read again", async () => {
  let starts = 0;
  const slow = async () => {
    starts += 1;
    await Bun.sleep(40);
    return 7;
  };
  const read = factWithin("b", slow, SOON);
  expect(await read()).toBeUndefined();
  await Bun.sleep(80);
  expect(await read()).toBe(7);
  expect(starts).toBe(1);
});

test("a failed read is unknown, never its old value, logged once and not tried again at once", async () => {
  const logged = spyOn(logs, "log").mockReturnValue();
  try {
    let isDown = false;
    let starts = 0;
    const count = () => {
      starts += 1;
      if (isDown) {
        throw new Error("down");
      }
      return 1;
    };
    const read = factWithin("c", count, {
      everyMs: 0,
      staleMs: 0,
      waitMs: 200,
    });
    await read();
    isDown = true;
    expect([await read(), await read()]).toEqual([undefined, undefined]);
    expect(starts).toBe(2);
    expect(logged).toHaveBeenCalledTimes(1);
  } finally {
    logged.mockRestore();
  }
});
