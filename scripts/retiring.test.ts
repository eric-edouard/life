import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkRetiring,
  parseRetiringList,
  readRetiringList,
  runGitGrep,
} from "./retiring";

// Regression case: epic-guards-retiring-ratchet
test("retiring.json counts match max in the working tree", () => {
  expect(checkRetiring(readRetiringList())).toEqual([]);
});

test("checkRetiring requires exact equality and fails on rise, drop, or grep error", () => {
  const entry = { args: ["oldHelper", "apps/server/src"], issue: 2881, max: 2 };
  expect(checkRetiring([entry], () => ({ matches: ["a:1", "b:2"] }))).toEqual(
    []
  );
  expect(checkRetiring([entry], () => ({ matches: ["a:1"] }))[0]).toContain(
    "lower max to 1 in scripts/retiring.json"
  );
  expect(
    checkRetiring([{ ...entry, max: 0 }], () => ({ matches: [] }))
  ).toEqual([]);
  expect(
    checkRetiring([{ ...entry, max: 0 }], () => ({ matches: ["a:1"] }))
  ).toEqual([
    "new use of something #2881 retires: oldHelper rose to 1 (max 0)",
  ]);
  expect(
    checkRetiring([entry], () => ({ matches: ["a:1", "b:2", "c:3"] }))
  ).toEqual([
    "new use of something #2881 retires: oldHelper rose to 3 (max 2)",
  ]);
  expect(
    checkRetiring([entry], () => ({
      error: "git grep failed (exit 2)",
      matches: [],
    }))[0]
  ).toContain("git grep errored");
});

test("parseRetiringList validates entry shape loudly", () => {
  expect(() => parseRetiringList("{}")).toThrow("expected a JSON array");
  expect(() =>
    parseRetiringList(JSON.stringify([{ args: ["x"], issue: "2881", max: 1 }]))
  ).toThrow("issue must be a positive integer");
  expect(() =>
    parseRetiringList(JSON.stringify([{ args: [1], issue: 2881, max: 1 }]))
  ).toThrow("args must be a non-empty string array");
  expect(() =>
    parseRetiringList(JSON.stringify([{ args: ["x"], issue: 2881, max: -1 }]))
  ).toThrow("max must be a non-negative integer");
});

test("runGitGrep counts only git-tracked files", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-retiring-test-"));
  try {
    Bun.spawnSync(["git", "init", "-q"], { cwd: dir });
    writeFileSync(join(dir, "tracked.ts"), "const x = oldSymbol;\n");
    writeFileSync(join(dir, "scratch.ts"), "const y = oldSymbol;\n");
    Bun.spawnSync(["git", "add", "tracked.ts"], { cwd: dir });
    const res = runGitGrep(["oldSymbol", "."], { cwd: dir });
    expect(res.error).toBeUndefined();
    expect(res.matches).toEqual(["tracked.ts:1:const x = oldSymbol;"]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
