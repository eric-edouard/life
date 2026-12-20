import { expect, test } from "bun:test";

import { risesOf } from "./changed-lint";

const at = (path: string, key: string) => ({
  key,
  line: 1,
  message: key,
  path,
});

test("a rise is counted per file and rule against the merge base; a fall is no rise", () => {
  const base = [
    at("A.swift", "no_empty_block"),
    at("B.swift", "no_empty_block"),
    at("B.swift", "no_empty_block"),
  ];
  const head = [
    at("A.swift", "no_empty_block"),
    at("A.swift", "no_empty_block"),
    at("A.swift", "no_empty_block"),
    at("B.swift", "no_empty_block"),
    at("C.swift", "trailing_closure"),
  ];
  expect(risesOf(base, head)).toEqual([
    { count: 2, key: "no_empty_block", path: "A.swift" },
    { count: 1, key: "trailing_closure", path: "C.swift" },
  ]);
  expect(risesOf(base, [at("B.swift", "no_empty_block")])).toEqual([]);
});
