// Affected publication checks combine Bun import selection and non-import edges.
import { existsSync } from "node:fs";

import { git } from "@life/server/src/core/git";

import staticTests from "./static-tests.json" with { type: "json" };

/** Include both sides of renames and preserve unusual paths in every check selector. */
export const readChangedPaths = (
  cwd: string,
  base: string,
  head?: string
): string[] => {
  const diff = git(cwd, [
    "diff",
    "--no-renames",
    "--name-only",
    "-z",
    base,
    ...(head === undefined ? [] : [head]),
    "--",
  ]);
  if (diff.exitCode !== 0) {
    throw new Error(
      `Cannot determine check scope: ${diff.stderr.toString().trim()}`
    );
  }
  return diff.stdout.toString().split("\0").filter(Boolean);
};

/** Where each file moved since `base` came from: its new path to its old one, by git's own rename detection. */
export const readRenames = (
  cwd: string,
  base: string,
  head?: string
): Map<string, string> => {
  const diff = git(cwd, [
    "diff",
    "--find-renames",
    // No cap on candidates: past its default git would silently stop looking.
    "-l0",
    "--diff-filter=R",
    "--name-status",
    "-z",
    base,
    ...(head === undefined ? [] : [head]),
    "--",
  ]);
  if (diff.exitCode !== 0) {
    throw new Error(`Cannot read renames: ${diff.stderr.toString().trim()}`);
  }
  const fields = diff.stdout.toString().split("\0");
  const renames = new Map<string, string>();
  for (let i = 0; i + 2 < fields.length; i += 3) {
    renames.set(fields[i + 2] ?? "", fields[i + 1] ?? "");
  }
  return renames;
};

// App-level contributor instructions are not build inputs.
const APP_GUIDE =
  /^apps\/(?:ios|voice-(?:server|identity))\/(?:AGENTS|CLAUDE)\.md$/u;
const PRIVACY_DOC =
  /^(?:(?:docs\/|PRIVACYAND)?SECURITY\.md|docs\/security\/[^/]+\.md)$/u;
const INSTRUCTIONS =
  /^(?:AGENTS\.md|CONTRIBUTING\.md|docs\/(?:operations|builders|architecture)\.md)$/u;
const UTILITY =
  /^apps\/server\/src\/core\/(?:clip-words|fold-text|distance|lists)\.ts$/u;
const UNRELATED_STATIC =
  /(?:design-system|catalog-gallery|phone-views|swift-toolchain|check-scope|e2e-key-flows|demo\.test|baselines\.test|zones-and-cycles|voice-zones)/u;
const BRAND_FILE = /^assets\/brand\/.+\.(?<capture1>css|svg|png|jpe?g|webp)$/u;
const CODE_FILE = /\.(?:tsx?|jsx?|mjs|cjs|json)$/u;
// The voice server imports the push relay's wire, so a push-relay change runs voice's tests too.
const VOICE_TS = /^(?:apps\/(?:voice-server|push-relay)|packages\/voice-db)\//u;
const PRODUCTION_ASSET = /^assets\/(?:fonts|icon|marks)\//u;
const RELEASE_FILES = new Set([
  ".githooks/pre-push",
  "tools/merge-pr.sh",
  "tools/push-main.sh",
  "scripts/doors/merge-pr.ts",
  "scripts/doors/static-gate.ts",
  "scripts/doors/static-gate-verdict.ts",
  "scripts/doors/merge-pr-checks.ts",
  "scripts/doors/merge-pr-review.ts",
  "scripts/doors/door-helpers.ts",
  "scripts/doors/merge-trace.ts",
  "scripts/doors/commit-credits.ts",
  "scripts/gates/baselines.ts",
  "scripts/gates/baselines-tables.ts",
  "scripts/gates/check-trees.ts",
  "scripts/gates/exemptions.ts",
  "scripts/gates/retiring.ts",
  "scripts/shared/diff-hunks.ts",
  "scripts/shared/release-markers.ts",
  "scripts/doors/publication.py",
  "scripts/doors/door-measure.ts",
  "scripts/doors/door-measure-checks.ts",
  "scripts/doors/promotion.ts",
  "scripts/doors/promotion-steps.ts",
  "scripts/doors/promotion-io.ts",
  "scripts/doors/promotion-candidate.ts",
  "scripts/doors/promotion-candidate-hunks.ts",
  "scripts/doors/promotion-approval.ts",
  "scripts/doors/promotion-repair.ts",
  "scripts/doors/promotion-repair-report.ts",
  "scripts/doors/promotion-run.ts",
  "scripts/doors/promotion-state.ts",
  "tools/promote.sh",
  "tools/release-main.sh",
  "tools/build-and-swap.sh",
  ".work-on-code.json",
  "scripts/gates/check-scope.ts",
  "scripts/shared/script-cli.ts",
  "scripts/gates/heavy-lane.ts",
  "tools/heavy.sh",
  "tools/memory-guard.sh",
  "scripts/gates/check.ts",
  "scripts/gates/check-commands.ts",
  "scripts/gates/hosted-check.ts",
  "scripts/gates/hosted-failures.ts",
  "scripts/gates/findings-baseline.ts",
  "scripts/gates/check-interruption.ts",
  "scripts/gates/check-runner.ts",
  "scripts/gates/scrub-check.ts",
  "scripts/gates/check-swift-targets.ts",
  "scripts/gates/swift-check-steps.ts",
  "scripts/gates/outgoing.ts",
  // The L's MARK_SCALE (read from tokens.css), which the app package draws its mark at (`scripts/packaging/app.ts`).
  "scripts/gen/life-l.ts",
]);
export const isReleasePath = (file: string): boolean =>
  RELEASE_FILES.has(file) ||
  file.startsWith(".github/workflows/") ||
  file.startsWith(".github/actions/") ||
  file.startsWith("scripts/release/") ||
  file.startsWith("scripts/packaging/");

/**
 * Positively identified private dev OTA presentation server files: remain production and blocked from direct main
 * pushes (`isReleasePath`), sit outside `strict` for presentation-only fixes (`isStrictReleasePath`), and qualify for
 * base-bound scripts-isolated landings when no other files change.
 */
export const SCRIPTS_ISOLATED_LANDING_FILES: ReadonlySet<string> = new Set([
  "scripts/release/ota-server.ts",
  "scripts/release/ota-server.test.ts",
]);

const PLAN_DOC_FILE = /^plan\/[^/]+\.md$/u;

/** Release paths requiring strict PRs (mirrors `.work-on-code.json` `strict`). */
export const isStrictReleasePath = (file: string): boolean =>
  isReleasePath(file) && !SCRIPTS_ISOLATED_LANDING_FILES.has(file);

/**
 * Whether a landing diff touches ONLY explicitly allowlisted dev OTA server files (plus optional plan docs).
 * Signing, installer, publishing, packaging, gates, shared scripts, apps, packages and unknown scripts return false.
 */
export const isScriptsIsolatedLanding = (files: string[]): boolean =>
  files.some((f: string): boolean => SCRIPTS_ISOLATED_LANDING_FILES.has(f)) &&
  files.every(
    (f: string): boolean =>
      SCRIPTS_ISOLATED_LANDING_FILES.has(f) || PLAN_DOC_FILE.test(f)
  );

const PRODUCTION_ROOT_FILE =
  /^(?:package\.json|bun\.lock|tsconfig\.json|bunfig\.toml)$/u;
const FULL_SUITE =
  /^(?:prompts\/|patches\/|(?:package\.json|bun\.lock|tsconfig\.json|bunfig\.toml)$)/u;

const KEY_FLOW_PROOFS = [
  "./scripts/e2e/e2e-key-flows.test.ts",
  "./scripts/gates/instructions-paths.test.ts",
];

/** The phone's and Life.app's Swift sources. */
export const SWIFT_DIR = /^apps\/(?:mac|ios)\//u;

/** Files Swift reads from the server (wire fixtures and OpenAPI schema). */
export const isSwiftWire = (f: string) =>
  f.startsWith("fixtures/") || f === "apps/voice-server/openapi.json";

/** Whether a path is Swift source or a file Swift reads from the server. */
export const isSwiftFile = (f: string) =>
  (SWIFT_DIR.test(f) && !APP_GUIDE.test(f)) || isSwiftWire(f);

/** The design lane (owner's ruling, 30 Nov): the designs, the brand's tokens and images. Not the designs app's code. */
export const isDesignFile = (f: string) =>
  f.startsWith("docs/design/") || BRAND_FILE.test(f);

/**
 * Strict production code: shipped apps (not the dev-only designs viewer), runtime prompts and assets, patches,
 * dependency/compiler config, and the release path and its review guard.
 */
export const isProductionFile = (f: string) =>
  (f.startsWith("apps/") && !f.startsWith("apps/design/")) ||
  f.startsWith("packages/") ||
  f.startsWith("fixtures/") ||
  f.startsWith("prompts/") ||
  f.startsWith("patches/") ||
  PRODUCTION_ASSET.test(f) ||
  PRODUCTION_ROOT_FILE.test(f) ||
  isReleasePath(f);

// Technical check scope is independent of permission to update main.
export const isNonProductionOnly = (files: string[]) =>
  files.length > 0 &&
  files.every((file) => !isProductionFile(file) || APP_GUIDE.test(file));

/** The phone app and its Kit: a push touching them compiles the app even before landing (main broke twice, #2539). */
export const isPhoneFile = (f: string) =>
  f.startsWith("apps/ios/") && !APP_GUIDE.test(f);

/** Life's own skills; the rest of `.claude/skills/` is vendored upstream text, never scrubbed. */
export const OWN_SKILLS = ["life-ui-ux-design", "score-borrowed"];
export const isVendoredSkill = (f: string) =>
  f.startsWith(".claude/skills/") &&
  !OWN_SKILLS.some((skill) => f.startsWith(`.claude/skills/${skill}/`));

/** The gates' own code: a diff here runs lint, types and the gate tests. */
const TS = /\.tsx?$/u;
const LINTABLE = /\.(?:tsx?|json)$/u;
const GATE_CODE = /^(?:scripts\/|tools\/|\.githooks\/)/u;
const SWIFT_GATE_CONFIG =
  /^(?:rules\/swift\/|sgconfig\.yml$|\.swiftlint\.yml$|\.swift-format$|\.periphery\.yml$)/u;

const publicationTests = [
  "./scripts/doors/publication-contention.test.ts",
  "./scripts/doors/publication-admission.test.ts",
  "./scripts/doors/publication-interruption.test.ts",
];
const runnerTests = [
  "./scripts/gates/check-logger-scrub.test.ts",
  "./scripts/gates/check-logger-lint.test.ts",
  "./scripts/gates/check-logger-multiword.test.ts",
  "./scripts/gates/check-logger-availability.test.ts",
  "./scripts/gates/check-runner-detached.test.ts",
  "./scripts/gates/check-runner-slow.test.ts",
  "./scripts/gates/check-runner-sibling.test.ts",
  "./scripts/gates/check-runner-portable.test.ts",
  "./scripts/gates/check-runner-queue.test.ts",
  "./scripts/gates/check-runner-requeue-branch.test.ts",
  "./scripts/gates/check-runner-requeue-landing.test.ts",
];
/** Non-import edges: tools, hooks, and spawned-by-path runner scripts paired with the tests that run them. */
export const NON_IMPORT_EDGES: Record<string, string[]> = {
  ".githooks/pre-commit": ["./scripts/gates/pre-commit.test.ts"],
  ".githooks/pre-push": ["./scripts/doors/merge-trace.test.ts"],
  "scripts/gates/check-outcome.ts": [...runnerTests],
  "scripts/gates/check-runner.ts": [...runnerTests],
  "scripts/gates/outgoing.ts": [...publicationTests],
  "scripts/gates/check-commands.ts": [
    ...runnerTests,
    "./scripts/gates/check-scope.test.ts",
    "./scripts/gates/workspace-types.test.ts",
  ],
  "scripts/gates/check.ts": [
    ...runnerTests,
    "./scripts/gates/check-scope.test.ts",
    "./scripts/gates/workspace-types.test.ts",
  ],
  "scripts/gates/flaky-tests.ts": ["./scripts/gates/slow-tests.test.ts"],
  "scripts/gates/heavy-lane.ts": ["./scripts/gates/heavy-lane-script.test.ts"],
  "scripts/gates/note-test-file.ts": ["./scripts/gates/run-step.test.ts"],
  "scripts/gates/run-step.ts": [
    ...runnerTests,
    "./scripts/gates/run-step.test.ts",
  ],
  "scripts/gates/slow-tests.ts": [
    ...runnerTests,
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
    "./scripts/gates/heavy-lane-commands.test.ts",
    "./scripts/gates/heavy-lane-push.test.ts",
    "./scripts/gates/heavy-lane-memory.test.ts",
  ],
  "tools/heavy-guard.pl": ["./scripts/gates/heavy-guard.test.ts"],
  "tools/memory-guard.sh": ["./scripts/gates/memory-guard.test.ts"],
  "scripts/doors/publication_test.py": publicationTests,
  "scripts/doors/publication.py": publicationTests,
  "scripts/doors/door-measure.ts": ["./scripts/doors/door-measure.test.ts"],
  "scripts/doors/door-measure-checks.ts": [
    "./scripts/doors/door-measure.test.ts",
  ],
  "tools/push-main.sh": publicationTests,
  "tools/merge-pr.sh": [
    ...publicationTests,
    "./scripts/doors/merge-pr.test.ts",
    "./scripts/gates/door-hardening-evidence.test.ts",
    "./scripts/gates/door-hardening-retirement.test.ts",
    "./scripts/gates/door-hardening-base.test.ts",
    "./scripts/gates/door-hardening-moved-base.test.ts",
    "./scripts/gates/door-hardening-authorization.test.ts",
    "./scripts/gates/door-hardening-verification.test.ts",
    "./scripts/gates/door-hardening-rebase.test.ts",
    "./scripts/gates/door-ota-base.test.ts",
    "./scripts/gates/door-ota-scope.test.ts",
    "./scripts/gates/door-hardening-whole-check.test.ts",
  ],
  "tools/relay-rollback.sh": ["./scripts/release/relay-rollback.test.ts"],
  "tools/promote.sh": ["./scripts/doors/promotion-rehearsal.test.ts"],
  "tools/release-main.sh": [
    "./scripts/release/release-eligibility.test.ts",
    "./scripts/release/release-mac-feed.test.ts",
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

// Ordinary prose gets a scrub. Add a document check only where it reads the changed file.
const nonProductionEdgesOf = (
  files: string[],
  hasSwiftConfig: boolean
): string[] => [
  ...new Set([
    ...(files.some(
      (f) => INSTRUCTIONS.test(f) || APP_GUIDE.test(f) || PRIVACY_DOC.test(f)
    )
      ? ["./scripts/gates/instructions-paths.test.ts"]
      : []),
    ...files.flatMap((f: string): string[] => NON_IMPORT_EDGES[f] ?? []),
    ...(hasSwiftConfig ? ["./scripts/gates/swift-gates.test.ts"] : []),
  ]),
];

/** Whether a PR's files can raise a baseline, a ceiling or what a fallow zone may import: the check and the door judge those. */
export const canRaiseBaselines = (files: readonly string[]) =>
  files.some(
    (f) =>
      f.startsWith("scripts/gates/") ||
      f.includes("baseline") ||
      f === ".fallowrc.json"
  );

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
  const { scrub = [] } = steps;
  const kept: Record<string, string[] | false | undefined> = {
    baselines: canRaiseBaselines(files) && steps.baselines,
    // Whole repo every time: a few seconds, and bun lint holds each file to its own suppression count.
    lint:
      (lintable.length > 0 ||
        files.some(
          (f) =>
            f === "oxlint.config.ts" ||
            f === "oxfmt.config.ts" ||
            f.startsWith("rules/lint/") ||
            f.startsWith("scripts/gates/")
        )) &&
      steps.lint,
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
    "what leaves":
      (gate.length > 0 ||
        files.some((f) => PRIVACY_DOC.test(f)) ||
        files.some((f) => f.startsWith("apps/design/"))) &&
      steps["what leaves"],
  };
  return Object.fromEntries(
    Object.entries(kept).filter((e): e is [string, string[]] => Boolean(e[1]))
  );
};

// An import or re-export statement, however many lines it spans.
const IMPORT_STATEMENT =
  /^(?:import|export)\b[^;]*?\bfrom\s*["'][^"']*["'];?|^import\s*["'][^"']*["'];?/gmsu;

/** Detect mechanical moves and import-only edits for affected evaluations. */
export const isPureMoveOf = (
  similarity: number,
  before: string,
  after: string
) =>
  similarity >= 90 ||
  before.replace(IMPORT_STATEMENT, "").replaceAll(/^\s*\n/gmu, "") ===
    after.replace(IMPORT_STATEMENT, "").replaceAll(/^\s*\n/gmu, "");

/** `git diff -M --name-status`'s renames: `[similarity, from, to]`. Pure. */
export const renamesOf = (nameStatus: string) =>
  nameStatus
    .split("\n")
    .map((line) => line.split("\t"))
    .filter(([status]) => status?.startsWith("R") === true)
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
  "./scripts/gates/draft-surface-parity.test.ts",
  "./scripts/gates/marks.test.ts",
  "./scripts/gates/ui-copy.test.ts",
  "./scripts/gates/brand.test.ts",
  "./scripts/gen/life-l.test.ts",
  "./scripts/gates/retiring.test.ts",
];

/** Gates every code push runs: fast whole-repo static scanners and the query-plan fixtures. */
export const STATIC_TESTS: string[] = [...staticTests, ...KEY_FLOW_PROOFS];

export const WIRE_STATIC_TESTS = [
  "./scripts/gates/tool-names.test.ts",
  "./scripts/gates/retiring.test.ts",
  "./scripts/gates/wire-fixtures.test.ts",
  "./scripts/gates/swift-ref-kinds.test.ts",
  "./scripts/gates/swift-enums.test.ts",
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
  if (
    FULL_SUITE.test(f) ||
    f.startsWith("packages/") ||
    (isReleasePath(f) && !SCRIPTS_ISOLATED_LANDING_FILES.has(f))
  ) {
    return null;
  }
  if (isDesignFile(f) || f.startsWith("apps/design/")) {
    return { changed: false, extra: DESIGN_TESTS, voice: false };
  }
  if (APP_GUIDE.test(f)) {
    return {
      changed: false,
      extra: ["./scripts/gates/instructions-paths.test.ts"],
      voice: false,
    };
  }
  if (!isProductionFile(f)) {
    return {
      changed: TS.test(f),
      extra: NON_IMPORT_EDGES[f] ?? [],
      voice: false,
    };
  }
  return productionScope(f);
};
// Shared utilities can reach the whole app through the CLI. Check the utility and
// its immediate callers. Fall back to graph selection if the lookup is incomplete.
const TS_END = /\.tsx?$/u;
const utilityTests = (file: string): string[] => {
  if (!existsSync(file)) {
    return [];
  }
  if (file.endsWith(".test.ts")) {
    return [`./${file}`];
  }
  const leaf = file.slice(file.lastIndexOf("/"), -".ts".length);
  const result = git(".", [
    "grep",
    "-lz",
    "-F",
    leaf,
    "--",
    "apps/**/*.ts",
    "apps/**/*.tsx",
    "packages/**/*.ts",
    "scripts/**/*.ts",
    ":!scripts/gates/check-scope*.test.ts",
  ]);
  if (result.exitCode !== 0) {
    return [];
  }
  return callerTests(file, result.stdout.toString());
};
const callerTests = (file: string, output: string): string[] => {
  const sources = [file, ...output.split("\0").filter(Boolean)];
  const tests = sources
    .map((f) => (f.endsWith(".test.ts") ? f : f.replace(TS_END, ".test.ts")))
    .filter(existsSync);
  return [...new Set(tests.map((f) => `./${f}`))];
};

const productionScope = (f: string): TestScope | null => {
  if (f.startsWith("assets/marks/")) {
    return {
      changed: false,
      extra: ["./scripts/gates/marks.test.ts"],
      voice: false,
    };
  }
  if (isSwiftWire(f)) {
    return {
      changed: false,
      extra: [...WIRE_STATIC_TESTS, "./apps/server/", "./apps/voice-server/"],
      voice: true,
    };
  }
  if (SWIFT_DIR.test(f)) {
    return {
      changed: false,
      extra: [
        ...WIRE_STATIC_TESTS,
        ...DESIGN_TESTS,
        "./scripts/gates/phone-views-render.test.ts",
      ],
      voice: false,
    };
  }
  if (f.startsWith("apps/voice-server/fixtures/")) {
    return { changed: false, extra: ["./apps/voice-server/"], voice: true };
  }
  if (VOICE_TS.test(f)) {
    return {
      changed: true,
      extra: [
        ...PRODUCTION_STATIC_TESTS,
        "./scripts/gates/voice-zones.test.ts",
      ],
      voice: true,
    };
  }
  if (
    f.startsWith("apps/server/src/core/") &&
    (f.endsWith(".test.ts") || UTILITY.test(f))
  ) {
    const tests = utilityTests(f);
    return {
      changed: tests.length === 0,
      extra: [
        ...tests,
        "./scripts/gates/imports.test.ts",
        "./scripts/gates/real-time-in-tests.test.ts",
      ],
      voice: tests.length === 0 || f.endsWith("/distance.ts"),
    };
  }
  const changed = CODE_FILE.test(f);
  if (
    !(
      changed ||
      f.startsWith("apps/voice-identity/") ||
      PRODUCTION_ASSET.test(f)
    )
  ) {
    return null;
  }
  return {
    changed,
    extra: [...PRODUCTION_STATIC_TESTS, ...(NON_IMPORT_EDGES[f] ?? [])],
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

// Re-run external checks only for the inputs that can affect them.
const needsLive = (
  name: string,
  scope: TestScope,
  files: string[]
): boolean => {
  if (name === "baselines") {
    return canRaiseBaselines(files);
  }
  if (name === "voice eval") {
    return scope.voice;
  }
  if (name === "cases") {
    return files.some(
      (f) => f.startsWith("apps/server/") || f.startsWith("scripts/evals/")
    );
  }
  return true;
};
export const hasStaticTests = (scope: TestScope | null): boolean =>
  scope?.changed === true && scope.extra.length > 0;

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
  const inputs = files.filter((f) => !APP_GUIDE.test(f));
  const hasDesign = files.some(isDesignFile);
  const code = files.filter((f) => TS.test(f));
  const kept: Record<string, string[] | false | undefined> = {
    lint: files.length > 0 && steps.lint,
    "design types":
      code.some((f) => f.startsWith("apps/design/")) && steps["design types"],

    "identity test":
      inputs.some((f) => f.startsWith("apps/voice-identity/")) &&
      steps["identity test"],
    openapi:
      inputs.some((f) => f.startsWith("apps/voice-server/")) && steps.openapi,
    "py compile":
      inputs.some((f) => f.startsWith("apps/voice-identity/")) &&
      steps["py compile"],
    // Run whole-repo static tests in a bounded parallel pool beside the affected suite.
    "static tests": hasStaticTests(scope) && testStep(scope.extra, "static"),
    test: scope.changed
      ? testStep([`--changed=${baseRef}`, ...testRoots])
      : scope.extra.length > 0 && testStep(scope.extra),
    types: code.some((f) => !f.startsWith("apps/design/")) && steps.types,
    "voice test":
      scope.voice &&
      scope.changed &&
      !scope.extra.includes("./apps/voice-server/") &&
      voiceTestStep([`--changed=${baseRef}`]),
    "what leaves": steps["what leaves"],
  };
  for (const name of live) {
    if (needsLive(name, scope, files)) {
      kept[name] = steps[name];
    }
  }
  return Object.fromEntries(
    Object.entries(kept).filter(
      (e): e is [string, string[]] =>
        Boolean(e[1]) &&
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

const isRunnerInput = (file: string): boolean =>
  file === "scripts/gates/check-commands.ts" ||
  file === "scripts/gates/hosted-check.ts";

/** Input-scoped development suites; --full retains every test root. */
export const isCheckInfrastructureTest = (file: string): boolean =>
  CHECK_INFRASTRUCTURE_TEST.test(file);
export const testRootsOf = async (
  roots: string[],
  files: string[] | null
): Promise<string[]> => {
  const hasInfrastructure =
    files === null ||
    files.some(
      (file: string): boolean =>
        isRunnerInput(file) || CHECK_INFRASTRUCTURE_INPUT.test(file)
    );
  const hasDesign =
    files === null ||
    files.some(
      (file: string): boolean =>
        isDesignFile(file) || isRunnerInput(file) || DESIGN_INPUT.test(file)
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
export const PRODUCTION_STATIC_TESTS: string[] = [
  ...STATIC_TESTS.filter((f) => !UNRELATED_STATIC.test(f)),
  ...CONNECTOR_STATIC_TESTS,
];
