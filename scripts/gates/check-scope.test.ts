import { describe, expect, it, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import { gitOut } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { z } from "zod";

import { testWorkspace } from "../shared/test-workspace";
import {
  DESIGN_TESTS,
  isNonProductionOnly,
  isPhoneFile,
  isProductionFile,
  isPureMoveOf,
  isReleasePath,
  isStrictReleasePath,
  isVendoredSkill,
  NON_IMPORT_EDGES,
  nonProductionStepsOf,
  PRODUCTION_STATIC_TESTS,
  renamesOf,
  STATIC_TESTS,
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
import { directPath } from "./outgoing";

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
        "apps/mac/A.swift",
        "apps/server/src/core/clock.ts",
      ].map(isPhoneFile)
    ).toStrictEqual([true, true, false, false]);
  });
});

const sensitivePaths = [
  ".github/workflows/release.yml",
  ".github/actions/sign/action.yml",
  "scripts/release/new.ts",
  "scripts/packaging/reporting-flags.ts",
  ".githooks/pre-push",
  "tools/merge-pr.sh",
  "tools/push-main.sh",
  "scripts/doors/merge-pr.ts",
  "scripts/doors/promotion-steps.ts",
  "scripts/doors/promotion-candidate-hunks.ts",
  "scripts/doors/promotion-repair-report.ts",
  "scripts/shared/diff-hunks.ts",
  "scripts/doors/publication.py",
  ".work-on-code.json",
  "scripts/gates/outgoing.ts",
  "scripts/gates/check-scope.ts",
  "scripts/gates/check.ts",
  "scripts/gates/check-commands.ts",
  "scripts/gates/hosted-check.ts",
  "scripts/gates/hosted-failures.ts",
  "scripts/gates/findings-baseline.ts",
  "scripts/shared/script-cli.ts",
  "scripts/gates/heavy-lane.ts",
  "tools/heavy.sh",
  "tools/memory-guard.sh",
];
const productionPaths: string[] = [
  ...sensitivePaths,
  "apps/server/src/host/http/server.ts",
  "apps/mac/Sources/LifeApp/LifeApp.swift",
  "apps/ios/Kit/A.swift",
  "apps/web-relay/server.ts",
  "apps/server/src/core/agent-tool-wire.ts",
  "prompts/memory-episodes.v13.md",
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
  "oxlint.config.ts",
  ".fallowrc.json",
  ".github/ISSUE_TEMPLATE/help.md",
  ".claude/rules/agent-service.md",
  ".claude/skills/life-ui-ux-design/SKILL.md",
  ".claude/agents/ios-builder.md",
  ".claude/workflows/life-architecture-audit.js",
  "tools/close-epic.sh",
  "docs/builders.md",
  "docs/operations.md",
  "docs/design/home/v1.html",
  "assets/brand/tokens.css",
  "assets/readme/hero.png",
  "apps/design/src/catalog.ts",
  "scripts/doors/close-epic.ts",
  "scripts/gates/retiring.json",
  "scripts/gates/check-scope.test.ts",
];

describe("check-scope 2", () => {
  test("release paths require review while ordinary tooling and docs stay direct", (): void => {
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
      extra: [
        ...PRODUCTION_STATIC_TESTS,
        "./scripts/gates/voice-zones.test.ts",
      ],
      voice: true,
    });
    expect(scopeOf(["scripts/packaging/helper.ts"])).toBeNull();
  });
});

test("non-production scopes stay empty; Swift, fixtures and global configs keep their required coverage", (): void => {
  // Non-production files (workflows, merging, gating, docs, rules, hooks, tools, dev scripts, lint configs) request no tests.
  for (const f of [
    "AGENTS.md",
    "SECURITY.md",
    "docs/glossary.md",
    ".github/ISSUE_TEMPLATE/help.md",
    ".claude/rules/agent-service.md",
    ".claude/skills/life-ui-ux-design/SKILL.md",
    ".fallowrc.json",
  ]) {
    expect(scopeOf([f])).toStrictEqual({
      changed: false,
      extra: [],
      voice: false,
    });
  }
  expect(scopeOf(["apps/ios/Kit/A.swift"])?.extra).toContain(
    "./scripts/gates/phone-views-render.test.ts"
  );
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
      "cases",
      "lint",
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
    "cases",
    "lint",
    "scrub",
    "static tests",
    "test",
    "types",
  ]);
  expect(server.lint).toStrictEqual(["lint"]);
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
    expect(targets["swift test life"]("apps/ios/Main.swift")).toBe(false);
  });
});

const HAS_TESTS = /^test\(/mu;

/** A static scanner: a script test that reads the repo by path (its files, its prompts) rather than importing code. */
const SCANS_REPO =
  /repoFiles\(|readdirSync\(|new (?:Bun\.)?Glob\(|readFileSync\(\s*join\(\s*LIFE_CODE_DIR|from "\.\/gate-source\.test"|from "\.\/prompts-doc"|from "\.\/prompt-versions"/u;

// Review of #2988 (10 Dec 2026): two new gates were left out of every push's scanners; a new one now fails here.
describe("check-scope 5", () => {
  test("every static scanner among the script tests has a scope: listed in STATIC_TESTS, DESIGN_TESTS or WIRE_STATIC_TESTS", (): void => {
    const listed = new Set([
      ...PRODUCTION_STATIC_TESTS,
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

// Regression case: every-app-tested. Every app with tests needs test and type coverage, including the push relay.
const TEST_ROOTS_LIST = /const TEST_ROOTS = \[(?<capture1>[^\]]*)\]/u;
const QUOTED_PATH = /"\.\/(?<capture1>[^"]+)\/"/gu;
describe("check-scope 6", () => {
  test("every-app-tested: each app folder with tests is in the test roots and type-checked", (): void => {
    const check = readFileSync(
      join(LIFE_CODE_DIR, "scripts/gates/check-commands.ts"),
      "utf8"
    );
    const roots = new Set(
      [...(TEST_ROOTS_LIST.exec(check)?.[1] ?? "").matchAll(QUOTED_PATH)].map(
        ([, root = ""]: RegExpExecArray): string => root
      )
    );
    const include = z
      .object({ include: z.array(z.string()) })
      .parse(
        JSON.parse(readFileSync(join(LIFE_CODE_DIR, "tsconfig.json"), "utf8"))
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
  ["baselines", "fallow", "lint", "scrub", "types", "what leaves"].map(
    (name: string): [string, string[]] => [name, [name]]
  )
);
const nonProduction = (files: string[]): Record<string, string[]> =>
  nonProductionStepsOf(NAMED_STEPS, files, {
    baseRef: "abc123",
    isPresent: (f: string): boolean => !f.includes("gone"),
    testStep: (paths: string[]): string[] => ["test", ...paths],
  });

test("non-production-diff-runs-gate-tests: gate code runs lint, types and its tests; prose skips app and debt checks", (): void => {
  // regression case: non-production-diff-runs-gate-tests
  // regression case: what-leaves-every-push
  expect(nonProduction(["docs/operations.md"])).toStrictEqual({
    scrub: ["scrub", "docs/operations.md"],
    "tool tests": ["test", "./scripts/gates/instructions-paths.test.ts"],
  });
  expect(
    Object.keys(nonProduction([".github/ISSUE_TEMPLATE/help.md"])).sort()
  ).toStrictEqual(["scrub"]);
  for (const file of [
    "SECURITY.md",
    "PRIVACYANDSECURITY.md",
    "docs/SECURITY.md",
    "docs/security/what-leaves.md",
  ]) {
    const checks = nonProduction([file]);
    expect(checks["what leaves"]).toStrictEqual(["what leaves"]);
    expect(checks["tool tests"]).toContain(
      "./scripts/gates/instructions-paths.test.ts"
    );
  }
  const gate = nonProduction([
    "scripts/e2e/x.ts",
    "scripts/e2e/gone.ts",
    "tools/close-epic.sh",
  ]);
  expect(Object.keys(gate).sort()).toStrictEqual([
    "gate tests",
    "lint",
    "scrub",
    "tool tests",
    "types",
    "what leaves",
  ]);
  expect(gate.lint).toStrictEqual(["lint"]);
  expect(nonProduction(["scripts/gates/x.ts"]).lint).toStrictEqual(["lint"]);
  expect(gate["gate tests"]).toStrictEqual([
    "test",
    "--changed=abc123",
    "./scripts/",
  ]);
  expect(gate["tool tests"]).toStrictEqual([
    "test",
    "./scripts/doors/close-epic.test.ts",
  ]);
  expect(nonProduction([".fallowrc.json"]).fallow).toStrictEqual(["fallow"]);
  expect(nonProduction(["oxlint.config.ts"]).lint).toStrictEqual(["lint"]);
  expect(nonProduction(["docs/design/a.html"]).test).toStrictEqual([
    "test",
    ...DESIGN_TESTS,
  ]);
  // Vendored skills are upstream text; Life's own are scrubbed.
  expect(nonProduction([".claude/skills/hono/SKILL.md"]).scrub).toBeUndefined();
  expect(
    nonProduction([".claude/skills/life-ui-ux-design/SKILL.md"]).scrub
  ).toStrictEqual(["scrub", ".claude/skills/life-ui-ux-design/SKILL.md"]);
  expect(isVendoredSkill(".claude/skills/score-borrowed/SKILL.md")).toBe(false);
});

test("baselines-run-on-fallow-zones: a change to fallow's zones alone runs the baselines check, as the door does", (): void => {
  const scoped = (files: string[]) =>
    scopedSteps(
      NAMED_STEPS,
      files,
      { changed: false, extra: [], voice: false },
      {
        baseRef: "abc123",
        live: ["baselines"],
        testRoots: [],
        testStep: (paths: string[]): string[] => paths,
        voiceTestStep: (extraArgs: string[]): string[] => extraArgs,
      }
    ).baselines;
  for (const stepOf of [
    (files: string[]) => nonProduction(files).baselines,
    scoped,
  ]) {
    expect(stepOf([".fallowrc.json"])).toStrictEqual(["baselines"]);
    expect(stepOf(["scripts/gates/x.ts"])).toStrictEqual(["baselines"]);
    expect(stepOf(["scripts/gen/fallowrc.ts"])).toBeUndefined();
  }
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
  test("Kit reads the server's enums from their fixture, so only the fixture selects Swift", (): void => {
    const reads = readSwiftTestReads();
    const { targets } = swiftTargetsOf();
    expect(reads).toContain("life/server_enums.json");
    // Life.app's test pins two file names; nothing of Kit's names a server source.
    expect(reads.filter((file) => file.endsWith(".ts"))).toStrictEqual([
      "connector/oauth-store.ts",
      "setup/init.ts",
    ]);
    expect(targets["swift test"]("fixtures/wire/life/server_enums.json")).toBe(
      true
    );
    expect(targets["swift test"]("apps/server/src/core/agent-role.ts")).toBe(
      false
    );
    expect(WIRE_STATIC_TESTS).toContain("./scripts/gates/swift-enums.test.ts");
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
      "scripts/gates/lint-suppressions.json",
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
      "./scripts/gates/heavy-lane-commands.test.ts",
      "./scripts/gates/heavy-lane-push.test.ts",
      "./scripts/gates/heavy-lane-memory.test.ts",
    ]);
  });

  it("spawned-by-path runner scripts select their tests on non-production diffs", (): void => {
    expect(nonProduction(["scripts/gates/check.ts"])["tool tests"]).toContain(
      "./scripts/gates/check-runner-detached.test.ts"
    );
    expect(
      nonProduction(["scripts/gates/check-runner.ts"])["tool tests"]
    ).toContain("./scripts/gates/check-runner-portable.test.ts");
    expect(
      nonProduction(["scripts/gates/note-test-file.ts"])["tool tests"]
    ).toContain("./scripts/gates/run-step.test.ts");
  });
});

describe("check-scope 13", () => {
  test("work-on-code scope mirror follows isProductionFile for tracked and future paths", () => {
    const mirror = z
      .object({
        directToMain: z.array(z.string()),
        production: z.array(z.string()),
        strict: z.array(z.string()),
      })
      .parse(
        JSON.parse(
          readFileSync(join(LIFE_CODE_DIR, ".work-on-code.json"), "utf8")
        )
      );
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
      ...sensitivePaths,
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
      expect(directPath(path), path).toBe(
        isMatch(mirror.directToMain, path) &&
          !isMatch(mirror.strict, path) &&
          !isReleasePath(path)
      );
    }
    expect(
      paths.filter(
        (file) => isStrictReleasePath(file) && !isMatch(mirror.strict, file)
      )
    ).toStrictEqual([]);
    expect(
      isMatch(
        mirror.strict,
        "apps/server/src/memory/needs-owner/answer-submitted-request-validation.ts"
      )
    ).toBe(true);
    const missingApp = mirror.production.filter((p) => p !== "apps/**");
    expect(isMatch(missingApp, "apps/future/new.ts")).toBe(false);
  });
});

const pushGuard = (
  cwd: string,
  base: string,
  ref = "main"
): Promise<number> => {
  const head = gitOut(cwd, ["rev-parse", "HEAD"]);
  return Bun.spawn(
    [process.execPath, join(LIFE_CODE_DIR, "scripts/gates/outgoing.ts")],
    {
      cwd,
      stderr: "pipe",
      stdin: Buffer.from(`HEAD ${head} refs/heads/${ref} ${base}\n`),
    }
  ).exited;
};

const scanner = new Bun.Transpiler({ loader: "ts" });
const checkImports = async (file: string, seen: Set<string>): Promise<void> => {
  if (seen.has(file) || !file.endsWith(".ts")) {
    return;
  }
  seen.add(file);
  const path = join(LIFE_CODE_DIR, file);
  const imports = scanner.scanImports(await Bun.file(path).text());
  await Promise.all(
    imports
      .filter(
        ({ path: name }) => name.startsWith(".") || name.startsWith("@life/")
      )
      .map(
        async ({ path: name }) =>
          await checkImports(
            relative(LIFE_CODE_DIR, await Bun.resolve(name, dirname(path))),
            seen
          )
      )
  );
};

const commitFixture = (cwd: string): string => {
  gitOut(cwd, ["add", "."]);
  gitOut(cwd, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "fixture",
  ]);
  return gitOut(cwd, ["rev-parse", "HEAD"]);
};

const fixtureHistory = async (
  cwd: string
): Promise<{ base: string; docs: string; docsExit: number; added: string }> => {
  gitOut(cwd, ["init", "-q"]);
  await Bun.write(join(cwd, "README.md"), "base");
  const base = commitFixture(cwd);
  await Bun.write(join(cwd, "README.md"), "docs");
  const docs = commitFixture(cwd);
  const docsExit = await pushGuard(cwd, base);
  await Bun.write(join(cwd, ".github/workflows/test.yml"), "test");
  return { base, docs, docsExit, added: commitFixture(cwd) };
};

describe("release-clean-output-and-review", () => {
  it("keeps the publication test and current landing instructions connected", async (): Promise<void> => {
    expect(
      nonProduction(["scripts/doors/publication_test.py"])["tool tests"]
    ).toStrictEqual([
      "test",
      "./scripts/doors/publication-contention.test.ts",
      "./scripts/doors/publication-admission.test.ts",
      "./scripts/doors/publication-interruption.test.ts",
    ]);
    const operations = await Bun.file(
      join(LIFE_CODE_DIR, "CONTRIBUTING.md")
    ).text();
    expect(operations).toContain("tools/merge-pr.sh NUMBER");
    expect(operations).not.toContain("head-of-queue");
  });

  it("runs paired tests for protected files on branch pushes", () => {
    const protectedFiles =
      Object.keys(NON_IMPORT_EDGES).filter(isProductionFile);
    for (const file of protectedFiles) {
      const scope = scopeOf([file]);
      const tests = NON_IMPORT_EDGES[file] ?? [];
      for (const paired of tests) {
        expect(scope?.extra ?? tests, file).toContain(paired);
      }
    }
  });

  it("local imports of merge and signing entry points stay reviewed", async (): Promise<void> => {
    const seen = new Set<string>();
    await checkImports("scripts/doors/merge-pr.ts", seen);
    await checkImports("scripts/release/release.ts", seen);
    await checkImports("scripts/packaging/app.ts", seen);
    await checkImports("scripts/packaging/windows.ts", seen);
    expect(
      [...seen].filter((file) =>
        file.startsWith("scripts/")
          ? !isReleasePath(file)
          : !isProductionFile(file)
      )
    ).toStrictEqual([]);
    for (const file of [
      "scripts/doors/promotion-steps.ts",
      "scripts/doors/promotion-candidate-hunks.ts",
      "scripts/doors/promotion-repair-report.ts",
      "scripts/shared/diff-hunks.ts",
    ]) {
      expect(isStrictReleasePath(file), file).toBe(true);
      expect(isProductionFile(file), file).toBe(true);
    }
  });

  it("checks outgoing main history including intermediate edits and moves", async (): Promise<void> => {
    using dir = testWorkspace();
    const history = await fixtureHistory(dir.path);
    expect(history.docsExit).toBe(1);
    expect(await pushGuard(dir.path, history.base)).toBe(1);
    expect(await pushGuard(dir.path, history.base, "topic")).toBe(0);
    gitOut(dir.path, ["mv", ".github/workflows/test.yml", "test.yml"]);
    commitFixture(dir.path);
    expect(await pushGuard(dir.path, history.added)).toBe(1);
    expect(await pushGuard(dir.path, history.docs)).toBe(1);
    expect(await pushGuard(dir.path, "missing")).toBe(1);
  });
});
