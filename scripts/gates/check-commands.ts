// The full local gate and advisory runners share command definitions, never pass records.
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { OWN_SKILLS } from "./check-scope";
import type { SWIFT_SERIAL } from "./check-swift-targets";
import { phoneBuildCommand, swiftCacheArgs } from "./swift-check-steps";

const spmCache = join(homedir(), "Library/Caches/life-spm");
const cacheArgs = swiftCacheArgs();
const cacheFlags = cacheArgs
  .map((arg: string): string => `'${arg.replaceAll("'", "'\\''")}'`)
  .join(" ");

const TEST_WORKERS = { landing: 8, push: 6, static: 4 };
const VOICE_WORKERS = { landing: 6, push: 3 };
const ios = "apps/ios";
const lifeMac = "apps/mac";
const lifeMacBuild = `--jobs 4 --package-path ${lifeMac} --scratch-path .build/life-mac --cache-path '${spmCache}' ${cacheFlags}`;
const TEST_ROOTS = [
  "./apps/server/src/",
  "./scripts/",
  "./apps/web-relay/",
  "./apps/push-relay/",
  "./apps/design/",
];

const sharedSteps: Record<string, string[]> = {
  // Never rises against the merge base, nor holds a row past due or naming a closed issue (scripts/gates/baselines.ts).
  baselines: ["bun", "scripts/gates/baselines.ts"],
  lint: ["bun", "run", "check:lint"],
  cases: ["bun", "scripts/gates/cases-check.ts"],
  // Bun's own type checker (a port of TypeScript 7, the same errors as tsc); a cold whole-repo run takes under a second.
  "design types": [
    "bun",
    "check",
    "--no-script",
    "--no-pretty",
    "-p",
    "apps/design",
  ],
  fallow: ["bun", "run", "check:fallow"],
  dupes: ["bun", "run", "check:dupes"],
  // The identity service's real test needs the models (its AGENTS.md); these need none.
  "identity test": [
    "python3",
    "-m",
    "unittest",
    "discover",
    "-s",
    "apps/voice-identity",
    "-p",
    "test_contract.py",
  ],
  "naming retirement": ["python3", "tools/life-naming.py", "--check-all"],
  openapi: ["bun", "apps/voice-server/scripts/openapi.ts", "--check"],
  // Every Python file compiles: the identity service and the benches' local runners (their models are not in the gate).
  "py compile": [
    "python3",
    "-m",
    "py_compile",
    ...new Bun.Glob("apps/voice-identity/**/*.py").scanSync(),
  ],
  // Vendored skills are upstream text; Life's own skills are scrubbed.
  scrub: [
    "bun",
    "scripts/gates/scrub-check.ts",
    ...readdirSync(".claude/skills")
      .filter((skill: string): boolean => !OWN_SKILLS.includes(skill))
      .map((skill: string): string => `:!.claude/skills/${skill}`),
  ],
  types: ["bun", "check", "--no-script", "--no-pretty"],
  // Replays his answered voices (on his Mac only) against the committed counts.
  "voice eval": ["bun", "apps/voice-server/scripts/eval-voices.ts", "--check"],
};

const xcodebuild = phoneBuildCommand();
// The phone and Life.app build on a Mac only, and only when a branch touches them or what they
// read; otherwise the gate says it skipped them. Android has its own run: `.github/workflows/android.yml`.
const macSteps: Record<
  (typeof SWIFT_SERIAL)[number] | "swift format",
  string[]
> = {
  "swift format": [
    "swift",
    "format",
    "lint",
    "--strict",
    "--recursive",
    "--parallel",
    ios,
    lifeMac,
  ],
  "swift test": [
    "sh",
    "-c",
    `swift test --jobs 8 --package-path ${ios}/LifeWire --scratch-path .build/life-wire --cache-path '${spmCache}' ${cacheFlags} --quiet && swift test --jobs 8 --package-path ${ios}/Kit --scratch-path .build/kit --cache-path '${spmCache}' ${cacheFlags} --quiet`,
  ],
  // Every test target of Life.app: what it decodes (`LifeAppWire`, against the fixtures the server's tests write) and its
  // rules (`LifeAppCore`); after the build, so Sparkle is there.
  // A quiet build that fails says only "Build failed": it runs once more aloud, for the compiler's errors.
  "swift test life": [
    "sh",
    "-c",
    `bun scripts/packaging/app.ts --sparkle && { { swift build --target LifeEventKit ${lifeMacBuild} --quiet && swift build --build-tests ${lifeMacBuild} --quiet; } || { swift build --build-tests ${lifeMacBuild}; false; }; } && for arm in empty word map; do LIFE_MEM_ARM=$arm swift test --skip-build ${lifeMacBuild} --filter OverviewMemoryProbe 2>&1 | grep -E 'PROBE|error|failed|passed' | sed 's/^/@@ /'; done; MallocStackLogging=1 LIFE_MEM_ARM=graph swift test --skip-build ${lifeMacBuild} --filter OverviewMemoryProbe 2>&1 | grep -E 'PROBE|error|failed|passed' | sed 's/^/@@ /'; sudo chmod 644 /tmp/probe-*; ls -la /tmp/probe-*; head -150 /tmp/probe-leaks-8.txt | sed 's/^/@@leaks /'; heap -s /tmp/probe-8.memgraph --diffFrom=/tmp/probe-3.memgraph | head -90 | sed 's/^/@@diff /'; malloc_history /tmp/probe-8.memgraph -callTree -invert 2>&1 | head -40 | sed 's/^/@@inv /'; mkdir -p .build/probe; malloc_history /tmp/probe-3.memgraph -allBySize > .build/probe/3.txt 2>&1; malloc_history /tmp/probe-8.memgraph -allBySize > .build/probe/8.txt 2>&1; `,
  ],
  xcodebuild,
};
interface Commands {
  macSteps: typeof macSteps;
  steps: Record<string, string[]>;
  testStep: (paths: string[], mode?: "isolated" | "static") => string[];
  voiceTestStep: (extraArgs?: string[]) => string[];
}
const checkCommands = (isLanding: boolean): Commands => {
  // Notes each test file as it starts (for the stuck report).
  const noteTestFile = ["--preload", "./scripts/gates/note-test-file.ts"];
  // Default pushes use 6 workers (static tests use 4 beside them); a sole landing uses 8. A 30 s test timeout tolerates Mac load.
  const testStep = (
    paths: string[],
    mode?: "isolated" | "static"
  ): string[] => {
    let concurrency = `--parallel=${isLanding ? TEST_WORKERS.landing : TEST_WORKERS.push}`;
    if (mode === "isolated") {
      concurrency = "--isolate";
    } else if (mode === "static") {
      concurrency = `--parallel=${TEST_WORKERS.static}`;
    }
    return [
      "bun",
      "test",
      concurrency,
      "--timeout",
      "30000",
      "--timings=derived/check/test-times.json",
      ...noteTestFile,
      ...paths,
    ];
  };

  const voiceTestStep = (extraArgs: string[] = []): string[] => [
    "bun",
    "test",
    // A fresh global per file, so the preload runs for each (`--parallel` implies `--isolate`).
    // Scoped pushes share the first wave with the application and static suites. Landings defer voice.
    `--parallel=${isLanding ? VOICE_WORKERS.landing : VOICE_WORKERS.push}`,
    "--timeout",
    "60000",
    ...extraArgs,
    "--timings=derived/check/voice-test-times.json",
    ...noteTestFile,
    "./apps/voice-server/",
    "./packages/voice-db/",
  ];

  const steps = {
    ...sharedSteps,
    test: testStep(TEST_ROOTS),
    "voice test": voiceTestStep(),
    "what leaves": testStep(["./scripts/gates/what-leaves.test.ts"]),
  };
  return { macSteps, steps, testStep, voiceTestStep };
};

export { checkCommands, TEST_ROOTS };
