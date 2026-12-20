import { expect, test } from "bun:test";

import { risesOf } from "./changed-lint";

const at = (path: string, key: string) => ({
  key,
  line: 1,
  message: key,
  path,
});

test("a rise is counted per rule across the touched files, as the baseline counts it", () => {
  const base = [
    at("A.swift", "no_empty_block"),
    at("B.swift", "no_empty_block"),
  ];
  expect(
    risesOf(base, [
      ...base,
      at("A.swift", "no_empty_block"),
      at("C.swift", "trailing_closure"),
    ])
  ).toEqual([
    { count: 1, key: "no_empty_block" },
    { count: 1, key: "trailing_closure" },
  ]);
  expect(risesOf(base, [at("B.swift", "no_empty_block")])).toEqual([]);
});

test("a split or a rename moves findings between files without a rise", () => {
  const base = [
    at("Big.swift", "no_empty_block"),
    at("Big.swift", "no_empty_block"),
  ];
  const split = [
    at("Big.swift", "no_empty_block"),
    at("Big+Part.swift", "no_empty_block"),
  ];
  const renamed = [
    at("Renamed.swift", "no_empty_block"),
    at("Renamed.swift", "no_empty_block"),
  ];
  expect(risesOf(base, split)).toEqual([]);
  expect(risesOf(base, renamed)).toEqual([]);
});
