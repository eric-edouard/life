import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import {
  DESIGN_TESTS,
  isNonProductionOnly,
  isPhoneFile,
  isProductionFile,
  isPureMoveOf,
  isVendoredSkill,
  NON_IMPORT_EDGES,
  nonProductionStepsOf,
  renamesOf,
  STATIC_TESTS,
  scopedSteps,
  scopeOf,
  WIRE_STATIC_TESTS,
} from "./check-scope";
import {
  readSwiftTestReads,
  SWIFT_SERIAL,
  swiftTargetsOf,
} from "./check-swift-targets";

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

test("only strict production code counts as production; workflows, merging, gating, rules, hooks, tools, docs and dev scripts bypass checks", () => {
  const production = [
    "apps/server/src/host/http/server.ts",
    "apps/mac/Sources/LifeApp/LifeApp.swift",
    "apps/voice/apps/ios/Kit/A.swift",
    "apps/web-relay/server.ts",
    "apps/claude-plugin/index.ts",
    "prompts/memory-episodes.v11.md",
    "patches/a.patch",
    "assets/fonts/a.woff2",
    "assets/icon/app.png",
    "assets/marks/logo.svg",
    "package.json",
    "bun.lock",
    "tsconfig.json",
    "bunfig.toml",
    "scripts/packaging/app.ts",
    "scripts/packaging/bundled-tools.ts",
    "scripts/packaging/helper.ts",
    "scripts/packaging/windows.ts",
  ];
  const nonProduction = [
    "AGENTS.md",
    "CLAUDE.md",
    "README.md",
    "SECURITY.md",
    ".work-on-code.json",
    "biome.json",
    ".fallowrc.json",
    ".githooks/pre-push",
    ".github/workflows/release.yml",
    ".claude/rules/desk.md",
    ".claude/skills/life-design/SKILL.md",
    ".claude/agents/ios-builder.md",
    ".claude/workflows/life-architecture-audit.js",
    "tools/heavy.sh",
    "tools/merge-pr.sh",
    "tools/close-epic.sh",
    "docs/builders.md",
    "docs/operations.md",
    "docs/design/home/v1.html",
    "assets/brand/tokens.css",
    "assets/readme/hero.png",
    "apps/design/src/catalog.ts",
    "scripts/gates/check.ts",
    "scripts/gates/check-scope.ts",
    "scripts/doors/merge-pr.ts",
    "scripts/doors/close-epic.ts",
    "scripts/gates/heavy-lane.ts",
    "scripts/gates/retiring.json",
    "scripts/gates/check-scope.test.ts",
  ];
  for (const f of production) {
    expect(isProductionFile(f)).toBe(true);
  }
  for (const f of nonProduction) {
    expect(isProductionFile(f)).toBe(false);
  }
  expect(isNonProductionOnly(nonProduction)).toBe(true);
  expect(isNonProductionOnly([])).toBe(false);
  expect(
    isNonProductionOnly([
      ...nonProduction,
      "apps/server/src/host/http/server.ts",
    ])
  ).toBe(false);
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
  // Production packaging scripts keep their normal TS test scope.
  expect(scopeOf(["scripts/packaging/helper.ts"])).toEqual({
    changed: true,
    extra: STATIC_TESTS,
    voice: false,
  });

  // Non-production files (workflows, merging, gating, docs, rules, hooks, tools, dev scripts, lint configs) request no tests.
  for (const f of [
    "AGENTS.md",
    "SECURITY.md",
    "docs/glossary.md",
    "tools/heavy.sh",
    ".githooks/pre-push",
    ".github/workflows/release.yml",
    ".claude/rules/desk.md",
    ".claude/skills/life-design/SKILL.md",
    ".work-on-code.json",
    "biome.json",
    ".fallowrc.json",
    "scripts/doors/merge-pr.ts",
    "scripts/gates/check-scope.ts",
    "apps/design/src/catalog.ts",
  ]) {
    expect(scopeOf([f])).toEqual({
      changed: false,
      extra: [],
      voice: false,
    });
  }
  // Swift sources still run ./scripts/ so every file-reading script test stays covered.
  expect(scopeOf(["apps/voice/apps/ios/Kit/A.swift"])).toEqual({
    changed: false,
    extra: ["./scripts/"],
    voice: false,
  });

  // Wire fixtures also run the retiring ratchet so fixture-only pushes cannot slip past it.
  expect(scopeOf(["apps/voice/fixtures/foo.json"])?.extra).toContain(
    "./scripts/gates/retiring.test.ts"
  );

  // Production prompts, root dependency/compiler config and patches run everything.
  for (const f of [
    "prompts/a.md",
    "package.json",
    "bun.lock",
    "tsconfig.json",
    "patches/a.patch",
  ]) {
    expect(scopeOf(["scripts/gates/check.ts", f])).toBeNull();
  }
});

test("a scoped run keeps what the diff needs; non-production keeps scrub only (plus design tests for designs)", () => {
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
  expect(
    run([
      "AGENTS.md",
      "tools/merge-pr.sh",
      "scripts/doors/merge-pr.ts",
      ".githooks/pre-push",
      ".claude/rules/desk.md",
      "apps/design/src/a.tsx",
    ])
  ).toEqual({
    scrub: ["scrub"],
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
  expect(
    run(["apps/server/src/desk/a.ts", "apps/design/src/a.tsx"])["design types"]
  ).toEqual(["design types"]);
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

const HAS_TESTS = /^test\(/m;

/** A static scanner: a script test that reads the repo by path (its files, its prompts) rather than importing code. */
const SCANS_REPO =
  /repoFiles\(|readdirSync\(|new (?:Bun\.)?Glob\(|readFileSync\(\s*join\(\s*LIFE_CODE_DIR|from "\.\/gate-source\.test"|from "\.\/prompts-doc"|from "\.\/prompt-versions"/;

// Review of #2988 (10 Dec 2026): two new gates were left out of every push's scanners; a new one now fails here.
test("every static scanner among the script tests runs on a push: listed in STATIC_TESTS, DESIGN_TESTS or WIRE_STATIC_TESTS", () => {
  const listed = new Set([
    ...STATIC_TESTS,
    ...DESIGN_TESTS,
    ...WIRE_STATIC_TESTS,
    // Its own step on every push (check.ts "what leaves").
    "./scripts/gates/what-leaves.test.ts",
  ]);
  const unlisted = readdirSync(join(LIFE_CODE_DIR, "scripts"), {
    recursive: true,
  })
    .map(String)
    .filter((f) => f.endsWith(".test.ts"))
    .filter((f) => {
      const text = readFileSync(join(LIFE_CODE_DIR, "scripts", f), "utf8");
      return HAS_TESTS.test(text) && SCANS_REPO.test(text);
    })
    .filter((f) => !listed.has(`./scripts/${f}`));
  expect(unlisted).toEqual([]);
  expect(SCANS_REPO.test(["repo", "Files(dirs)"].join(""))).toBe(true);
  expect(SCANS_REPO.test(["new ", "Glob(pattern)"].join(""))).toBe(true);
});

// Regression case: every-app-tested (H9 review, 10 Dec 2026): apps/push-relay's tests and types ran nowhere. Each app
// folder holding a test is in the check's test roots (voice has its own step) and is type-checked (the root
// tsconfig, or its own).
const TEST_ROOTS_LIST = /const TEST_ROOTS = \[([^\]]*)\]/;
const QUOTED_PATH = /"\.\/([^"]+)\/"/g;
test("every-app-tested: each app folder with tests is in the test roots and type-checked", () => {
  const check = readFileSync(
    join(LIFE_CODE_DIR, "scripts/gates/check.ts"),
    "utf8"
  );
  const roots = new Set(
    [...(check.match(TEST_ROOTS_LIST)?.[1] ?? "").matchAll(QUOTED_PATH)].map(
      ([, root = ""]) => root
    )
  );
  const include: string[] = JSON.parse(
    readFileSync(join(LIFE_CODE_DIR, "tsconfig.json"), "utf8")
  ).include;
  const apps = new Set(
    Bun.spawnSync(["git", "ls-files", "apps/*.test.ts", "apps/**/*.test.ts"], {
      cwd: LIFE_CODE_DIR,
    })
      .stdout.toString()
      .split("\n")
      .map((f) => f.split("/").slice(0, 2).join("/"))
      .filter((app) => app.startsWith("apps/") && app !== "apps/voice")
  );
  const untested = [...apps].filter(
    (app) =>
      !(
        [...roots].some((r) => r === app || r.startsWith(`${app}/`)) &&
        (include.some((i) => i === app || i.startsWith(`${app}/`)) ||
          Bun.file(join(LIFE_CODE_DIR, app, "tsconfig.json")).size > 0)
      )
  );
  expect(untested).toEqual([]);
  expect(apps.has("apps/push-relay")).toBe(true);
});

const NAMED_STEPS = Object.fromEntries(
  ["baselines", "biome", "fallow", "scrub", "types", "what leaves"].map(
    (name) => [name, [name]]
  )
);
const nonProduction = (files: string[]) =>
  nonProductionStepsOf(NAMED_STEPS, files, {
    baseRef: "abc123",
    isPresent: (f) => !f.includes("gone"),
    testStep: (paths) => ["test", ...paths],
  });

test("non-production-diff-runs-gate-tests: gate code runs lint, types and its tests; every push runs what leaves and baselines", () => {
  // regression case: non-production-diff-runs-gate-tests
  // regression case: what-leaves-every-push
  expect(nonProduction(["docs/operations.md"])).toEqual({
    baselines: ["baselines"],
    scrub: ["scrub", "docs/operations.md"],
    "what leaves": ["what leaves"],
  });
  expect(
    Object.keys(nonProduction([".github/workflows/release.yml"])).sort()
  ).toEqual(["baselines", "scrub", "what leaves"]);
  const gate = nonProduction([
    "scripts/gates/x.ts",
    "scripts/gates/gone.ts",
    "tools/merge-pr.sh",
  ]);
  expect(Object.keys(gate).sort()).toEqual([
    "baselines",
    "biome",
    "gate tests",
    "scrub",
    "tool tests",
    "types",
    "what leaves",
  ]);
  expect(gate.biome).toEqual(["biome", "scripts/gates/x.ts"]);
  expect(gate["gate tests"]).toEqual([
    "test",
    "--changed=abc123",
    "./scripts/",
  ]);
  expect(gate["tool tests"]).toEqual([
    "test",
    "./scripts/doors/merge-pr.test.ts",
    "./scripts/gates/door-hardening.test.ts",
  ]);
  expect(nonProduction([".fallowrc.json"]).fallow).toEqual(["fallow"]);
  expect(nonProduction(["biome.json"]).biome).toEqual(["biome"]);
  expect(nonProduction(["docs/design/a.html"]).test).toEqual([
    "test",
    ...DESIGN_TESTS,
  ]);
  // Vendored skills are upstream text; Life's own are scrubbed.
  expect(nonProduction([".claude/skills/hono/SKILL.md"]).scrub).toBeUndefined();
  expect(nonProduction([".claude/skills/life-design/SKILL.md"]).scrub).toEqual([
    "scrub",
    ".claude/skills/life-design/SKILL.md",
  ]);
  expect(isVendoredSkill(".claude/skills/score-borrowed/SKILL.md")).toBe(false);
});

test("every tool and hook maps to an existing test that runs it", () => {
  const tools = [
    ...readdirSync(join(LIFE_CODE_DIR, "tools"))
      .filter(
        (f) => f.endsWith(".sh") || f.endsWith(".zsh") || f.endsWith(".sql")
      )
      .map((f) => `tools/${f}`),
    ".githooks/pre-push",
  ];
  expect(tools.filter((t) => !NON_IMPORT_EDGES[t])).toEqual([]);
  const missing = Object.values(NON_IMPORT_EDGES)
    .flat()
    .filter((t) => !existsSync(join(LIFE_CODE_DIR, t)));
  expect(missing).toEqual([]);
});

test("a landing runs a renamed test once when it only moved: similarity 90+ or only its imports changed", () => {
  expect(
    renamesOf("R095\tscripts/a.test.ts\tscripts/gates/a.test.ts\nM\tx.ts")
  ).toEqual([
    {
      from: "scripts/a.test.ts",
      similarity: 95,
      to: "scripts/gates/a.test.ts",
    },
  ]);
  const body = 'test("x", () => {\n  expect(1).toBe(1);\n});\n';
  const before = `import { a } from "./a";\nimport {\n  b,\n  c,\n} from "./b";\n${body}`;
  const after = `import { a } from "../a";\nimport {\n  b,\n  c,\n} from "../shared/b";\n${body}`;
  expect(isPureMoveOf(40, before, after)).toBe(true);
  expect(isPureMoveOf(40, before, after.replace("toBe(1)", "toBe(2)"))).toBe(
    false
  );
  expect(isPureMoveOf(92, before, after.replace("toBe(1)", "toBe(2)"))).toBe(
    true
  );
  // Blank lines left where an import was removed or added are not a change; a line of code moved is.
  const spaced = `import { a } from "../a";\n\n\n${body}\n`;
  expect(isPureMoveOf(0, before, spaced)).toBe(true);
  expect(
    isPureMoveOf(0, before, spaced.replace("  expect", "\n  expect"))
  ).toBe(true);
  expect(isPureMoveOf(0, before, `${body}const x = 1;\n`)).toBe(false);
});

test("stt-bench-py-compile: a speech-bench-only diff compiles its Python", () => {
  // regression case: stt-bench-py-compile
  const files = ["apps/voice/apps/stt-bench/run.py"];
  const scope = scopeOf(files);
  expect(scope).not.toBeNull();
  const kept = scopedSteps(
    { "py compile": ["py"] },
    files,
    scope ?? { changed: false, extra: [], voice: false },
    {
      baseRef: "abc",
      isPresent: () => true,
      live: [],
      testRoots: [],
      testStep: (paths) => paths,
      voiceTestStep: (args) => args,
    }
  );
  expect(kept["py compile"]).toEqual(["py"]);
});

test("the Kit enum tests' moved server-source reads select Swift contract checks", () => {
  const reads = readSwiftTestReads();
  const { targets, isSwiftRead } = swiftTargetsOf(reads);
  for (const file of [
    "core/decision-group.ts",
    "core/agent-role.ts",
    "core/agent-lifecycle.ts",
    "core/engine.ts",
    "records/project.ts",
    "records/closeness-line.ts",
  ]) {
    expect(reads).toContain(file);
    expect(isSwiftRead(`apps/server/src/${file}`)).toBe(true);
    expect(targets["swift test"](`apps/server/src/${file}`)).toBe(true);
  }
});
