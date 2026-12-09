import { expect, test } from "bun:test";
import {
  DESIGN_TESTS,
  isPhoneFile,
  STATIC_TESTS,
  scopedSteps,
  scopeOf,
} from "./check-scope";
import { SWIFT_SERIAL, swiftTargetsOf } from "./check-swift-targets";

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

test("a push scopes TS tests via --changed plus explicit non-import edges, and falls back on global files", () => {
  expect(scopeOf(["docs/design/x/a.html", "assets/brand/tokens.css"])).toEqual({
    changed: false,
    extra: DESIGN_TESTS,
    voice: false,
  });

  // Server files use Bun's import graph (--changed) plus fast static scanners; core also scopes voice tests.
  expect(scopeOf(["apps/server/src/host/http/server.ts"])).toEqual({
    changed: true,
    extra: STATIC_TESTS,
    voice: false,
  });
  expect(scopeOf(["apps/server/src/core/clock.ts"])).toEqual({
    changed: true,
    extra: STATIC_TESTS,
    voice: true,
  });
  expect(scopeOf(["apps/voice/apps/server/src/a.ts"])).toEqual({
    changed: true,
    extra: STATIC_TESTS,
    voice: true,
  });

  // Docs and Swift run only their static scanners, not the whole TS suite.
  expect(scopeOf(["SECURITY.md", "docs/glossary.md"])).toEqual({
    changed: false,
    extra: STATIC_TESTS,
    voice: false,
  });
  // Swift, tools/ and .githooks/ run ./scripts/ so every file-reading script test stays covered.
  for (const f of [
    "apps/voice/apps/ios/Kit/A.swift",
    "tools/heavy.sh",
    ".githooks/pre-push",
  ]) {
    expect(scopeOf([f])).toEqual({
      changed: false,
      extra: ["./scripts/"],
      voice: false,
    });
  }

  // Wire fixtures also run the retiring ratchet so fixture-only pushes cannot slip past it.
  expect(scopeOf(["apps/voice/fixtures/foo.json"])?.extra).toContain(
    "./scripts/retiring.test.ts"
  );

  // Prompts, root config, packages and patches run everything.
  for (const f of [
    "prompts/a.md",
    "package.json",
    "bun.lock",
    "tsconfig.json",
    "packages/config/tsconfig.base.json",
    "patches/a.patch",
  ]) {
    expect(scopeOf(["scripts/check.ts", f])).toBeNull();
  }

  // The designs app's code is not a design-only file.
  const designApp = scopeOf(["apps/design/src/catalog.ts"]);
  expect(designApp?.changed).toBe(true);
  expect(designApp?.extra).toContain("./scripts/imports.test.ts");
  expect(designApp?.extra).toContain("./apps/design/");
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
  const run = (files: string[]) => {
    const scope = scopeOf(files);
    if (!scope) {
      throw new Error("expected scoped run");
    }
    return scopedSteps(steps, files, scope, {
      baseRef: "abc123",
      isPresent: (f) => !f.includes("gone"),
      live: ["cases", "scrub", "voice eval"],
      testRoots: ["./apps/server/src/", "./scripts/"],
      testStep: (paths) => ["test", ...paths],
      voiceTestStep: (extraArgs) => ["voice", ...extraArgs],
    });
  };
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
    "static tests",
    "test",
    "types",
    "voice eval",
  ]);
  expect(server.biome).toEqual(["biome", "apps/server/src/desk/a.ts"]);
  expect(server.test).toEqual([
    "test",
    "--changed=abc123",
    "./apps/server/src/",
    "./scripts/",
  ]);
  expect(server["static tests"]).toEqual(["test", ...STATIC_TESTS]);
  expect(run(["apps/design/src/a.tsx"])["design types"]).toEqual([
    "design types",
  ]);
  const voice = run(["apps/voice/apps/server/src/a.ts"]);
  expect(voice["voice test"]).toEqual(["voice", "--changed=abc123"]);
  expect(voice.openapi).toEqual(["openapi"]);
});

test("Swift target names stay complete and contract reads reach every serial target", () => {
  const { targets, isSwiftRead } = swiftTargetsOf(["records/wire.ts"]);
  expect(Object.keys(targets).sort()).toEqual([...SWIFT_SERIAL].sort());
  for (const matches of Object.values(targets)) {
    expect(matches("apps/server/src/records/wire.ts")).toBe(true);
    expect(matches("apps/voice/fixtures/wire.json")).toBe(true);
    expect(matches("docs/unrelated.md")).toBe(false);
  }
  expect(isSwiftRead("apps/server/src/records/wire.ts")).toBe(true);
  expect(targets["swift test"]("apps/voice/apps/ios/Main.swift")).toBe(true);
  expect(targets["swift test mac"]("apps/voice/apps/ios/Main.swift")).toBe(
    false
  );
});
