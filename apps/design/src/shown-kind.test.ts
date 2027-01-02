import { expect, test } from "bun:test";

import { syncStatusOf } from "./shown-kind";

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
