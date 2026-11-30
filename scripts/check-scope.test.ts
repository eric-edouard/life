import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DESIGN_TESTS, isLandingBranch, testsOfAll } from "./check-scope";

test("a push runs the tests of what it touches, and more when unsure", () => {
  expect(
    testsOfAll(["docs/design/x/a.html", "assets/brand/tokens.css"])
  ).toEqual(DESIGN_TESTS);
  // A layer reaches every layer above it, never below.
  expect(testsOfAll(["apps/server/src/host/http/server.ts"])).toEqual([
    "./apps/server/src/host/",
    "./apps/server/src/desk/",
    "./scripts/",
  ]);
  expect(
    testsOfAll(["apps/lifelog/apps/ios/Kit/A.swift", "scripts/check.ts"])
  ).toEqual(["./scripts/"]);
  // The core, the voice server, prompts, docs and config run everything.
  for (const f of [
    "apps/server/src/core/clock.ts",
    "apps/lifelog/apps/server/src/a.ts",
    "prompts/a.md",
    "AGENTS.md",
    "package.json",
    "apps/server/src/a.ts",
  ]) {
    expect(testsOfAll(["scripts/check.ts", f])).toBeNull();
  }
  // The designs app's code is not a design file.
  expect(testsOfAll(["apps/design/src/catalog.ts"])).toContain("./scripts/");
});

test("a landing is the branch holding land.ts's landing lock", () => {
  const tmp = mkdtempSync(join(tmpdir(), "scope-"));
  expect(isLandingBranch("feature", tmp)).toBe(false);
  mkdirSync(join(tmp, "work-on-code-land-1"));
  writeFileSync(join(tmp, "work-on-code-land-1", "branch"), "feature\n");
  expect(isLandingBranch("feature", tmp)).toBe(true);
  expect(isLandingBranch("other", tmp)).toBe(false);
  expect(isLandingBranch("", tmp)).toBe(false);
});
