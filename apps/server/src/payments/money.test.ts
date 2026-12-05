import { expect, test } from "bun:test";
import { money } from "./money";

test("the payments backend carries its terms, its privacy line naming who its watcher talks to", () => {
  expect(money.integration.privacy).toContain("Enable Banking");
  expect(money.integration.privacy).toContain("frankfurter");
  expect(money.integration.value.ask.length).toBeGreaterThan(0);
  expect(money.watcher).toEqual(["money", "watch"]);
});
