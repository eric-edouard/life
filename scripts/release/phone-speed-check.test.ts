import { expect, test } from "bun:test";

import { chatSlowdown } from "./phone-speed-check";

test("only three measured slow runs block the phone build", async () => {
  const check = (...counts: number[]) =>
    chatSlowdown((run) => {
      const instructions = counts[run - 1];
      if (instructions === undefined) {
        throw new Error("UI test timed out");
      }
      return Promise.resolve({ instructions, sample: `profile ${run}` });
    });
  const slow = 900_000_000_000;
  let runs = 0;
  expect(
    await chatSlowdown(() =>
      Promise.resolve({
        instructions: ++runs === 1 ? slow : 332_000_000_000,
        sample: "",
      })
    )
  ).toBeUndefined();
  expect(runs).toBe(2);
  const failure = await check(slow, slow - 1, slow);
  expect(failure).toContain("899999999999");
  expect(failure).toContain("profile 2");
  expect(await check(slow, 0, slow)).toBeUndefined();
  expect(await check(slow, slow)).toBeUndefined();
});
