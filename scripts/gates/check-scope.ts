// What `bun run check` runs for a branch's diff (docs/operations.md, "The check"): a push runs Bun's import-graph
// selection (`bun test --changed=<base>`) plus the small table of non-import edges below; a landing runs everything.

const BRAND_FILE = /^assets\/brand\/.+\.(?<capture1>css|svg|png|jpe?g|webp)$/u;
const CODE_FILE = /\.(?:tsx?|jsx?|mjs|cjs|json)$/u;
// The voice server imports the push relay's wire, so a push-relay change runs voice's tests too.
const VOICE_TS =
  /^(?:apps\/(?:voice-server|push-relay)|packages\/voice-db|scripts\/bench\/stt-bench)\//u;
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
  f.startsWith("scripts/bench/stt-bench/") ||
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
// The Python the check compiles: the identity service and the speech bench's runners.
const PYTHON_APPS = /^(?:apps\/voice-identity|scripts\/bench\/stt-bench)\//u;
const LINTABLE = /\.(?:tsx?|json)$/u;
const GATE_CODE = /^(?:scripts\/|tools\/|\.githooks\/)/u;
const SWIFT_GATE_CONFIG =
  /^(?:rules\/swift\/|sgconfig\.yml$|\.swiftlint\.yml$|\.swift-format$|\.periphery\.yml$)/u;

/** Non-import edges: each tool or hook and the test that runs it (no import links them). */
export const NON_IMPORT_EDGES: Record<string, string[]> = {
  ".githooks/pre-commit": ["./scripts/gates/pre-commit.test.ts"],
  ".githooks/pre-push": ["./scripts/doors/merge-trace.test.ts"],
  "tools/build-and-swap.sh": ["./scripts/release/build-and-swap.test.ts"],
  "tools/close-epic.sh": ["./scripts/doors/close-epic.test.ts"],
  "tools/heavy.sh": [
    "./scripts/gates/heavy-lane.test.ts",
    "./scripts/gates/heavy-lane-slots.test.ts",
  ],
  "tools/memory-guard.sh": ["./scripts/gates/memory-guard.test.ts"],
  "tools/merge-pr.sh": [
    "./scripts/doors/merge-pr.test.ts",
    "./scripts/gates/door-hardening.test.ts",
    "./scripts/gates/door-hardening-base.test.ts",
    "./scripts/gates/door-hardening-merge.test.ts",
    "./scripts/gates/door-hardening-rebase.test.ts",
    "./scripts/gates/door-hardening-whole-check.test.ts",
  ],
  "tools/relay-rollback.sh": ["./scripts/release/relay-rollback.test.ts"],
  "tools/release-main.sh": [
    "./scripts/release/release-main.test.ts",
    "./scripts/release/release-targets.test.ts",
  ],
  "tools/release-targets.zsh": ["./scripts/release/release-targets.test.ts"],
  "tools/swap-life.sh": ["./scripts/release/swap-life.test.ts"],
  "tools/swap-wait.sql": ["./scripts/release/swap-wait.test.ts"],
  // Read only: what it shows is checked by the script paths it names existing.
  "tools/sweep.sh": ["./scripts/gates/script-folders.test.ts"],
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
export const STATIC_TESTS = [
  "./scripts/gates/bounded-caches.test.ts",
  "./scripts/gates/setup-pages.test.ts",
  "./scripts/gates/swift-toolchain.test.ts",
  "./scripts/gates/phone-views-render.test.ts",
  "./scripts/gates/settings-complete.test.ts",
  "./scripts/gates/whole-reads.test.ts",
  "./scripts/gates/query-plans.test.ts",
  "./scripts/gates/zones-and-cycles.test.ts",
  "./scripts/gates/migrations.test.ts",
  "./scripts/gates/source-query-plans.test.ts",
  "./scripts/gates/copier-tests.test.ts",
  "./apps/server/src/desk/store/desk-query-plans.test.ts",
  "./scripts/gates/imports.test.ts",
  "./scripts/gates/relay-wire.test.ts",
  "./scripts/gen/prompts-doc.test.ts",
  "./scripts/gates/prompts-in-code.test.ts",
  "./scripts/gates/real-time-in-tests.test.ts",
  "./scripts/gates/retiring.test.ts",
  "./scripts/gates/source-names.test.ts",
  "./scripts/gates/names.test.ts",
  "./scripts/gates/tool-names.test.ts",
  "./scripts/gates/plugin-release.test.ts",
  "./scripts/gates/processing-steps.test.ts",
  "./scripts/gates/cli-commands.test.ts",
  "./scripts/gates/script-helpers.test.ts",
  "./scripts/gates/test-only-exports.test.ts",
  "./scripts/gates/surfaces.test.ts",
  "./scripts/gates/door-policy.test.ts",
  "./scripts/evals/prompt-versions.test.ts",
  "./scripts/gates/provider-imports.test.ts",
  "./scripts/gates/design-system.test.ts",
  "./scripts/gates/sqlite-assertions.test.ts",
  "./scripts/gates/shared-helpers.test.ts",
  "./scripts/gates/layer-homes.test.ts",
  "./scripts/gates/behaviour-baseline.test.ts",
  "./scripts/gates/exemptions.test.ts",
  "./scripts/gates/script-folders.test.ts",
  "./scripts/gates/baselines.test.ts",
  "./scripts/e2e/demo.test.ts",
  "./scripts/gates/thread-covers.test.ts",
  "./scripts/gates/ask-coverage.test.ts",
  "./scripts/gates/check-scope.test.ts",
  "./scripts/evals/question-cases.test.ts",
  "./scripts/gates/e2e-asks.test.ts",
  "./scripts/evals/matter-eval.test.ts",
  "./scripts/gates/answer-taps.test.ts",
  "./scripts/gates/catalog-gallery.test.ts",
  "./scripts/gates/voice-zones.test.ts",
  "./scripts/gates/push-categories.test.ts",
  "./scripts/gates/line-caps.test.ts",
  "./scripts/gates/inline-regression-cases.test.ts",
  "./scripts/release/swap-wait.test.ts",
  "./scripts/gates/projection-engines.test.ts",
  "./scripts/gates/refusal-carriers.test.ts",
  "./scripts/gates/memory-folds.test.ts",
  "./scripts/gates/memory-index-work.test.ts",
  "./scripts/gates/memory-writers.test.ts",
  "./scripts/gates/derived-stores.test.ts",
  "./scripts/gates/night-cursors.test.ts",
  "./scripts/gates/model-stage-reruns.test.ts",
];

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
 * non-import edge tests (`scope.extra`), biome on changed files still there, types and fallow when TypeScript changed,
 * and the `live` steps (reading the owner's data outside the tree) unless only non-production files changed (scrub
 * only, plus design tests when designs or brand tokens changed). The rest runs at landing.
 */
export const scopedSteps = (
  steps: Record<string, string[]>,
  files: string[],
  scope: TestScope,
  {
    baseRef,
    isPresent,
    live,
    testRoots,
    testStep,
    voiceTestStep,
  }: {
    baseRef: string;
    isPresent: (f: string) => boolean;
    live: string[];
    testRoots: string[];
    testStep: (paths: string[]) => string[];
    voiceTestStep: (extraArgs: string[]) => string[];
  }
) => {
  const nonProductionOnly = isNonProductionOnly(files);
  const hasDesign = files.some(isDesignFile);
  const code = files.filter((f) => TS.test(f));
  const present = files.filter(isPresent);
  const { biome = [] } = steps;
  const kept: Record<string, string[] | false | undefined> = {
    baselines: steps.baselines,
    biome: present.length > 0 && [...biome, ...present],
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
    "static tests":
      scope.changed && scope.extra.length > 0 && testStep(scope.extra),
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

STATIC_TESTS.push("./scripts/gates/swift-enums.test.ts");

STATIC_TESTS.push(...KEY_FLOW_PROOFS);

/** Every static gate a production change runs. */
export const PRODUCTION_STATIC_TESTS = [
  ...STATIC_TESTS,
  ...CONNECTOR_STATIC_TESTS,
];
