import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkRetiring, readRetiringList, runRg } from "./retiring";

// Regression case: epic-guards-retiring-ratchet
test("retiring.json counts match the working tree exactly", () => {
  expect(checkRetiring(readRetiringList())).toEqual([]);
});

test("checkRetiring fails at 0, on rise, on drop, or on rg error", () => {
  const entry = {
    args: ["-n", "oldHelper", "apps/server/src"],
    issue: 2881,
    max: 2,
  };
  expect(checkRetiring([entry], () => ({ matches: ["a:1", "b:2"] }))).toEqual(
    []
  );
  expect(checkRetiring([entry], () => ({ matches: [] }))[0]).toContain(
    "remove this entry (#2881 is done here)"
  );
  expect(
    checkRetiring([entry], () => ({ matches: ["a:1", "b:2", "c:3"] }))
  ).toEqual([
    "new use of something #2881 retires: oldHelper rose to 3 (max 2)",
  ]);
  expect(checkRetiring([entry], () => ({ matches: ["a:1"] }))[0]).toContain(
    "lower max to 1 in scripts/retiring.json"
  );
  expect(
    checkRetiring([entry], () => ({
      error: "rg failed (exit 2)",
      matches: [],
    }))[0]
  ).toContain("rg errored");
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
