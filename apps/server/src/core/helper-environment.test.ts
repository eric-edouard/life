import { expect, test } from "bun:test";

import { isHandCommand } from "./helper-environment";

test("the Mac's packaged helper runs by hand only what needs none of the app's own secrets", () => {
  expect(isHandCommand(["events", "wait", "dec_0000000000e1"])).toBe(true);
  expect(isHandCommand(["pair", "chief"])).toBe(true);
  expect(isHandCommand(["visual", "card.html"])).toBe(true);
  for (const args of [[], ["night"], ["serve"], ["agent-service", "run"]]) {
    expect(isHandCommand(args)).toBe(false);
  }
});
