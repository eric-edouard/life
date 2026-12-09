// `bun run check`: the single quality gate. Runs every step concurrently and fails fast.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { SETTINGS } from "@life/server/src/core/settings";
import {
  checkInputsOf,
  MATTER_EVAL_READS,
  readSwiftTestReads,
} from "./check-inputs";
import { isPhoneFile, scopedSteps, scopeOf } from "./check-scope";
import { readStepKey, stepPassesAt } from "./check-step-passes";
import {
  checkLaneOf,
  hasPassed,
  readCleanTree,
  recordPassed,
  swiftSkipReason,
} from "./check-trees";
import { excuseFlaky } from "./flaky-tests";
import { inHeavyLane } from "./heavy-lane";
import { startStep, TIMED_OUT } from "./run-step";

// A landing (`HEAVY_LANE=land`) runs the whole TS/Python check and runs Swift when the diff touches Swift or what it
// reads (`isSwiftRead`); `--full` runs everything unconditionally, Swift included. Any other run is scoped to the
// branch's diff (check-scope.ts). An already-passed clean tree (`--unless-passed`) takes the light lane before queuing,
// since it only runs the fast live steps.
const landing =
  process.env.HEAVY_LANE === "land" || process.env.LIFE_CHECK_LANDING === "1";
const fullFlag = process.argv.includes("--full");
const full = landing || fullFlag;
const spmCache = join(homedir(), "Library/Caches/life-spm");
if (!process.env.HEAVY_HELD) {
  // Keep landing coverage when an already-passed tree queues in light, even if it changes while waiting.
  process.env.LIFE_CHECK_LANDING = landing ? "1" : "";
  await inHeavyLane(
    checkLaneOf(".", {
      full: fullFlag,
      landing,
      unlessPassed: process.argv.includes("--unless-passed"),
    })
  );
}

const voice = "apps/voice";
const ios = `${voice}/apps/ios`;
const mac = `${voice}/apps/mac-quiet`;
const lifeMac = "apps/mac";

// The gate builds Debug only, and install:phone builds Release, so a preview using a DEBUG-only
// helper (`.previewProcessing()`, `.preview()`) breaks the phone install. Every #Preview sits
// inside `#if DEBUG`. ponytail: previews only; a Release compile catches any DEBUG-only symbol
// but adds 4 to 17 s to the gate.
const debugOnlyPreviews = `
FNR == 1 { depth = 0 }
/^[ \\t]*#if/ { debug[++depth] = $0 ~ /#if[ \\t]+DEBUG([^A-Za-z0-9_]|$)/ }
/^[ \\t]*#else/ { debug[depth] = 0 }
/^[ \\t]*#endif/ { depth-- }
/^[ \\t]*#Preview/ {
  inside = 0
  for (i = 1; i <= depth; i++) if (debug[i]) inside = 1
  if (!inside) { print FILENAME ":" FNR ": #Preview outside #if DEBUG"; failed = 1 }
}
END { exit failed }`;

// Notes each test file as it starts, for the stuck report (`run-step.ts`).
const noteTestFile = ["--preload", "./scripts/note-test-file.ts"];
// 6 workers: keeps Mac in the ~85-90% sweet spot instead of saturating 100% under concurrent builds. 30 s a test:
// bun's 5 s default timed out healthy tests whenever the Mac was loaded, failing whole pushes and trains (21 Nov).
const testStep = (paths: string[]) => [
  "bun",
  "test",
  "--parallel=6",
  "--timeout",
  "30000",
  ...noteTestFile,
  ...paths,
];

const TEST_ROOTS = [
  "./apps/server/src/",
  "./scripts/",
  "./apps/web-relay/",
  "./apps/design/",
];
const voiceTestStep = (extraArgs: string[] = []) => [
  "bun",
  "test",
  // A fresh global per file, so the preload runs for each (`--parallel` below implies it).
  "--isolate",
  "--timeout",
  "60000",
  ...extraArgs,
  ...noteTestFile,
  `./${voice}/apps/server/`,
  `./${voice}/apps/stt-bench/`,
  `./${voice}/packages/`,
];

const BIOME = ["bun", "x", "--bun", "ultracite", "check"];
let steps: Record<string, string[]> = {
  biome: BIOME,
  cases: ["bun", "scripts/cases-check.ts"],
  "design types": ["bun", "x", "--bun", "tsc", "--noEmit", "-p", "apps/design"],
  fallow: ["bun", "x", "--bun", "fallow", "--fail-on-issues"],
  // The identity service's real test needs the models (its AGENTS.md); these need none.
  "identity test": [
    "python3",
    "-m",
    "unittest",
    "discover",
    "-s",
    `${voice}/apps/identity`,
    "-p",
    "test_contract.py",
  ],
  openapi: ["bun", `${voice}/apps/server/scripts/openapi.ts`, "--check"],
  "py compile": [
    "python3",
    "-m",
    "py_compile",
    `${voice}/apps/identity/test_app.py`,
  ],
  // Vendored skills are upstream text.
  scrub: ["bun", "scripts/scrub-check.ts", ":!.claude/skills"],
  test: testStep(TEST_ROOTS),
  types: ["bun", "x", "--bun", "tsc", "--noEmit"],
  // Replays his answered voices (on his Mac only) against the committed counts.
  "voice eval": [
    "bun",
    `${voice}/apps/server/scripts/eval-voices.ts`,
    "--check",
  ],
  "voice test": voiceTestStep(),
};

const xcodebuild = [
  "sh",
  "-c",
  `cd '${ios}' && xcodegen generate --quiet && xcodebuild -project Life.xcodeproj -scheme Life -destination 'generic/platform=iOS Simulator' -derivedDataPath '${process.cwd()}/.build/DerivedData' -jobs 8 -skipPackagePluginValidation -quiet build CODE_SIGNING_ALLOWED=NO ARCHS=arm64 ONLY_ACTIVE_ARCH=YES COMPILER_INDEX_STORE_ENABLE=NO`,
];
// The phone, the Mac helper and Life.app build on a Mac only, and only when a branch touches them or what they
// read; otherwise the gate says it skipped them. The Android app is parked: its own gradle build, outside the gate.
const macSteps: Record<string, string[]> = {
  "debug previews": [
    "awk",
    debugOnlyPreviews,
    ...new Bun.Glob(`${ios}/**/*.swift`).scanSync(),
  ],
  // Life.app's Swift (Sparkle fetched first, as `scripts/app.ts` does).
  "swift build life": [
    "sh",
    "-c",
    `bun scripts/app.ts --sparkle && swift build --jobs 8 --package-path ${lifeMac} --scratch-path .build/life-mac --cache-path '${spmCache}' --quiet`,
  ],
  "swift format": [
    "swift",
    "format",
    "lint",
    "--strict",
    "--recursive",
    "--parallel",
    ios,
    mac,
    lifeMac,
  ],
  "swift test": [
    "swift",
    "test",
    "--jobs",
    "8",
    "--package-path",
    `${ios}/Kit`,
    "--scratch-path",
    ".build/kit",
    "--cache-path",
    spmCache,
    "--quiet",
  ],
  // Every test target of Life.app: what it decodes (`LifeAppWire`, against the fixtures the server's tests write) and its
  // rules (`LifeAppCore`); after the build, so Sparkle is there.
  "swift test life": [
    "swift",
    "test",
    "--jobs",
    "8",
    "--package-path",
    lifeMac,
    "--scratch-path",
    ".build/life-mac",
    "--cache-path",
    spmCache,
    "--quiet",
  ],
  "swift test mac": [
    "swift",
    "test",
    "--jobs",
    "8",
    "--package-path",
    mac,
    "--scratch-path",
    ".build/mac-quiet",
    "--cache-path",
    spmCache,
    "--quiet",
  ],
  xcodebuild,
};
// And every server file the phone's tests read by path (ContractTests' mirrored enums): a change there can break them.
const inputs = checkInputsOf(readSwiftTestReads());
const { isSwiftRead } = inputs;
// The steps that read his data outside the tree: a clean tree that passed (as fully as this run would) runs only these
// again (`--unless-passed`, below).
const LIVE = ["cases", "scrub", "voice eval"];
// Without main to compare with (a clone with no origin), every step runs.
const base = await Bun.$`git merge-base origin/main HEAD`.nothrow().quiet();
const baseRef = base.exitCode === 0 ? base.text().trim() : "";
const changed = baseRef
  ? (
      await Bun.$`git diff --name-only ${baseRef}; git ls-files --others --exclude-standard`.text()
    ).split("\n")
  : null;
// A scoped run: affected TS tests via `bun test --changed`, non-import edge tests, lint and types on what changed, and live steps (check-scope.ts).
const files = (changed ?? []).filter(Boolean);
const scope = full || !changed ? null : scopeOf(files);
if (scope) {
  steps = scopedSteps(steps, files, scope, {
    baseRef,
    isPresent: existsSync,
    live: LIVE,
    testRoots: TEST_ROOTS,
    testStep,
    voiceTestStep,
  });
}
// Each test file the push adds runs 10 times and each it edits 3, so a flaky one fails its own push (scripts/flaky-tests.ts).
const isTestFile = (f: string) =>
  (f.endsWith(".test.ts") || f.endsWith(".test.tsx")) && existsSync(f);
const changedTests = files.filter(isTestFile);
const addedTests = new Set(
  base.exitCode === 0
    ? (
        await Bun.$`git diff --name-only --diff-filter=A ${base.text().trim()}; git ls-files --others --exclude-standard`.text()
      )
        .split("\n")
        .filter(isTestFile)
    : []
);
if (full && changedTests.length > 0) {
  steps["changed tests repeated"] = [
    "bun",
    "scripts/flaky-tests.ts",
    ...changedTests.filter((f) => !addedTests.has(f)),
    "--new",
    ...changedTests.filter((f) => addedTests.has(f)),
  ];
}
// the matter eval spends model calls (about a minute): only for a diff touching the observer, its filter or their
// prompts, never in `LIVE` (a tree that passed does not run it again).
if (files.some((f) => MATTER_EVAL_READS.test(f))) {
  steps["attention eval"] = ["bun", "scripts/eval-matters.ts", "--check"];
}
const why = swiftSkipReason({
  changed,
  full: fullFlag,
  isSwiftRead,
  landing,
});
const tree = readCleanTree(".");
const swift = why === null;
const run = { full, platform: process.platform, swift };
const passed =
  tree !== null &&
  process.argv.includes("--unless-passed") &&
  hasPassed(".", tree, run);
if (scope && !passed) {
  console.log(
    `- scoped to the diff: ${Object.keys(steps).join(", ")}${scope.changed ? ` (changed vs ${baseRef.slice(0, 8)})` : ""}`
  );
}
if (passed) {
  console.log(`- tree ${tree.slice(0, 12)} passed: only ${LIVE.join(", ")}`);
  for (const name of Object.keys(steps)) {
    if (!LIVE.includes(name)) {
      delete steps[name];
    }
  }
} else if (swift) {
  // The Swift builds and tests and xcodebuild each take every core: one after another, so they and the server tests are not
  // all starved at once (load 188 with 0% idle at a landing, 21 Nov). On a diff-aware landing (not --full), run only the
  // Swift packages touched by the diff (wire/contract changes still run all 5).
  const ALL_SERIAL = [
    "swift test",
    "swift test mac",
    "swift build life",
    "swift test life",
    "xcodebuild",
  ];
  const SERIAL = ALL_SERIAL.filter(
    (name) =>
      fullFlag || !changed || files.some(inputs[name as keyof typeof inputs])
  );
  for (const [name, cmd] of Object.entries(macSteps)) {
    if (!ALL_SERIAL.includes(name)) {
      steps[name] = cmd;
    }
  }
  for (const name of SERIAL) {
    steps[name] = macSteps[name] as string[];
  }
  for (const name of ALL_SERIAL) {
    if (!SERIAL.includes(name)) {
      console.log(`- ${name}: skipped, untouched Swift target`);
    }
  }
} else {
  // A push touching the phone compiles it once, landing or not: a Swift error otherwise reaches main's next OTA.
  if (process.platform === "darwin" && files.some(isPhoneFile)) {
    steps.xcodebuild = xcodebuild;
  }
  for (const name of Object.keys(macSteps)) {
    if (!steps[name]) {
      console.log(`- ${name}: skipped, ${why}`);
    }
  }
}

// Only the current failures stay in derived/check, and the flaky tests' log.
await Promise.all(
  (existsSync("derived/check") ? readdirSync("derived/check") : [])
    .filter((entry) => entry !== "flaky.jsonl")
    .map((entry) =>
      rm(`derived/check/${entry}`, { force: true, recursive: true })
    )
);

// Wall-clock limits, so no step holds the machine-wide lock for good: about four times the slowest run seen on the
// loaded Mac (tests 155 s, the Swift chain 429 s, 28 Nov). The repeated runs of the changed test files grow with the
// diff: a landing of many batches changed 128 files and outlived 10 minutes (9 Dec).
const limitMinutes = (name: string) => {
  if (
    [
      "swift build life",
      "swift test",
      "swift test life",
      "swift test mac",
      "xcodebuild",
      "changed tests repeated",
      "attention eval",
    ].includes(name)
  ) {
    return 30;
  }
  if (name === "test") {
    return 5;
  }
  if (name === "voice test") {
    return 6;
  }
  return 10;
};
// Per-worker stall cutoff: a Bun worker spinning synchronously on one test file (init.test.ts hung 4+ min while all 5
// sibling workers finished in 52 s on 9 Dec) fails fast instead of holding check.lock.land for the full step limit.
const workerStall = (name: string) => {
  if (name === "test") {
    return { maxMs: 150_000 };
  }
  if (name === "voice test") {
    return { maxMs: 180_000 };
  }
};
const started = performance.now();
const passes = stepPassesAt(".");
const swiftVersion =
  process.platform === "darwin" &&
  Object.keys(steps).some(
    (name) => name.startsWith("swift ") || name === "xcodebuild"
  )
    ? Bun.spawnSync(["swift", "--version"]).stdout.toString()
    : "";
const keyOf = (name: string, cmd: string[]) => {
  const matches = Object.entries(inputs).find(([step]) => step === name)?.[1];
  let extra = matches ? swiftVersion : "";
  if (name === "attention eval") {
    extra = existsSync(SETTINGS) ? readFileSync(SETTINGS, "utf8") : "";
  }
  return readStepKey(".", cmd, matches, extra);
};
const start = ([name, cmd]: [string, string[]]) => {
  const key = LIVE.includes(name) ? null : keyOf(name, cmd);
  const cached = key !== null && passes.has(key);
  return {
    cached,
    cmd,
    key,
    name,
    ...(cached
      ? {
          kill: () => undefined,
          result: Promise.resolve({ code: 0, output: "" }),
        }
      : startStep(
          cmd,
          limitMinutes(name) * 60_000,
          `${process.cwd()}/derived/check/running/${name}`,
          undefined,
          workerStall(name),
          `derived/check/running/${name}.log`
        )),
  };
};
// Swift builds/xcodebuild start after TS/Python checks pass: beside 26 bun test workers + tsc + fallow, Swift Testing's
// 60 s per-test limit timed out healthy Kit tests (e.g. UploadDriverTests, 3 retries / 11 min lost on 9 Dec), and
// failing fast on TS/lint saves the whole Swift compile. Attention eval still goes last.
const AFTER_TS = new Set([
  "swift build life",
  "swift test",
  "swift test life",
  "swift test mac",
  "xcodebuild",
]);
const LAST = "attention eval";
const procs = Object.entries(steps)
  .filter(([name]) => !AFTER_TS.has(name) && name !== LAST)
  .map(start);

// The test step's reruns of its failing files (flaky-tests.ts), stopped with the steps.
const reruns: (() => unknown)[] = [];

// A step leads its own process group and its descendants die with it (sh -> xcodebuild), so none is left holding a
// lock for the next run.
function killAll() {
  for (const kill of [...procs.map((p) => p.kill), ...reruns]) {
    kill();
  }
}

const judge = async ({
  name,
  result,
  key,
  cmd,
  cached,
}: (typeof procs)[number]) => {
  const { code, output } = await result;
  if (cached) {
    console.log(`✓ ${name} (inputs passed)`);
    return;
  }
  if (code === 0) {
    if (
      key &&
      !output.includes("matter eval skipped") &&
      key === keyOf(name, cmd)
    ) {
      passes.record(key);
    }
    console.log(
      `✓ ${name} (${((performance.now() - started) / 1000).toFixed(1)} s)`
    );
    // A passed attention eval's skips, which its PR must report (docs/operations.md, "Attention eval").
    for (const line of output.split("\n")) {
      if (line.startsWith("matter eval skipped")) {
        console.log(`  ${line}`);
      }
    }
    return;
  }
  // A test step failing only on files that pass alone twice, none of them the push's, is a flake: reported, let through.
  // The reruns wait for every other step (#2709), so a real failure in a file the push left alone fails the check
  // only once the rest (Swift included) is done; another step failing meanwhile still stops it at once.
  if (
    name === "test" &&
    code !== TIMED_OUT &&
    (await excuseFlaky(
      output,
      new Set(changedTests),
      (kill) => reruns.push(kill),
      Promise.allSettled(
        procs.filter((p) => p.name !== "test").map((p) => p.result)
      )
    ))
  ) {
    console.log(`✓ ${name}, its failures only flaky (filed as debt)`);
    return;
  }
  const log = `derived/check/running/${name}.log`;
  console.error(
    `✗ ${name} (full log: ${log})\n${output.trim().split("\n").slice(-20).join("\n")}`
  );
  killAll();
  process.exit(1);
};

// Detached steps no longer get the terminal's Ctrl-C, so pass it on.
process.on("SIGINT", () => {
  killAll();
  process.exit(130);
});

await Promise.all(procs.map(judge));
for (const entry of Object.entries(steps).filter(([name]) =>
  AFTER_TS.has(name)
)) {
  const proc = start(entry);
  procs.push(proc);
  // biome-ignore lint/performance/noAwaitInLoops: Swift targets use every core, so run sequentially.
  await judge(proc);
}
const last = steps[LAST];
if (last) {
  const proc = start([LAST, last]);
  procs.push(proc);
  await judge(proc);
}

// Recorded only when nothing changed while it ran.
if (!passed && tree && tree === readCleanTree(".")) {
  recordPassed(".", tree, run);
}
