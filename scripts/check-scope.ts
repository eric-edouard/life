// A push uses Bun’s import graph and tests with inputs outside that graph. A landing runs the whole gate.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "@life/server/src/core/proc";

const BRAND_FILE = /^assets\/brand\/.+\.(css|svg|png|jpe?g|webp)$/;
/** The design lane (owner's ruling, 30 Nov): the designs, the brand's tokens and images. Not the designs app's code. */
export const isDesignFile = (f: string) =>
  f.startsWith("docs/design/") || BRAND_FILE.test(f);

/** The design checks' tests. */
export const DESIGN_TESTS = [
  "./apps/design/",
  "./scripts/design-components.test.ts",
  "./scripts/design-html.test.ts",
  "./scripts/design-brief.test.ts",
  "./scripts/design-decisions.test.ts",
  "./scripts/design-accessibility.test.ts",
  "./scripts/marks.test.ts",
  "./scripts/ui-copy.test.ts",
  "./scripts/brand.test.ts",
];

interface CheckScope {
  base: string;
  files: string[];
}

const IMPORTABLE = /\.(?:[cm]?[jt]sx?|json)$/;
const BUILD_CONFIG =
  /(?:^|\/)(?:bun\.lock|bunfig\.toml|package\.json|tsconfig[^/]*\.json)$/;

/** Null means the gate must run whole. Keep both names of renames, and untracked edits on local runs. */
export function readCheckScope(cwd = "."): CheckScope | null {
  const mergeBase = git(cwd, ["merge-base", "origin/main", "HEAD"]);
  if (!mergeBase.success) {
    return null;
  }
  const base = mergeBase.stdout.toString().trim();
  const tracked = git(cwd, ["diff", "--name-only", "--no-renames", "-z", base]);
  const untracked = git(cwd, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  if (!(tracked.success && untracked.success)) {
    return null;
  }
  const files = (tracked.stdout.toString() + untracked.stdout.toString())
    .split("\0")
    .filter(Boolean);
  // Once a source is gone its old import edges may be gone too.
  if (
    !files.every(isDesignFile) &&
    files.some(
      (f) =>
        BUILD_CONFIG.test(f) ||
        (IMPORTABLE.test(f) && !existsSync(join(cwd, f)))
    )
  ) {
    return null;
  }
  return { base, files };
}

const scriptTests = (...names: string[]) =>
  names.map((n) => `./scripts/${n}.test.ts`);

// Readers that open repository files or launch a subprocess, outside Bun's static imports.
const PATH_TESTS: [RegExp, string[]][] = [
  [
    /^(docs\/|(?:.*\/)?AGENTS\.md$|\.claude\/skills\/life-design\/|assets\/brand\/)/,
    DESIGN_TESTS,
  ],
  [
    /^prompts\//,
    [
      "./apps/server/src/memory/exchanges.test.ts",
      "./apps/server/src/memory/situations.test.ts",
      "./apps/server/src/models/prompt-parts.test.ts",
    ],
  ],
  [
    /^(?:(?:apps|packages|scripts|tools)\/.*\.(?:tsx?|swift|py|kt|sh|yml)|SECURITY\.md)$/,
    scriptTests("what-leaves"),
  ],
  [
    /^(?:(?:apps\/(?:server|lifelog)|scripts)\/.*\.ts|biome\.json)$/,
    scriptTests("imports"),
  ],
  [
    /^apps\/(?:lifelog\/apps\/ios|mac)\//,
    [
      ...DESIGN_TESTS,
      ...scriptTests(
        "ask-coverage",
        "catalog-gallery",
        "catalog-metadata",
        "design-system",
        "shown-kinds",
        "thread-covers"
      ),
    ],
  ],
  [
    /^apps\/lifelog\/fixtures\/wire\//,
    [
      ...scriptTests("parity", "ask-coverage"),
      "./apps/server/src/host/answer-result.test.ts",
    ],
  ],
  [
    /^apps\/lifelog\/fixtures\/ask-coverage\.json$/,
    scriptTests("ask-coverage"),
  ],
  [
    /^(?:apps\/server\/src|scripts)\/(?!.*\.test\.ts$).*\.ts$/,
    [
      "./apps/server/src/core/clock.test.ts",
      "./apps/server/src/models/llm.test.ts",
    ],
  ],
  [/^tools\/heavy\.sh$|^scripts\/heavy-lane\.ts$/, scriptTests("heavy-lane")],
  [/^tools\/sweep-bench-worktrees\.sh$/, scriptTests("sweep-bench-worktrees")],
  [/^scripts\/note-test-file\.ts$/, scriptTests("run-step")],
  [
    /^(?:scripts\/demo\.ts|apps\/server\/src\/desk\/life-entry\.ts|README\.md|docs\/examples\.md|assets\/readme\/diagrams\.html)$/,
    scriptTests("demo"),
  ],
];

const TS = /\.tsx?$/;
const VOICE =
  /^apps\/lifelog\/(?:apps\/server|packages)\/|^apps\/server\/src\/core\//;
const VOICE_FIXTURES = /^apps\/lifelog\/(?:apps\/server\/)?fixtures\//;

export function scopedSteps(
  steps: Record<string, string[]>,
  { base, files }: CheckScope,
  {
    live,
    isPresent,
    testStep,
  }: {
    live: string[];
    isPresent: (f: string) => boolean;
    testStep: (paths: string[]) => string[];
  }
): Record<string, string[]> {
  const { biome = [], scrub = [] } = steps;
  if (files.length && files.every(isDesignFile)) {
    return { scrub, test: testStep(DESIGN_TESTS) };
  }
  const code = files.filter((f) => TS.test(f));
  const present = files.filter(isPresent);
  const paths = new Set(
    PATH_TESTS.filter(([pattern]) =>
      files.some((f) => pattern.test(f))
    ).flatMap(([, tests]) => tests)
  );
  const graph = files.some((f) => IMPORTABLE.test(f));
  const changed = (command: string[] = []) => [
    ...command,
    `--changed=${base}`,
    "--pass-with-no-tests",
  ];
  const identity = files.some((f) =>
    f.startsWith("apps/lifelog/apps/identity/")
  );
  const fixtures = files.some((f) => VOICE_FIXTURES.test(f));
  const kept: Record<string, string[] | false | undefined> = {
    biome: present.length > 0 && [...biome, ...present],
    "design types":
      code.some((f) => f.startsWith("apps/design/")) && steps["design types"],
    fallow: code.length > 0 && steps.fallow,
    "identity test": identity && steps["identity test"],
    "lifelog test": fixtures
      ? steps["lifelog test"]
      : graph && changed(steps["lifelog test"]),
    openapi: files.some((f) => VOICE.test(f)) && steps.openapi,
    "path tests": paths.size > 0 && testStep([...paths]),
    "py compile": identity && steps["py compile"],
    test: graph && changed(steps.test),
    types: code.some((f) => !f.startsWith("apps/design/")) && steps.types,
  };
  for (const name of live) {
    kept[name] = steps[name];
  }
  return Object.fromEntries(
    Object.entries(kept).filter((e): e is [string, string[]] => !!e[1])
  );
}

/** Whether `branch` holds work-on-code's landing lock (`land.ts` writes `<tmp>/work-on-code-land-*\/branch`). */
export const isLandingBranch = (branch: string, tmp: string) =>
  branch !== "" &&
  [...new Bun.Glob("work-on-code-land-*/branch").scanSync(tmp)].some(
    (f) => readFileSync(join(tmp, f), "utf8").trim() === branch
  );
