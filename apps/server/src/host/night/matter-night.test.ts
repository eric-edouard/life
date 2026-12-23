import { expect, test } from "bun:test";

import { nightGate, ownerStepGate, turnGate } from "./matter-night";

const passed = async (
  headroom: "over" | "spare" | "unknown",
  gate: typeof nightGate = nightGate
) => {
  const may = gate(() => Promise.resolve(headroom));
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

test("owner-step-night-share: the owner step look takes at most ten groups a night, four with no reading, none over the reserve", async () => {
  expect(await passed("over", ownerStepGate)).toBe(0);
  expect(await passed("unknown", ownerStepGate)).toBe(4);
  expect(await passed("spare", ownerStepGate)).toBe(10);
});

test("reread-turn-ends: the re-read after a night starts no chunk once its turn is spent, nor when the reserve says no", async () => {
  const yes = () => Promise.resolve(true);
  expect(await turnGate(yes, 60_000)()).toBe(true);
  expect(await turnGate(yes, 0)()).toBe(false);
  expect(await turnGate(() => Promise.resolve(false), 60_000)()).toBe(false);
});
