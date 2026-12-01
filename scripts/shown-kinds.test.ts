import { expect, test } from "bun:test";
import { syncStatusOf } from "../apps/design/src/shown-kind";
import { SHOWN_KINDS } from "./shown-kinds";

test("the Swift-only kinds are read from the Swift source", () => {
  expect(SHOWN_KINDS["edge state"]).toEqual([
    "rest",
    "speaking",
    "working",
    "still",
  ]);
  expect(SHOWN_KINDS["capture condition"]).toContain("outOfReach");
  expect(SHOWN_KINDS["phone turn"]).toContain("settings");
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
