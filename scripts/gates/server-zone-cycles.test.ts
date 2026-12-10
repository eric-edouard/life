import { expect, test } from "bun:test";
import { importedFileOf } from "@life/server/src/test-data/architecture-gate";
import { cyclesIn, cyclesOf, importsOf } from "./zone-fixture";

test("architecture-zone-cycle-ratchet: no import cycles in the server's code, including type-only edges", () => {
  expect(cyclesIn(["apps/server/src"])).toEqual([]);
});

test("architecture-zone-cycle-ratchet: a new cycle, type import or workspace edge cannot hide", () => {
  expect(
    cyclesOf(
      new Map([
        ["a", ["b"]],
        ["b", ["a"]],
        ["c", []],
      ])
    )
  ).toEqual([["a -> b", "b -> a"]]);
  expect(
    cyclesOf(
      new Map([
        ["a", ["b"]],
        ["b", []],
      ])
    )
  ).toEqual([]);
  expect(
    importsOf(
      `import type { T } from './a'; export type { U } from './b';`,
      "a.ts"
    )
  ).toEqual(["./a", "./b"]);
  expect(
    importsOf(
      `const v = import("@voice/db"); type V = import("@voice/db").Db;`,
      "a.ts"
    )
  ).toEqual(["@voice/db", "@voice/db"]);
  expect(
    importedFileOf(
      "a.ts",
      "@voice/db",
      new Set(["apps/voice/packages/db/src/index.ts"])
    )
  ).toBe("apps/voice/packages/db/src/index.ts");
});
