import { expect, test } from "bun:test";

import { money } from "./money";

test("the payments backend carries its terms, its privacy line: only local reads", () => {
  expect(money.integration.privacy).toContain("Nothing leaves");
  expect(money.integration.value.ask.length).toBeGreaterThan(0);
});
