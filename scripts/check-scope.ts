// What `bun run check` runs for a branch's diff (docs/operations.md, "The check"): a push runs only the tests of the
// areas it touches, a landing runs everything. A small table, not a dependency graph: when unsure it runs more.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const BRAND_FILE = /^assets\/brand\/.+\.(css|svg|png|jpe?g|webp)$/;
const SCRIPTS_ONLY =
  /^(scripts|tools|\.githooks|apps\/mac|apps\/lifelog\/apps\/(ios|mac-quiet|android))\//;
const SERVER_LAYER = /^apps\/server\/src\/([^/]+)\//;

// The server's layers, lowest first (docs/architecture.md, "The code"): a change reaches its layer and every one above.
const LAYERS = [
  ["core", "test-data"],
  ["records"],
  ["models", "sources", "todo-list", "payments", "web-search", "apify"],
  ["memory"],
  ["personal"],
  ["host"],
  ["desk"],
];

/** The design lane (owner's ruling, 30 Nov): the designs, the brand's tokens and images. Not the designs app's code. */
export const isDesignFile = (f: string) =>
  f.startsWith("docs/design/") || BRAND_FILE.test(f);

/** The design checks' tests. */
export const DESIGN_TESTS = [
  "./apps/design/",
  "./scripts/design-components.test.ts",
  "./scripts/design-html.test.ts",
  "./scripts/design-props.test.ts",
  "./scripts/brand.test.ts",
  "./scripts/ask-coverage.test.ts",
  "./scripts/design-system.test.ts",
  "./scripts/component-style.test.ts",
  "./scripts/shown-kinds.test.ts",
  "./scripts/thread-covers.test.ts",
  "./scripts/check-scope.test.ts",
];

/** The test paths a changed file needs, or null for every test (the core, the voice server, docs, prompts, config). */
export function testsOf(f: string): string[] | null {
  if (isDesignFile(f)) {
    return DESIGN_TESTS;
  }
  // Every code change runs scripts/: its whole-code tests (imports, hosts, the design system's Swift) read all of it.
  if (f.startsWith("apps/design/")) {
    return [...DESIGN_TESTS, "./scripts/"];
  }
  if (f.startsWith("apps/edge/")) {
    return ["./apps/edge/", "./scripts/"];
  }
  if (SCRIPTS_ONLY.test(f)) {
    return ["./scripts/"];
  }
  const layer = SERVER_LAYER.exec(f)?.[1] ?? "";
  const at = LAYERS.findIndex((l) => l.includes(layer));
  return at > 0
    ? [
        ...LAYERS.slice(at)
          .flat()
          .map((d) => `./apps/server/src/${d}/`),
        "./scripts/",
      ]
    : null;
}

/** The union of `changed`'s test paths, or null for every test. */
export function testsOfAll(changed: string[]): string[] | null {
  const all = new Set<string>();
  for (const f of changed) {
    const tests = testsOf(f);
    if (!tests) {
      return null;
    }
    for (const t of tests) {
      all.add(t);
    }
  }
  return [...all];
}

const TS = /\.tsx?$/;

/**
 * The steps a run scoped to `files` keeps of the whole check's `steps`: `tests` (from `testsOfAll`), biome on the changed
 * files still there, types and fallow when TypeScript changed, and the `live` steps (reading his data outside the tree)
 * unless only designs changed (the design lane: scrub and the design tests alone). The rest runs at landing.
 */
export function scopedSteps(
  steps: Record<string, string[]>,
  files: string[],
  tests: string[],
  {
    live,
    isPresent,
    testStep,
  }: {
    live: string[];
    isPresent: (f: string) => boolean;
    testStep: (paths: string[]) => string[];
  }
) {
  const isDesignOnly = files.length > 0 && files.every(isDesignFile);
  const code = files.filter((f) => TS.test(f));
  const present = files.filter(isPresent);
  const { biome = [] } = steps;
  const kept: Record<string, string[] | false | undefined> = {
    biome: present.length > 0 && [...biome, ...present],
    "design types":
      code.some((f) => f.startsWith("apps/design/")) && steps["design types"],
    fallow: code.length > 0 && steps.fallow,
    test: tests.length > 0 && testStep(tests),
    types: code.some((f) => !f.startsWith("apps/design/")) && steps.types,
  };
  for (const name of live) {
    kept[name] = steps[name];
  }
  return Object.fromEntries(
    Object.entries(kept).filter(
      (e): e is [string, string[]] =>
        !!e[1] && (!isDesignOnly || ["scrub", "test"].includes(e[0]))
    )
  );
}

/** Whether `branch` holds work-on-code's landing lock (`land.ts` writes `<tmp>/work-on-code-land-*\/branch`). */
export const isLandingBranch = (branch: string, tmp: string) =>
  branch !== "" &&
  [...new Bun.Glob("work-on-code-land-*/branch").scanSync(tmp)].some(
    (f) => readFileSync(join(tmp, f), "utf8").trim() === branch
  );
