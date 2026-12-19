import { expect, test } from "bun:test";

import type { Correction } from "../../records/correction";
import { hiding } from "./status-folds";

test("hiding gives each correction hiding an id once, in his order, from one index per list", () => {
  const c = (at: string, observations: string[], kind = "wrong") =>
    ({ at, kind, observations }) as Correction;
  const list = [
    c("t1", ["A", "A", "B"]),
    c("t2", ["A"], "outdated"),
    c("t3", ["A"], "not-important"),
  ];
  expect(hiding(list, "A").map((h) => h.at)).toEqual(["t1", "t3"]);
  expect(hiding(list, "B").map((h) => h.at)).toEqual(["t1"]);
  expect(hiding(list, "C")).toEqual([]);
});
