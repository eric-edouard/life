import { expect, test } from "bun:test";
import {
  DESIGN_TESTS,
  isPhoneFile,
  scopedSteps,
  testsOfAll,
} from "./check-scope";

test("a push touching the phone app or its Kit compiles the phone (#2539)", () => {
  expect(
    [
      "apps/voice/apps/ios/Life/Sync/SyncStore.swift",
      "apps/voice/apps/ios/Kit/Sources/A.swift",
      "apps/voice/apps/mac-quiet/A.swift",
      "apps/server/src/core/clock.ts",
    ].map(isPhoneFile)
  ).toEqual([true, true, false, false]);
});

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
    testsOfAll(["apps/voice/apps/ios/Kit/A.swift", "scripts/check.ts"])
  ).toEqual(["./scripts/"]);
  // The core, the voice server, prompts, docs and config run everything.
  for (const f of [
    "apps/server/src/core/clock.ts",
    "apps/voice/apps/server/src/a.ts",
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

test("a scoped run keeps what the diff needs; designs alone keep scrub and their tests", () => {
  const steps = Object.fromEntries(
    [
      "biome",
      "cases",
      "design types",
      "fallow",
      "openapi",
      "scrub",
      "test",
      "types",
      "voice eval",
      "voice test",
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
