import { expect, test } from "bun:test";
import { existsSync } from "node:fs";

import { orderTestsFor, pruneHintOf, risesOf } from "./changed-lint";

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

test("stale suppressions name the prune for the touched files only", () => {
  // bun lint 1.5.0's own line with the gate's --format=unix.
  const stale =
    ":0:0: There are suppressions that do not occur anymore. [Error]";
  expect(pruneHintOf(stale, ["a.ts", "b.ts"])).toEndWith(
    "--prune-suppressions a.ts b.ts"
  );
  expect(
    pruneHintOf("a.ts:1:1: Expected !== [Error/eslint(eqeqeq)]", ["a.ts"])
  ).toBeUndefined();
});

test("a change runs the order tests its files can break, folder pages always", () => {
  const names = (files: string[]) =>
    orderTestsFor(files).map((file) => file.slice("scripts/gates/".length));
  expect(names(["docs/a.md"])).toEqual(["folder-pages.test.ts"]);
  expect(names(["apps/server/src/a.ts"])).toEqual([
    "folder-pages.test.ts",
    "surfaces.test.ts",
    "platform-questions.test.ts",
  ]);
  expect(names(["apps/ios/Life/A.swift"])).toEqual([
    "folder-pages.test.ts",
    "ios-destinations.test.ts",
    "ios-folders.test.ts",
    "ios-life-store.test.ts",
  ]);
  expect(
    names(["apps/android/app/src/main/kotlin/com/ericedouard/life/A.kt"])
  ).toEqual(["folder-pages.test.ts", "android-layers.test.ts"]);
  for (const file of orderTestsFor(["a.ts", "a.swift", "a.kt"])) {
    expect(existsSync(file)).toBe(true);
  }
});
