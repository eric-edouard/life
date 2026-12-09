// What `bun run check` runs for a branch's diff (docs/operations.md, "The check"): a push runs Bun's import-graph
// selection (`bun test --changed=<base>`) plus the small table of non-import edges below; a landing runs everything.

const BRAND_FILE = /^assets\/brand\/.+\.(css|svg|png|jpe?g|webp)$/;
const CODE_FILE = /\.(?:tsx?|jsx?|mjs|cjs|json)$/;
const TOOLS_DIR = /^(?:tools|\.githooks)\//;
const VOICE_TS = /^apps\/voice\/(?:apps\/(?:server|stt-bench)|packages)\//;
const FULL_SUITE =
  /^(?:prompts\/|packages\/|patches\/|(?:package\.json|bun\.lock|tsconfig\.json|biome\.json|bunfig\.toml|\.fallowrc\.json)$)/;

/** The phone, the Mac helper and Life.app's Swift sources. */
export const SWIFT_DIR =
  /^(?:apps\/mac|apps\/voice\/apps\/(?:ios|mac-quiet))\//;

/** Files Swift reads from the server (wire fixtures and OpenAPI schema). */
export const isSwiftWire = (f: string) =>
  f.startsWith("apps/voice/fixtures/") ||
  f === "apps/voice/apps/server/openapi.json";

/** Whether a path is Swift source or a file Swift reads from the server. */
export const isSwiftFile = (f: string) => SWIFT_DIR.test(f) || isSwiftWire(f);

/** The design lane (owner's ruling, 30 Nov): the designs, the brand's tokens and images. Not the designs app's code. */
const isDesignFile = (f: string) =>
  f.startsWith("docs/design/") || BRAND_FILE.test(f);

/** Whether a diff touches only the design lane (needs no debt verdict, runs only scrub and design tests). */
export const isDesignOnly = (files: string[]) =>
  files.length > 0 && files.every(isDesignFile);

/** The phone app and its Kit: a push touching them compiles the app even before landing (main broke twice, #2539). */
export const isPhoneFile = (f: string) => f.startsWith("apps/voice/apps/ios/");

/** The design checks' tests. */
export const DESIGN_TESTS = [
  "./apps/design/",
  "./scripts/design-brief.test.ts",
  "./scripts/design-decisions.test.ts",
  "./scripts/design-accessibility.test.ts",
  "./scripts/marks.test.ts",
  "./scripts/ui-copy.test.ts",
  "./scripts/brand.test.ts",
  "./scripts/retiring.test.ts",
];

/** Gates every code push runs: fast whole-repo static scanners and the query-plan fixtures. */
export const STATIC_TESTS = [
  "./scripts/setup-pages.test.ts",
  "./scripts/settings-complete.test.ts",
  "./scripts/whole-reads.test.ts",
  "./scripts/query-plans.test.ts",
  "./scripts/zones-and-cycles.test.ts",
  "./scripts/migrations.test.ts",
  "./apps/server/src/memory/source-query-plans.test.ts",
  "./apps/server/src/desk/desk-query-plans.test.ts",
  "./scripts/imports.test.ts",
  "./scripts/prompts-doc.test.ts",
  "./scripts/prompts-in-code.test.ts",
  "./scripts/real-time-in-tests.test.ts",
  "./scripts/retiring.test.ts",
  "./scripts/source-names.test.ts",
  "./scripts/names.test.ts",
  "./scripts/tool-names.test.ts",
  "./scripts/plugin-release.test.ts",
  "./scripts/surfaces.test.ts",
  "./scripts/what-leaves.test.ts",
];

const WIRE_STATIC_TESTS = [
  "./scripts/tool-names.test.ts",
  "./scripts/retiring.test.ts",
  "./scripts/wire-fixtures.test.ts",
  "./scripts/swift-ref-kinds.test.ts",
];

export interface TestScope {
  /** Run `bun test --changed=<base>` over the main TS test roots. */
  changed: boolean;
  /** Non-import edge tests that must run unconditionally for this diff. */
  extra: string[];
  /** Run `bun test --changed=<base>` over the voice TS test roots. */
  voice: boolean;
}

function scopeOfFile(f: string): TestScope | null {
  if (FULL_SUITE.test(f)) {
    return null;
  }
  if (isDesignFile(f) || f.startsWith(".claude/skills/life-design/")) {
    return { changed: false, extra: DESIGN_TESTS, voice: false };
  }
  if (f.startsWith("assets/marks/")) {
    return { changed: false, extra: ["./scripts/marks.test.ts"], voice: false };
  }
  if (isSwiftWire(f)) {
    return { changed: false, extra: WIRE_STATIC_TESTS, voice: true };
  }
  if (SWIFT_DIR.test(f) || TOOLS_DIR.test(f)) {
    return { changed: false, extra: ["./scripts/"], voice: false };
  }
  const extra = f.startsWith("apps/design/")
    ? [...STATIC_TESTS, ...DESIGN_TESTS]
    : STATIC_TESTS;
  if (VOICE_TS.test(f)) {
    return { changed: true, extra, voice: true };
  }
  const changed = CODE_FILE.test(f);
  return {
    changed,
    extra,
    voice: changed && f.startsWith("apps/server/src/core/"),
  };
}

/**
 * The test scope a branch's changed files need, or null for the whole suite (prompts, root config, packages, patches).
 */
export function scopeOf(changed: string[]): TestScope | null {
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
}

const TS = /\.tsx?$/;

/**
 * The steps a run scoped to `files` keeps of the whole check's `steps`: affected TS tests via `--changed=<baseRef>`,
 * non-import edge tests (`scope.extra`), biome on changed files still there, types and fallow when TypeScript changed,
 * and the `live` steps (reading the owner's data outside the tree) unless only designs changed (the design lane: scrub
 * and the design tests alone). The rest runs at landing.
 */
export function scopedSteps(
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
) {
  const designOnly = isDesignOnly(files);
  const code = files.filter((f) => TS.test(f));
  const present = files.filter(isPresent);
  const { biome = [] } = steps;
  const kept: Record<string, string[] | false | undefined> = {
    biome: present.length > 0 && [...biome, ...present],
    "design types":
      code.some((f) => f.startsWith("apps/design/")) && steps["design types"],
    fallow: code.length > 0 && steps.fallow,
    "identity test":
      files.some((f) => f.startsWith("apps/voice/apps/identity/")) &&
      steps["identity test"],
    openapi:
      files.some((f) => f.startsWith("apps/voice/apps/server/")) &&
      steps.openapi,
    "py compile":
      files.some((f) => f.startsWith("apps/voice/apps/identity/")) &&
      steps["py compile"],
    "static tests":
      scope.changed && scope.extra.length > 0 && testStep(scope.extra),
    test: scope.changed
      ? testStep([`--changed=${baseRef}`, ...testRoots])
      : scope.extra.length > 0 && testStep(scope.extra),
    types: code.some((f) => !f.startsWith("apps/design/")) && steps.types,
    "voice test": scope.voice && voiceTestStep([`--changed=${baseRef}`]),
  };
  for (const name of live) {
    kept[name] = steps[name];
  }
  return Object.fromEntries(
    Object.entries(kept).filter(
      (e): e is [string, string[]] =>
        !!e[1] && (!designOnly || ["scrub", "test"].includes(e[0]))
    )
  );
}
