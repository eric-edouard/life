import { expect, test } from "bun:test";
import { types } from "node:util";

import { drawnAs, SHOWN_KINDS } from "./shown-kinds";

test("the Swift-only kind is read from the Swift source", () => {
  expect(SHOWN_KINDS["capture condition"]).toContain("outOfReach");
});

test("a kind is drawn only by its view's current name", () => {
  const items = drawnAs["answer block: items"];
  if (!types.isRegExp(items)) {
    throw new TypeError("expected RegExp for answer block: items");
  }
  expect(items.test("CardList(items: items)")).toBe(true);
  expect(items.test("AskList(items: items)")).toBe(false);
});
