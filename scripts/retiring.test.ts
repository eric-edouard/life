import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkRetiring,
  parseRetiringList,
  readRetiringList,
  runRg,
} from "./retiring";

// Regression case: epic-guards-retiring-ratchet
test("retiring.json counts are within max in the working tree", () => {
  expect(
    checkRetiring(readRetiringList(), undefined, () => {
      /* ignore hints */
    })
  ).toEqual([]);
});

test("checkRetiring fails only on rise or rg error, allows max 0, and hints when below max", () => {
  const entry = {
    args: ["-n", "oldHelper", "apps/server/src"],
    issue: 2881,
    max: 2,
  };
  const hints: string[] = [];
  const capture = (m: string) => hints.push(m);
  expect(
    checkRetiring([entry], () => ({ matches: ["a:1", "b:2"] }), capture)
  ).toEqual([]);
  expect(hints).toEqual([]);
  expect(checkRetiring([entry], () => ({ matches: ["a:1"] }), capture)).toEqual(
    []
  );
  expect(hints[0]).toContain("lower max to 1 in scripts/retiring.json");
  expect(
    checkRetiring([{ ...entry, max: 0 }], () => ({ matches: [] }), capture)
  ).toEqual([]);
  expect(
    checkRetiring([{ ...entry, max: 0 }], () => ({ matches: ["a:1"] }), capture)
  ).toEqual([
    "new use of something #2881 retires: oldHelper rose to 1 (max 0)",
  ]);
  expect(
    checkRetiring([entry], () => ({ matches: ["a:1", "b:2", "c:3"] }), capture)
  ).toEqual([
    "new use of something #2881 retires: oldHelper rose to 3 (max 2)",
  ]);
  expect(
    checkRetiring(
      [entry],
      () => ({ error: "rg failed (exit 2)", matches: [] }),
      capture
    )[0]
  ).toContain("rg errored");
});

test("parseRetiringList validates entry shape loudly", () => {
  expect(() => parseRetiringList("{}")).toThrow("expected a JSON array");
  expect(() =>
    parseRetiringList(
      JSON.stringify([{ args: ["-n", "x"], issue: "2881", max: 1 }])
    )
  ).toThrow("issue must be a positive integer");
  expect(() =>
    parseRetiringList(JSON.stringify([{ args: [1], issue: 2881, max: 1 }]))
  ).toThrow("args must be a non-empty string array");
  expect(() =>
    parseRetiringList(
      JSON.stringify([{ args: ["-n", "x"], issue: 2881, max: -1 }])
    )
  ).toThrow("max must be a non-negative integer");
});

test("runRg counts only git-tracked files", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-retiring-test-"));
  try {
    Bun.spawnSync(["git", "init", "-q"], { cwd: dir });
    writeFileSync(join(dir, "tracked.ts"), "const x = oldSymbol;\n");
    writeFileSync(join(dir, "scratch.ts"), "const y = oldSymbol;\n");
    Bun.spawnSync(["git", "add", "tracked.ts"], { cwd: dir });
    const res = runRg(["-n", "oldSymbol", "."], dir);
    expect(res.error).toBeUndefined();
    expect(res.matches).toEqual(["./tracked.ts:1:const x = oldSymbol;"]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
