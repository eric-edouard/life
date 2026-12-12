// What `bun run check` runs for a branch's diff (docs/operations.md, "The check"): a push runs Bun's import-graph
// selection (`bun test --changed=<base>`) plus the small table of non-import edges below; a landing runs everything.

import staticTests from "./static-tests.json" with { type: "json" };

const BRAND_FILE = /^assets\/brand\/.+\.(?<capture1>css|svg|png|jpe?g|webp)$/u;
const CODE_FILE = /\.(?:tsx?|jsx?|mjs|cjs|json)$/u;
// The voice server imports the push relay's wire, so a push-relay change runs voice's tests too.
const VOICE_TS = /^(?:apps\/(?:voice-server|push-relay)|packages\/voice-db)\//u;
const PRODUCTION_ASSET = /^assets\/(?:fonts|icon|marks)\//u;
const PRODUCTION_BUILD_SCRIPT =
  /^scripts\/packaging\/(?:app|bundled-tools|helper|windows)\.ts$/u;
const PRODUCTION_ROOT_FILE =
  /^(?:package\.json|bun\.lock|tsconfig\.json|bunfig\.toml)$/u;
const FULL_SUITE =
  /^(?:prompts\/|patches\/|(?:package\.json|bun\.lock|tsconfig\.json|bunfig\.toml)$)/u;

const KEY_FLOW_PROOFS = [
  "./scripts/e2e/e2e-key-flows.test.ts",
  "./scripts/gates/instructions-paths.test.ts",
];

/** The phone, the Mac helper and Life.app's Swift sources. */
export const SWIFT_DIR = /^apps\/(?:mac|ios|voice-quiet)\//u;

/** Files Swift reads from the server (wire fixtures and OpenAPI schema). */
export const isSwiftWire = (f: string) =>
  f.startsWith("fixtures/") || f === "apps/voice-server/openapi.json";

/** Whether a path is Swift source or a file Swift reads from the server. */
export const isSwiftFile = (f: string) => SWIFT_DIR.test(f) || isSwiftWire(f);

/** The design lane (owner's ruling, 30 Nov): the designs, the brand's tokens and images. Not the designs app's code. */
export const isDesignFile = (f: string) =>
  f.startsWith("docs/design/") || BRAND_FILE.test(f);

/**
 * Strict production code: shipped apps (not the dev-only designs viewer), runtime prompts and assets, patches,
 * dependency/compiler config, and the packaging scripts that build Life.app / life.exe.
 */
export const isProductionFile = (f: string) =>
  (f.startsWith("apps/") && !f.startsWith("apps/design/")) ||
  f.startsWith("packages/") ||
  f.startsWith("fixtures/") ||
  f.startsWith("prompts/") ||
  f.startsWith("patches/") ||
  PRODUCTION_ASSET.test(f) ||
  PRODUCTION_ROOT_FILE.test(f) ||
  PRODUCTION_BUILD_SCRIPT.test(f);

/**
 * Whether a diff touches no strict production code (owner's ruling, 10 Dec 2026: workflows, merging, gating, agent
 * rules/prompts/skills, hooks, tools, docs, designs, lint configs, dev/gating scripts — skips checks, debt review and
 * PRs, clear to push directly to main).
 */
export const isNonProductionOnly = (files: string[]) =>
  files.length > 0 && !files.some(isProductionFile);

/** The phone app and its Kit: a push touching them compiles the app even before landing (main broke twice, #2539). */
export const isPhoneFile = (f: string) => f.startsWith("apps/ios/");

/** Life's own skills; the rest of `.claude/skills/` is vendored upstream text, never scrubbed. */
export const OWN_SKILLS = ["life-design", "score-borrowed"];
export const isVendoredSkill = (f: string) =>
  f.startsWith(".claude/skills/") &&
  !OWN_SKILLS.some((skill) => f.startsWith(`.claude/skills/${skill}/`));

/** The gates' own code: a diff here runs biome, types and the gate tests. */
const TS = /\.tsx?$/u;
// The Python the check compiles: the identity service.
const PYTHON_APPS = /^apps\/voice-identity\//u;
const LINTABLE = /\.(?:tsx?|json)$/u;
const GATE_CODE = /^(?:scripts\/|tools\/|\.githooks\/)/u;
const SWIFT_GATE_CONFIG =
  /^(?:rules\/swift\/|sgconfig\.yml$|\.swiftlint\.yml$|\.swift-format$|\.periphery\.yml$)/u;

/** Non-import edges: tools, hooks, and spawned-by-path runner scripts paired with the tests that run them. */
export const NON_IMPORT_EDGES: Record<string, string[]> = {
  ".githooks/pre-commit": ["./scripts/gates/pre-commit.test.ts"],
  ".githooks/pre-push": ["./scripts/doors/merge-trace.test.ts"],
  "scripts/gates/check-outcome.ts": [
    "./scripts/gates/check-outcomes.test.ts",
    "./scripts/gates/check-runner.test.ts",
  ],
  "scripts/gates/check-runner.ts": [
    "./scripts/gates/check-outcomes.test.ts",
    "./scripts/gates/check-runner.test.ts",
  ],
  "scripts/gates/check.ts": [
    "./scripts/gates/check-outcomes.test.ts",
    "./scripts/gates/check-runner.test.ts",
    "./scripts/gates/check-scope.test.ts",
    "./scripts/gates/workspace-types.test.ts",
  ],
  "scripts/gates/flaky-tests.ts": ["./scripts/gates/slow-tests.test.ts"],
  "scripts/gates/heavy-lane.ts": ["./scripts/gates/heavy-lane-script.test.ts"],
  "scripts/gates/note-test-file.ts": ["./scripts/gates/run-step.test.ts"],
  "scripts/gates/run-step.ts": [
    "./scripts/gates/check-outcomes.test.ts",
    "./scripts/gates/check-runner.test.ts",
    "./scripts/gates/run-step.test.ts",
  ],
  "scripts/gates/slow-tests.ts": [
    "./scripts/gates/check-outcomes.test.ts",
    "./scripts/gates/check-runner.test.ts",
    "./scripts/gates/slow-tests.test.ts",
  ],
  "scripts/gates/ts-static.ts": ["./scripts/gates/ts-static.test.ts"],
  "tools/build-and-swap.sh": ["./scripts/release/build-and-swap.test.ts"],
  "tools/close-epic.sh": ["./scripts/doors/close-epic.test.ts"],
  "tools/heavy.sh": [
    "./scripts/gates/heavy-lane-locks.test.ts",
    "./scripts/gates/heavy-lane-priority.test.ts",
    "./scripts/gates/heavy-lane-script.test.ts",
    "./scripts/gates/heavy-lane-wait.test.ts",
    "./scripts/gates/heavy-lane-slots.test.ts",
    "./scripts/gates/heavy-lane-routing.test.ts",
    "./scripts/gates/heavy-lane-memory.test.ts",
  ],
  "tools/memory-guard.sh": ["./scripts/gates/memory-guard.test.ts"],
  "tools/merge-pr.sh": [
    "./scripts/doors/merge-pr.test.ts",
    "./scripts/gates/door-hardening-evidence.test.ts",
    "./scripts/gates/door-hardening-retirement.test.ts",
    "./scripts/gates/door-hardening-base.test.ts",
    "./scripts/gates/door-hardening-moved-base.test.ts",
    "./scripts/gates/door-hardening-trailer.test.ts",
    "./scripts/gates/door-hardening-rebase.test.ts",
    "./scripts/gates/door-hardening-whole-check.test.ts",
  ],
  "tools/relay-rollback.sh": ["./scripts/release/relay-rollback.test.ts"],
  "tools/release-main.sh": [
    "./scripts/release/release-eligibility.test.ts",
    "./scripts/release/release-recovery.test.ts",
    "./scripts/release/release-targets.test.ts",
  ],
  "tools/release-targets.zsh": ["./scripts/release/release-targets.test.ts"],
  "tools/swap-life.sh": ["./scripts/release/swap-life.test.ts"],
  "tools/swap-wait.sql": ["./scripts/release/swap-wait.test.ts"],
  // Read only: what it shows is checked by the script paths it names existing.
  "tools/sweep.sh": [
    "./scripts/gates/script-folders.test.ts",
    "./scripts/doors/sweep-closures.test.ts",
  ],
};

/**
 * What a non-production diff runs (owner's ruling, 10 Dec 2026: no heavy lane, no code checks of the apps): the scrub
 * on its files (vendored skills aside), `what leaves` and `baselines` always; for gate code (scripts, tools, hooks)
 * biome on its files, types, the gate tests its diff reaches and its tools' tests; `fallow` for `.fallowrc.json`,
 * biome over the repo for `biome.json`; the design tests for designs and brand tokens. Pure.
 */
const nonProductionEdgesOf = (
  files: string[],
  hasSwiftConfig: boolean
): string[] => [
  ...new Set([
    ...files.flatMap((f: string): string[] => NON_IMPORT_EDGES[f] ?? []),
    ...(hasSwiftConfig ? ["./scripts/gates/swift-gates.test.ts"] : []),
  ]),
];

export const nonProductionStepsOf = (
  steps: Record<string, string[]>,
  files: string[],
  {
    baseRef,
    isPresent,
    testStep,
  }: {
    baseRef: string;
    isPresent: (f: string) => boolean;
    testStep: (paths: string[]) => string[];
  }
) => {
  const present = files.filter(isPresent);
  const scrubbed = present.filter((f) => !isVendoredSkill(f));
  const gate = files.filter((f) => GATE_CODE.test(f));
  const lintable = files.filter((f) => GATE_CODE.test(f) && LINTABLE.test(f));
  const hasSwiftConfig = files.some((f) => SWIFT_GATE_CONFIG.test(f));
  const edges = nonProductionEdgesOf(files, hasSwiftConfig);
  const { biome = [], scrub = [] } = steps;
  const kept: Record<string, string[] | false | undefined> = {
    baselines: steps.baselines,
    biome: files.some(
      (f) =>
        f === "biome.json" ||
        f.startsWith("rules/biome/") ||
        f.startsWith("scripts/gates/") ||
        f.includes("biome-baseline")
    )
      ? biome
      : lintable.length > 0 && [...biome, ...lintable],
    fallow:
      files.some(
        (f) =>
          f === ".fallowrc.json" ||
          f.startsWith("rules/fallow/") ||
          f.includes("fallow-baseline") ||
          f.includes("fallow-policy-baseline")
      ) && steps.fallow,
    dupes:
      files.some(
        (f) => f === ".fallowrc.json" || f.includes("fallow-dupes-baseline")
      ) && steps.dupes,
    "gate tests":
      gate.some((f) => f.startsWith("scripts/")) &&
      testStep([`--changed=${baseRef}`, "./scripts/"]),
    // The scrub's command without its whole-tree pathspecs, on this diff's files.
    scrub: scrubbed.length > 0 && [...scrub.slice(0, 2), ...scrubbed],
    sg: hasSwiftConfig && steps.sg,
    swiftlint: hasSwiftConfig && steps.swiftlint,
    test:
      files.some(
        (f: string): boolean => isDesignFile(f) || f.startsWith("apps/design/")
      ) && testStep(DESIGN_TESTS),
    "tool tests": edges.length > 0 && testStep(edges),
    types: gate.some((f) => TS.test(f)) && steps.types,
    "what leaves": steps["what leaves"],
  };
  return Object.fromEntries(
    Object.entries(kept).filter((e): e is [string, string[]] => !!e[1])
  );
};

// An import or re-export statement, however many lines it spans.
const IMPORT_STATEMENT =
  /^(?:import|export)\b[^;]*?\bfrom\s*["'][^"']*["'];?|^import\s*["'][^"']*["'];?/gmsu;

/**
 * Whether a renamed test file only moved (git's similarity at 90 or more, or nothing but its import lines changed): a
 * landing runs it once, not as an edited file's 3 times (W1-MOVE renames hundreds). Pure.
 */
export const isPureMoveOf = (
  similarity: number,
  before: string,
  after: string
) =>
  similarity >= 90 ||
  before.replace(IMPORT_STATEMENT, "").replace(/^\s*\n/gmu, "") ===
    after.replace(IMPORT_STATEMENT, "").replace(/^\s*\n/gmu, "");

/** `git diff -M --name-status`'s renames: `[similarity, from, to]`. Pure. */
export const renamesOf = (nameStatus: string) =>
  nameStatus
    .split("\n")
    .map((line) => line.split("\t"))
    .filter(([status]) => status?.startsWith("R"))
    .map(([status = "R0", from = "", to = ""]) => ({
      from,
      similarity: Number(status.slice(1)),
      to,
    }));

/** The design checks' tests. */
export const DESIGN_TESTS = [
  "./apps/design/",
  "./scripts/gates/design-brief.test.ts",
  "./scripts/gates/design-decisions.test.ts",
  "./scripts/gates/marks.test.ts",
  "./scripts/gates/ui-copy.test.ts",
  "./scripts/gates/brand.test.ts",
  "./scripts/gates/retiring.test.ts",
];

/** Gates every code push runs: fast whole-repo static scanners and the query-plan fixtures. */
export const STATIC_TESTS: string[] = [...staticTests, ...KEY_FLOW_PROOFS];

export const WIRE_STATIC_TESTS = [
  "./scripts/gates/tool-names.test.ts",
  "./scripts/gates/retiring.test.ts",
  "./scripts/gates/wire-fixtures.test.ts",
  "./scripts/gates/swift-ref-kinds.test.ts",
];

/** The connector's static gates, run beside `STATIC_TESTS` on a production change. */
export const CONNECTOR_STATIC_TESTS = [
  "./scripts/gates/tool-files.test.ts",
  "./scripts/gates/write-list-doc.test.ts",
  "./scripts/gates/plugin-boundary.test.ts",
];

export interface TestScope {
  /** Run `bun test --changed=<base>` over the main TS test roots. */
  changed: boolean;
  /** Non-import edge tests that must run unconditionally for this diff. */
  extra: string[];
  /** Run `bun test --changed=<base>` over the voice TS test roots. */
  voice: boolean;
}

const scopeOfFile = (f: string): TestScope | null => {
  if (FULL_SUITE.test(f)) {
    return null;
  }
  if (isDesignFile(f)) {
    return { changed: false, extra: DESIGN_TESTS, voice: false };
  }
  if (!isProductionFile(f)) {
    return { changed: false, extra: [], voice: false };
  }
  if (f.startsWith("assets/marks/")) {
    return {
      changed: false,
      extra: ["./scripts/gates/marks.test.ts"],
      voice: false,
    };
  }
  if (isSwiftWire(f)) {
    return { changed: false, extra: WIRE_STATIC_TESTS, voice: true };
  }
  if (SWIFT_DIR.test(f)) {
    return { changed: false, extra: ["./scripts/"], voice: false };
  }
  if (VOICE_TS.test(f)) {
    return { changed: true, extra: PRODUCTION_STATIC_TESTS, voice: true };
  }
  const changed = CODE_FILE.test(f);
  return {
    changed,
    extra: PRODUCTION_STATIC_TESTS,
    voice: changed && f.startsWith("apps/server/src/core/"),
  };
};

/**
 * The test scope a branch's changed files need, or null for the whole suite (prompts, root config, patches).
 */
export const scopeOf = (changed: string[]): TestScope | null => {
  const extra = new Set<string>();
  let useChanged = false;
  let voice = false;
  for (const f of changed) {
    const one = scopeOfFile(f);
    if (!one) {
      return null;
    }
    useChanged ||= one.changed;
    voice ||= one.voice;
    for (const t of one.extra) {
      extra.add(t);
    }
  }
  return { changed: useChanged, extra: [...extra], voice };
};

/**
 * The steps a run scoped to `files` keeps of the whole check's `steps`: affected TS tests via `--changed=<baseRef>`,
 * non-import edge tests (`scope.extra`), biome on both sides of moves and deletions, types and fallow when TypeScript changed,
 * and the `live` steps (reading the owner's data outside the tree) unless only non-production files changed (scrub
 * only, plus design tests when designs or brand tokens changed). The rest runs at landing.
 */
export const scopedSteps = (
  steps: Record<string, string[]>,
  files: string[],
  scope: TestScope,
  {
    baseRef,
    live,
    testRoots,
    testStep,
    voiceTestStep,
  }: {
    baseRef: string;
    live: string[];
    testRoots: string[];
    testStep: (paths: string[], mode?: "isolated" | "static") => string[];
    voiceTestStep: (extraArgs: string[]) => string[];
  }
) => {
  const nonProductionOnly = isNonProductionOnly(files);
  const hasDesign = files.some(isDesignFile);
  const code = files.filter((f) => TS.test(f));
  const { biome = [] } = steps;
  const kept: Record<string, string[] | false | undefined> = {
    baselines: steps.baselines,
    biome: files.length > 0 && [...biome, ...files],
    "design types":
      code.some((f) => f.startsWith("apps/design/")) && steps["design types"],
    fallow: code.length > 0 && steps.fallow,
    dupes: code.length > 0 && steps.dupes,
    "identity test":
      files.some((f) => f.startsWith("apps/voice-identity/")) &&
      steps["identity test"],
    openapi:
      files.some((f) => f.startsWith("apps/voice-server/")) && steps.openapi,
    "py compile": files.some((f) => PYTHON_APPS.test(f)) && steps["py compile"],
    // Run whole-repo static tests in a bounded parallel pool beside the affected suite (SpawnSyncEventLoop is guarded
    // in `note-test-file.ts`, #1650).
    "static tests":
      scope.changed &&
      scope.extra.length > 0 &&
      testStep(scope.extra, "static"),
    test: scope.changed
      ? testStep([`--changed=${baseRef}`, ...testRoots])
      : scope.extra.length > 0 && testStep(scope.extra),
    types: code.some((f) => !f.startsWith("apps/design/")) && steps.types,
    "voice test": scope.voice && voiceTestStep([`--changed=${baseRef}`]),
    "what leaves": steps["what leaves"],
  };
  for (const name of live) {
    kept[name] = steps[name];
  }
  return Object.fromEntries(
    Object.entries(kept).filter(
      (e): e is [string, string[]] =>
        !!e[1] &&
        (!nonProductionOnly ||
          ["baselines", "scrub", "what leaves"].includes(e[0]) ||
          (hasDesign && e[0] === "test"))
    )
  );
};

const CHECK_INFRASTRUCTURE_TEST =
  /(?:^|\/)scripts\/gates\/(?:door-hardening|heavy-lane)[^/]*\.test\.ts$/u;
const CHECK_INFRASTRUCTURE_INPUT =
  /^(?:scripts\/doors\/|scripts\/gates\/(?:door-hardening|heavy-lane|check\.ts|check-scope\.ts)|tools\/(?:merge-pr|close-epic|heavy)\.sh)/u;
const DESIGN_INPUT =
  /^(?:apps\/design\/|scripts\/gates\/(?:check\.ts|check-scope\.ts|design-system))/u;

/** Input-scoped development suites; --full retains every test root. */
export const isCheckInfrastructureTest = (file: string): boolean =>
  CHECK_INFRASTRUCTURE_TEST.test(file);
export const testRootsOf = async (
  roots: string[],
  files: string[] | null
): Promise<string[]> => {
  const hasInfrastructure =
    files === null ||
    files.some((file: string): boolean =>
      CHECK_INFRASTRUCTURE_INPUT.test(file)
    );
  const hasDesign =
    files === null ||
    files.some(
      (file: string): boolean => isDesignFile(file) || DESIGN_INPUT.test(file)
    );
  const scripts = hasInfrastructure
    ? []
    : await Array.fromAsync(new Bun.Glob("scripts/**/*.test.{ts,tsx}").scan());
  return roots.flatMap((root: string): string[] => {
    if (root === "./apps/design/" && !hasDesign) {
      return [];
    }
    if (root === "./scripts/" && !hasInfrastructure) {
      return scripts
        .filter((file: string): boolean => !isCheckInfrastructureTest(file))
        .map((file: string): string => `./${file}`);
    }
    return [root];
  });
};

/** Every static gate a production change runs. */
export const PRODUCTION_STATIC_TESTS = [
  ...STATIC_TESTS,
  ...CONNECTOR_STATIC_TESTS,
];
