import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DESIGN_TESTS,
  isLandingBranch,
  scopedSteps,
  testsOfAll,
} from "./check-scope";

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

test("a scoped run keeps what the diff needs; designs alone keep scrub and their tests", () => {
  const steps = Object.fromEntries(
    [
      "biome",
      "cases",
      "design types",
      "fallow",
      "lifelog test",
      "openapi",
      "scrub",
      "test",
      "types",
      "voice eval",
    ].map((name) => [name, [name]])
  );
  const run = (files: string[]) =>
    scopedSteps(steps, files, testsOfAll(files) ?? [], {
      isPresent: (f) => !f.includes("gone"),
      live: ["cases", "scrub", "voice eval"],
      testStep: (paths) => ["test", ...paths],
    });
  expect(run(["docs/design/a.html"])).toEqual({
    scrub: ["scrub"],
    test: ["test", ...DESIGN_TESTS],
  });
  const server = run([
    "apps/server/src/desk/a.ts",
    "apps/server/src/desk/gone.ts",
  ]);
  expect(Object.keys(server).sort()).toEqual([
    "biome",
    "cases",
    "fallow",
    "scrub",
    "test",
    "types",
    "voice eval",
  ]);
  expect(server.biome).toEqual(["biome", "apps/server/src/desk/a.ts"]);
  expect(run(["apps/design/src/a.tsx"])["design types"]).toEqual([
    "design types",
  ]);
});

// Independent inventory: removing a contract from DESIGN_TESTS must fail this test.
test("each design/app contract runs when either of its inputs changes", () => {
  const contracts = [
    "ask-coverage",
    "brand",
    "component-style",
    "design-components",
    "design-html",
    "design-props",
    "design-system",
    "shown-kinds",
    "thread-covers",
  ];
  for (const input of [
    "docs/design/system/system.css",
    "assets/brand/tokens.css",
    ".claude/skills/life-design/SKILL.md",
    "apps/design/src/catalog.ts",
    "apps/server/src/records/answer-blocks.ts",
    "apps/lifelog/fixtures/wire/life/example.json",
    "apps/lifelog/apps/ios/Shared/Metrics.swift",
    "apps/lifelog/apps/ios/Lifelog/DesignSystem/Typography.swift",
    "scripts/component-style.test.ts",
  ]) {
    const paths = testsOfAll([input]);
    for (const name of contracts) {
      expect(
        paths === null ||
          paths.includes("./scripts/") ||
          paths.includes(`./scripts/${name}.test.ts`)
      ).toBe(true);
    }
  }
});
