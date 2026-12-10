import { expect, test } from "bun:test";
import { syncStatusOf } from "../apps/design/src/shown-kind";
import { drawnAs, SHOWN_KINDS } from "./shown-kinds";

test("the Swift-only kind is read from the Swift source", () => {
  expect(SHOWN_KINDS["capture condition"]).toContain("outOfReach");
});

test("a shown kind's sync status comes from its design and its view", () => {
  const of = (designed: boolean, drawn: boolean) =>
    syncStatusOf({ designed, drawn });
  expect([
    of(true, false),
    of(false, false),
    of(false, true),
    of(true, true),
  ]).toEqual(["designed, not built", "can't show", "no design", "matches"]);
});

test("a kind is drawn only by its view's current name", () => {
  expect(drawnAs["answer block: items"].test("CardList(items: items)")).toBe(
    true
  );
  expect(drawnAs["answer block: items"].test("AskList(items: items)")).toBe(
    false
  );
});
