import { expect, test } from "bun:test";
import type { BoardRow } from "./parity";
import { SHOWN_KINDS, syncStatusOf } from "./shown-kinds";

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

type Row = Pick<BoardRow, "green" | "status">;
const filled = (green: boolean): Row => ({ green, status: "filled" });
const notBuilt: Row = { green: false, status: "not built" };

test("a shown kind's sync status comes from its design, its view and its worst parity row", () => {
  const of = (
    designed: boolean,
    drawn: boolean,
    rows: Row[] = [filled(true)]
  ) => syncStatusOf({ designed, drawn, rows });
  expect([
    of(true, false),
    of(true, true, [filled(true), notBuilt]),
    of(false, false),
    of(false, true),
    of(true, true, []),
    of(true, true, [filled(true), filled(false)]),
    of(true, true, [filled(true), filled(true)]),
  ]).toEqual([
    "designed, not built",
    "designed, not built",
    "can't show",
    "no design",
    "not compared",
    "differs",
    "matches",
  ]);
});
