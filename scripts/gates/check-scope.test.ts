import { describe, expect, it, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { gitOut } from "@life/server/src/core/git";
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
  PRODUCTION_STATIC_TESTS,
  renamesOf,
  scopedSteps,
  scopeOf,
  testRootsOf,
  WIRE_STATIC_TESTS,
} from "./check-scope";
import {
  readSwiftTestReads,
  SWIFT_SERIAL,
  swiftTargetsOf,
} from "./check-swift-targets";

const DOOR_HARDENING_HEAVY_PATTERN = /door-hardening|heavy-lane/u;

const MERGE_TOOL_TESTS =
  Object.entries(NON_IMPORT_EDGES).find(
    ([path]: [string, string[]]): boolean => path === "tools/merge-pr.sh"
  )?.[1] ?? [];

describe("check-scope 1", () => {
  test("a push touching the phone app or its Kit compiles the phone (#2539)", (): void => {
    expect(
      [
        "apps/ios/Life/Sync/SyncStore.swift",
        "apps/ios/Kit/Sources/A.swift",
        "apps/voice-quiet/A.swift",
        "apps/server/src/core/clock.ts",
      ].map(isPhoneFile)
    ).toStrictEqual([true, true, false, false]);
  });
});

const productionPaths = [
  "apps/server/src/host/http/server.ts",
  "apps/mac/Sources/LifeApp/LifeApp.swift",
  "apps/ios/Kit/A.swift",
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
const nonProductionPaths = [
  "AGENTS.md",
  "CLAUDE.md",
  "README.md",
  "SECURITY.md",
  ".work-on-code.json",
  "biome.json",
  ".fallowrc.json",
  ".githooks/pre-push",
  ".github/workflows/release.yml",
  ".claude/rules/agent-service.md",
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

describe("check-scope 2", () => {
  test("only strict productionPaths code counts as productionPaths; workflows, merging, gating, rules, hooks, tools, docs and dev scripts bypass checks", (): void => {
    for (const f of productionPaths) {
      expect(isProductionFile(f)).toBe(true);
    }
    for (const f of nonProductionPaths) {
      expect(isProductionFile(f)).toBe(false);
    }
    expect(isNonProductionOnly(nonProductionPaths)).toBe(true);
    expect(isNonProductionOnly([])).toBe(false);
    expect(
      isNonProductionOnly([
        ...nonProductionPaths,
        "apps/server/src/host/http/server.ts",
      ])
    ).toBe(false);
  });
});

describe("check-scope 3", () => {
  test("a push scopes TS tests via --changed plus explicit non-import edges, and falls back on global files", (): void => {
    expect(
      scopeOf(["docs/design/x/a.html", "assets/brand/tokens.css"])
    ).toStrictEqual({
      changed: false,
      extra: DESIGN_TESTS,
      voice: false,
    });

    // Server files use Bun's import graph (--changed) plus fast static scanners; core also scopes voice tests.
    expect(scopeOf(["apps/server/src/host/http/server.ts"])).toStrictEqual({
      changed: true,
      extra: PRODUCTION_STATIC_TESTS,
      voice: false,
    });
    expect(scopeOf(["apps/server/src/core/clock.ts"])).toStrictEqual({
      changed: true,
      extra: PRODUCTION_STATIC_TESTS,
      voice: true,
    });
    expect(scopeOf(["apps/voice-server/src/a.ts"])).toStrictEqual({
      changed: true,
      extra: PRODUCTION_STATIC_TESTS,
      voice: true,
    });
    // Production packaging scripts keep their normal TS test scope.
    expect(scopeOf(["scripts/packaging/helper.ts"])).toStrictEqual({
      changed: true,
      extra: PRODUCTION_STATIC_TESTS,
      voice: false,
    });
  });
});

test("non-production scopes stay empty; Swift, fixtures and global configs keep their required coverage", (): void => {
  // Non-production files (workflows, merging, gating, docs, rules, hooks, tools, dev scripts, lint configs) request no tests.
  for (const f of [
    "AGENTS.md",
    "SECURITY.md",
    "docs/glossary.md",
    "tools/heavy.sh",
    ".githooks/pre-push",
    ".github/workflows/release.yml",
    ".claude/rules/agent-service.md",
    ".claude/skills/life-design/SKILL.md",
    ".work-on-code.json",
    "biome.json",
    ".fallowrc.json",
    "scripts/doors/merge-pr.ts",
    "scripts/gates/check-scope.ts",
    "apps/design/src/catalog.ts",
  ]) {
    expect(scopeOf([f])).toStrictEqual({
      changed: false,
      extra: [],
      voice: false,
    });
  }
  // Swift sources still run ./scripts/ so every file-reading script test stays covered.
  expect(scopeOf(["apps/ios/Kit/A.swift"])).toStrictEqual({
    changed: false,
    extra: ["./scripts/"],
    voice: false,
  });

  // Wire fixtures also run the retiring ratchet so fixture-only pushes cannot slip past it.
  expect(scopeOf(["fixtures/foo.json"])?.extra).toContain(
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

test("a scoped run keeps what the diff needs; non-production keeps scrub only (plus design tests for designs)", (): void => {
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
    ].map((name: string): [string, string[]] => [name, [name]])
  );
  const run = (files: string[]): Record<string, string[]> => {
    const scope = scopeOf(files);
    if (!scope) {
      throw new Error("expected scoped run");
    }
    return scopedSteps(steps, files, scope, {
      baseRef: "abc123",
      live: ["cases", "scrub", "voice eval"],
      testRoots: ["./apps/server/src/", "./scripts/"],
      testStep: (paths: string[], mode?: "isolated" | "static"): string[] => [
        "test",
        mode ?? "parallel",
        ...paths,
      ],
      voiceTestStep: (extraArgs: string[]): string[] => ["voice", ...extraArgs],
    });
  };
  expect(run(["docs/design/a.html"])).toStrictEqual({
    scrub: ["scrub"],
    test: ["test", "parallel", ...DESIGN_TESTS],
  });
  expect(
    run([
      "AGENTS.md",
      "tools/merge-pr.sh",
      "scripts/doors/merge-pr.ts",
      ".githooks/pre-push",
      ".claude/rules/agent-service.md",
      "apps/design/src/a.tsx",
    ])
  ).toStrictEqual({
    scrub: ["scrub"],
  });
  const server = run([
    "apps/server/src/agent-service/a.ts",
    "apps/server/src/agent-service/gone.ts",
  ]);
  expect(Object.keys(server).sort()).toStrictEqual([
    "biome",
    "cases",
    "fallow",
    "scrub",
    "static tests",
    "test",
    "types",
    "voice eval",
  ]);
  expect(server.biome).toStrictEqual([
    "biome",
    "apps/server/src/agent-service/a.ts",
    "apps/server/src/agent-service/gone.ts",
  ]);
  expect(server.test).toStrictEqual([
    "test",
    "parallel",
    "--changed=abc123",
    "./apps/server/src/",
    "./scripts/",
  ]);
  expect(server["static tests"]).toStrictEqual([
    "test",
    "static",
    ...PRODUCTION_STATIC_TESTS,
  ]);
  expect(
    run(["apps/server/src/agent-service/a.ts", "apps/design/src/a.tsx"])[
      "design types"
    ]
  ).toStrictEqual(["design types"]);
  const voice = run(["apps/voice-server/src/a.ts"]);
  expect(voice["voice test"]).toStrictEqual(["voice", "--changed=abc123"]);
  expect(voice.openapi).toStrictEqual(["openapi"]);
});

describe("check-scope 4", () => {
  test("swift target names stay complete and server TS uses the Bun parity gate", (): void => {
    const { targets, isSwiftRead } = swiftTargetsOf();
    expect(Object.keys(targets).sort()).toStrictEqual([...SWIFT_SERIAL].sort());
    for (const matches of Object.values(targets)) {
      expect(matches("apps/server/src/records/wire.ts")).toBe(false);
      expect(matches("fixtures/wire.json")).toBe(true);
      expect(matches("docs/unrelated.md")).toBe(false);
    }
    expect(isSwiftRead("apps/server/src/records/wire.ts")).toBe(false);
    expect(targets["swift test"]("apps/ios/Main.swift")).toBe(true);
    expect(targets["swift test mac"]("apps/ios/Main.swift")).toBe(false);
  });
});

const HAS_TESTS = /^test\(/mu;

/** A static scanner: a script test that reads the repo by path (its files, its prompts) rather than importing code. */
const SCANS_REPO =
  /repoFiles\(|readdirSync\(|new (?:Bun\.)?Glob\(|readFileSync\(\s*join\(\s*LIFE_CODE_DIR|from "\.\/gate-source\.test"|from "\.\/prompts-doc"|from "\.\/prompt-versions"/u;

// Review of #2988 (10 Dec 2026): two new gates were left out of every push's scanners; a new one now fails here.
describe("check-scope 5", () => {
  test("every static scanner among the script tests runs on a push: listed in STATIC_TESTS, DESIGN_TESTS or WIRE_STATIC_TESTS", (): void => {
    const listed = new Set([
      ...PRODUCTION_STATIC_TESTS,
      ...DESIGN_TESTS,
      ...WIRE_STATIC_TESTS,
      // Its own step on every push (check.ts "what leaves").
      "./scripts/gates/what-leaves.test.ts",
    ]);
    const unlisted = readdirSync(join(LIFE_CODE_DIR, "scripts"), {
      recursive: true,
    })
      .map(String)
      .filter((f: string): boolean => f.endsWith(".test.ts"))
      .filter((f: string): boolean => {
        const text = readFileSync(join(LIFE_CODE_DIR, "scripts", f), "utf8");
        return HAS_TESTS.test(text) && SCANS_REPO.test(text);
      })
      .filter((f: string): boolean => !listed.has(`./scripts/${f}`));
    expect(unlisted).toStrictEqual([]);
    expect(SCANS_REPO.test(["repo", "Files(dirs)"].join(""))).toBe(true);
    expect(SCANS_REPO.test(["new ", "Glob(pattern)"].join(""))).toBe(true);
  });
});

// Regression case: every-app-tested (H9 review, 10 Dec 2026): apps/push-relay's tests and types ran nowhere. Each app
// folder holding a test is in the check's test roots (voice has its own step) and is type-checked (the root
// tsconfig, or its own).
const TEST_ROOTS_LIST = /const TEST_ROOTS = \[(?<capture1>[^\]]*)\]/u;
const QUOTED_PATH = /"\.\/(?<capture1>[^"]+)\/"/gu;
describe("check-scope 6", () => {
  test("every-app-tested: each app folder with tests is in the test roots and type-checked", (): void => {
    const check = readFileSync(
      join(LIFE_CODE_DIR, "scripts/gates/check.ts"),
      "utf8"
    );
    const roots = new Set(
      [...(check.match(TEST_ROOTS_LIST)?.[1] ?? "").matchAll(QUOTED_PATH)].map(
        ([, root = ""]: RegExpExecArray): string => root
      )
    );
    const include: string[] = JSON.parse(
      readFileSync(join(LIFE_CODE_DIR, "tsconfig.json"), "utf8")
    ).include;
    const apps = new Set(
      Bun.spawnSync(
        ["git", "ls-files", "apps/*.test.ts", "apps/**/*.test.ts"],
        {
          cwd: LIFE_CODE_DIR,
        }
      )
        .stdout.toString()
        .split("\n")
        .map((f: string): string => f.split("/").slice(0, 2).join("/"))
        .filter(
          (app: string): boolean =>
            app.startsWith("apps/") &&
            !["apps/voice-server", "apps/design"].includes(app)
        )
    );
    const untested = [...apps].filter(
      (app: string): boolean =>
        !(
          [...roots].some(
            (r: string): boolean => r === app || r.startsWith(`${app}/`)
          ) &&
          (include.some(
            (i: string): boolean => i === app || i.startsWith(`${app}/`)
          ) ||
            Bun.file(join(LIFE_CODE_DIR, app, "tsconfig.json")).size > 0)
        )
    );
    expect(untested).toStrictEqual([]);
    expect(apps.has("apps/push-relay")).toBe(true);
  });
});

const NAMED_STEPS = Object.fromEntries(
  ["baselines", "biome", "fallow", "scrub", "types", "what leaves"].map(
    (name: string): [string, string[]] => [name, [name]]
  )
);
const nonProduction = (files: string[]): Record<string, string[]> =>
  nonProductionStepsOf(NAMED_STEPS, files, {
    baseRef: "abc123",
    isPresent: (f: string): boolean => !f.includes("gone"),
    testStep: (paths: string[]): string[] => ["test", ...paths],
  });

test("non-production-diff-runs-gate-tests: gate code runs lint, types and its tests; every push runs what leaves and baselines", (): void => {
  // regression case: non-production-diff-runs-gate-tests
  // regression case: what-leaves-every-push
  expect(nonProduction(["docs/operations.md"])).toStrictEqual({
    baselines: ["baselines"],
    scrub: ["scrub", "docs/operations.md"],
    "what leaves": ["what leaves"],
  });
  expect(
    Object.keys(nonProduction([".github/workflows/release.yml"])).sort()
  ).toStrictEqual(["baselines", "scrub", "what leaves"]);
  const gate = nonProduction([
    "scripts/e2e/x.ts",
    "scripts/e2e/gone.ts",
    "tools/merge-pr.sh",
  ]);
  expect(Object.keys(gate).sort()).toStrictEqual([
    "baselines",
    "biome",
    "gate tests",
    "scrub",
    "tool tests",
    "types",
    "what leaves",
  ]);
  expect(gate.biome).toStrictEqual([
    "biome",
    "scripts/e2e/x.ts",
    "scripts/e2e/gone.ts",
  ]);
  expect(nonProduction(["scripts/gates/x.ts"]).biome).toStrictEqual(["biome"]);
  expect(gate["gate tests"]).toStrictEqual([
    "test",
    "--changed=abc123",
    "./scripts/",
  ]);
  expect(gate["tool tests"]).toStrictEqual(["test", ...MERGE_TOOL_TESTS]);
  expect(nonProduction([".fallowrc.json"]).fallow).toStrictEqual(["fallow"]);
  expect(nonProduction(["biome.json"]).biome).toStrictEqual(["biome"]);
  expect(nonProduction(["docs/design/a.html"]).test).toStrictEqual([
    "test",
    ...DESIGN_TESTS,
  ]);
  // Vendored skills are upstream text; Life's own are scrubbed.
  expect(nonProduction([".claude/skills/hono/SKILL.md"]).scrub).toBeUndefined();
  expect(
    nonProduction([".claude/skills/life-design/SKILL.md"]).scrub
  ).toStrictEqual(["scrub", ".claude/skills/life-design/SKILL.md"]);
  expect(isVendoredSkill(".claude/skills/score-borrowed/SKILL.md")).toBe(false);
});

describe("check-scope 7", () => {
  test("every tool and hook maps to an existing test that runs it", (): void => {
    const tools = [
      ...readdirSync(join(LIFE_CODE_DIR, "tools"))
        .filter(
          (f: string): boolean =>
            f.endsWith(".sh") || f.endsWith(".zsh") || f.endsWith(".sql")
        )
        .map((f: string): string => `tools/${f}`),
      ".githooks/pre-push",
    ];
    expect(
      tools.filter((t: string): boolean => !NON_IMPORT_EDGES[t])
    ).toStrictEqual([]);
    const missing = Object.values(NON_IMPORT_EDGES)
      .flat()
      .filter((t: string): boolean => !existsSync(join(LIFE_CODE_DIR, t)));
    expect(missing).toStrictEqual([]);
    for (const [label, list] of [
      ["PRODUCTION_STATIC_TESTS", PRODUCTION_STATIC_TESTS],
      ["DESIGN_TESTS", DESIGN_TESTS],
      ["WIRE_STATIC_TESTS", WIRE_STATIC_TESTS],
    ] as const) {
      expect(
        list.filter(
          (t: string): boolean => Bun.file(join(LIFE_CODE_DIR, t)).size === 0
        ),
        `${label} missing files`
      ).toStrictEqual([]);
      expect(
        list.filter((t: string, i: number): boolean => list.indexOf(t) !== i),
        `${label} duplicate files`
      ).toStrictEqual([]);
    }
  });
});

describe("check-scope 8", () => {
  test("a landing runs a renamed test once when it only moved: similarity 90+ or only its imports changed", (): void => {
    expect(
      renamesOf("R095\tscripts/a.test.ts\tscripts/gates/a.test.ts\nM\tx.ts")
    ).toStrictEqual([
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
});

describe("check-scope 10", () => {
  test("the Kit enum tests' server-source reads are covered by Bun without selecting Swift", async (): Promise<void> => {
    const reads = await readSwiftTestReads();
    const { targets, isSwiftRead } = swiftTargetsOf();
    for (const file of [
      "core/request-for-owner-group.ts",
      "core/agent-role.ts",
      "core/agent-lifecycle.ts",
      "core/engine.ts",
      "records/project.ts",
      "records/closeness-line.ts",
    ]) {
      expect(reads).toContain(file);
      expect(isSwiftRead(`apps/server/src/${file}`)).toBe(false);
      expect(targets["swift test"](`apps/server/src/${file}`)).toBe(false);
    }
  });
});

describe("production-test-roots: door, lane and design tests follow their inputs 11", (): void => {
  it("production-test-roots: door, lane and design tests follow their inputs", async (): Promise<void> => {
    const roots = ["./scripts/", "./apps/design/", "./apps/server/src/"];
    const production = await testRootsOf(roots, ["apps/server/src/core/a.ts"]);
    expect(production).not.toContain("./apps/design/");
    expect(
      production.some((f: string): boolean =>
        DOOR_HARDENING_HEAVY_PATTERN.test(f)
      )
    ).toBe(false);
    expect(production).toContain("./scripts/gates/swift-enums.test.ts");
    expect(await testRootsOf(roots, ["scripts/gates/check.ts"])).toStrictEqual(
      roots
    );
    expect(await testRootsOf(roots, ["tools/heavy.sh"])).toContain(
      "./scripts/"
    );
    expect(await testRootsOf(roots, ["docs/design/a.md"])).toContain(
      "./apps/design/"
    );
    expect(await testRootsOf(roots, ["apps/design/src/a.ts"])).toContain(
      "./apps/design/"
    );
    expect(await testRootsOf(roots, null)).toStrictEqual(roots);
  });

  it("gate baseline JSON edits do not pull door-hardening or design suites", async (): Promise<void> => {
    const roots = ["./scripts/", "./apps/design/", "./apps/server/src/"];
    const baselineOnly = await testRootsOf(roots, [
      "apps/server/src/agent-service/a.ts",
      "scripts/gates/biome-baseline.json",
      "scripts/gates/retiring.json",
    ]);
    expect(baselineOnly).not.toContain("./apps/design/");
    expect(
      baselineOnly.some((f: string): boolean =>
        DOOR_HARDENING_HEAVY_PATTERN.test(f)
      )
    ).toBe(false);
  });
});

describe("tool edges retain every door and lane test 12", (): void => {
  it("tool edges retain every door and lane test", async (): Promise<void> => {
    const suites: string[] = (await readdir(import.meta.dir))
      .filter(
        (name: string): boolean =>
          name.startsWith("door-hardening-") &&
          name.endsWith(".test.ts") &&
          name !== "door-hardening-fixture.test.ts"
      )
      .map((name: string): string => `./scripts/gates/${name}`);
    expect(
      MERGE_TOOL_TESTS.filter((f: string): boolean =>
        f.includes("door-hardening")
      ).sort((a: string, b: string): number => a.localeCompare(b))
    ).toStrictEqual(
      suites.sort((a: string, b: string): number => a.localeCompare(b))
    );
    expect(NON_IMPORT_EDGES["tools/heavy.sh"]).toStrictEqual([
      "./scripts/gates/heavy-lane-locks.test.ts",
      "./scripts/gates/heavy-lane-priority.test.ts",
      "./scripts/gates/heavy-lane-script.test.ts",
      "./scripts/gates/heavy-lane-wait.test.ts",
      "./scripts/gates/heavy-lane-slots.test.ts",
      "./scripts/gates/heavy-lane-routing.test.ts",
      "./scripts/gates/heavy-lane-memory.test.ts",
    ]);
  });

  it("spawned-by-path runner scripts select their tests on non-production diffs", (): void => {
    expect(nonProduction(["scripts/gates/check.ts"])["tool tests"]).toContain(
      "./scripts/gates/check-runner.test.ts"
    );
    expect(
      nonProduction(["scripts/gates/check-runner.ts"])["tool tests"]
    ).toContain("./scripts/gates/check-runner.test.ts");
    expect(
      nonProduction(["scripts/gates/note-test-file.ts"])["tool tests"]
    ).toContain("./scripts/gates/run-step.test.ts");
  });
});

describe("check-scope 13", () => {
  test("work-on-code scope mirror follows isProductionFile for tracked and future paths", () => {
    const mirror = JSON.parse(
      readFileSync(join(LIFE_CODE_DIR, ".work-on-code.json"), "utf8")
    ) as { production: string[]; directToMain: string[] };
    const isMatch = (patterns: string[], path: string): boolean => {
      const last = patterns.findLast((pattern) =>
        new Bun.Glob(
          pattern.startsWith("!") ? pattern.slice(1) : pattern
        ).match(path)
      );
      return last !== undefined && !last.startsWith("!");
    };
    const paths = [
      ...gitOut(LIFE_CODE_DIR, ["ls-files", "-z"]).split("\0").filter(Boolean),
      "apps/future/new.ts",
      "apps/design/new.ts",
      "apps/push-relay/new.ts",
      "packages/future/new.ts",
      "fixtures/new.json",
      "scripts/future/new.ts",
      "scripts/packaging/helper.ts",
      "tools/new.sh",
      "docs/new.md",
    ];
    for (const path of paths) {
      expect(isMatch(mirror.production, path), path).toBe(
        isProductionFile(path)
      );
      expect(
        isMatch(mirror.directToMain, path) && isProductionFile(path),
        path
      ).toBe(false);
    }
    const missingApp = mirror.production.filter((p) => p !== "apps/**");
    expect(isMatch(missingApp, "apps/future/new.ts")).toBe(false);
  });
});
