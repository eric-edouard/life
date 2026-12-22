import { expect, test } from "bun:test";

import { nightGate } from "./matter-night";

const passed = async (headroom: "over" | "spare" | "unknown") => {
  const may = nightGate(() => Promise.resolve(headroom));
  let calls = 0;
  while (calls < 50 && (await may())) {
    calls += 1;
  }
  return calls;
};

test("night-backlog-reserve: weeks of held messages never pass the reserve, and an unread quota takes four calls", async () => {
  expect(await passed("over")).toBe(0);
  expect(await passed("unknown")).toBe(4);
  expect(await passed("spare")).toBe(50);
});
