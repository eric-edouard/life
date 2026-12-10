// `bun run check`: the single quality gate. Runs every step concurrently and fails fast.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { iso, realTime } from "@life/server/src/core/clock";
import { git, gitOut } from "@life/server/src/core/git";
import { exec } from "@life/server/src/core/proc";
import { parseScriptArgs } from "../shared/script-cli";
import {
  isNonProductionOnly,
  isPhoneFile,
  isPureMoveOf,
  nonProductionStepsOf,
  OWN_SKILLS,
  renamesOf,
  scopedSteps,
  scopeOf,
} from "./check-scope";
import {
  readSwiftTestReads,
  SWIFT_SERIAL,
  swiftTargetsOf,
} from "./check-swift-targets";
import {
  checkLaneOf,
  hasPassed,
  macPushTargetsOf,
  readCheckChanges,
  readCleanTree,
  recordPassed,
  swiftSkipReason,
} from "./check-trees";
import { confirmFlaky } from "./flaky-tests";
import { inHeavyLane } from "./heavy-lane";
import { startStep, TIMED_OUT } from "./run-step";

// A landing (`HEAVY_LANE=land`) runs the whole TS/Python check and runs Swift when the diff touches Swift or what it
// reads (`isSwiftRead`); `--full` runs everything unconditionally, Swift included. Any other run is scoped to the
// branch's diff (check-scope.ts). An already-passed clean tree (`--unless-passed`) takes the light lane before queuing,
// since it only runs the fast live steps.
const landing =
  process.env.HEAVY_LANE === "land" || process.env.LIFE_CHECK_LANDING === "1";
const { values: cli } = parseScriptArgs({
  options: {
    full: { type: "boolean" },
    "unless-passed": { type: "boolean" },
  },
  usage: "Usage: bun scripts/gates/check.ts [--full] [--unless-passed]",
});
const fullFlag = Boolean(cli.full);
const unlessPassed = Boolean(cli["unless-passed"]);
const full = landing || fullFlag;
const spmCache = join(homedir(), "Library/Caches/life-spm");

const voice = "apps/voice";
const ios = `${voice}/apps/ios`;
const mac = `${voice}/apps/mac-quiet`;
const lifeMac = "apps/mac";
const MATTER_EVAL_READS =
  /^(apps\/server\/src\/memory\/matters\/matter-(observer|observer-actions|filter)\.ts|prompts\/memory-matter-)/;
const AFTER_TS: ReadonlySet<string> = new Set(SWIFT_SERIAL);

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
const noteTestFile = ["--preload", "./scripts/gates/note-test-file.ts"];
// 6 workers on default pushes (up to 3 concurrent jobs) keeps Mac in the ~85-90% sweet spot; 8 on landing
// (sole heavy-lane job) cuts ~8.6 s off the full suite without oversubscribing. 30 s a test:
// bun's 5 s default timed out healthy tests whenever the Mac was loaded, failing whole pushes and trains (21 Nov).
const testStep = (paths: string[]) => [
  "bun",
  "test",
  `--parallel=${landing ? 8 : 6}`,
  "--timeout",
  "30000",
  ...noteTestFile,
  ...paths,
];

const TEST_ROOTS = [
  "./apps/server/src/",
  "./scripts/",
  "./apps/web-relay/",
  "./apps/push-relay/",
  "./apps/design/",
];
const voiceTestStep = (extraArgs: string[] = []) => [
  "bun",
  "test",
  // A fresh global per file, so the preload runs for each (`--parallel` implies `--isolate`).
  // On landing (sole heavy-lane job), 4 workers cut ~33 s off; default pushes stay sequential so 3 concurrent jobs don't oversubscribe.
  landing ? "--parallel=4" : "--isolate",
  "--timeout",
  "60000",
  ...extraArgs,
  ...noteTestFile,
  `./${voice}/apps/server/`,
  `./${voice}/apps/stt-bench/`,
  `./${voice}/packages/`,
];

mkdirSync(".build", { recursive: true });
const BIOME = ["bun", "x", "--bun", "ultracite", "check"];
let steps: Record<string, string[]> = {
  // Never rises against the merge base, nor holds a row past due or naming a closed issue (scripts/gates/baselines.ts).
  baselines: ["bun", "scripts/gates/baselines.ts"],
  biome: BIOME,
  cases: ["bun", "scripts/gates/cases-check.ts"],
  "design types": [
    "bun",
    "x",
    "--bun",
    "tsc",
    "--noEmit",
    "-p",
    "apps/design",
    "--incremental",
    "--tsBuildInfoFile",
    ".build/tsc-design.tsbuildinfo",
  ],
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
  // Every Python file compiles: the identity service and the benches' local runners (their models are not in the gate).
  "py compile": [
    "python3",
    "-m",
    "py_compile",
    ...new Bun.Glob(`${voice}/apps/{identity,stt-bench}/**/*.py`).scanSync(),
  ],
  // Vendored skills are upstream text; Life's own skills are scrubbed.
  scrub: [
    "bun",
    "scripts/gates/scrub-check.ts",
    ...readdirSync(".claude/skills")
      .filter((skill) => !OWN_SKILLS.includes(skill))
      .map((skill) => `:!.claude/skills/${skill}`),
  ],
  test: testStep(TEST_ROOTS),
  types: [
    "bun",
    "x",
    "--bun",
    "tsc",
    "--noEmit",
    "--incremental",
    "--tsBuildInfoFile",
    ".build/tsc.tsbuildinfo",
  ],
  // Replays his answered voices (on his Mac only) against the committed counts.
  "voice eval": [
    "bun",
    `${voice}/apps/server/scripts/eval-voices.ts`,
    "--check",
  ],
  "voice test": voiceTestStep(),
  // Every push, whatever it touches: no host leaves unnamed (SECURITY.md "What leaves the Mac").
  "what leaves": testStep(["./scripts/gates/what-leaves.test.ts"]),
};

// Each run gets its own temp folder, removed when it ends: tests that leak temp folders had grown the shared $TMPDIR to
// about a million entries, and every mkdtemp in it took seconds, so the desk runtime tests hung past the 5-minute limit
// (10 Dec 2026). Set before the non-production steps, which run tests too.
const runTmp = mkdtempSync("/private/tmp/life-check-");
process.env.TMPDIR = `${runTmp}/`;
process.on("exit", () => rmSync(runTmp, { force: true, recursive: true }));

// Non-production diffs (workflows, merging, gating, docs, rules, hooks, tools, dev scripts) never queue in the heavy
// lane and never run the apps' checks, even on a landing push (`--full` still runs everything): what they run is
// check-scope.ts's `nonProductionStepsOf` (scrub, what leaves, baselines; gate code's lint, types and tests).
if (!fullFlag) {
  const { baseRef: npBase, changed } = readCheckChanges(".");
  const diffFiles = (changed ?? []).filter(Boolean);
  if (isNonProductionOnly(diffFiles)) {
    const fast = nonProductionStepsOf(steps, diffFiles, {
      baseRef: npBase,
      isPresent: existsSync,
      testStep,
    });
    const labels = Object.keys(fast);
    console.log(
      labels.length > 0
        ? `- non-production diff: ${labels.join(", ")} (skipped heavy lane and the apps' checks)`
        : "- non-production diff: skipped checks"
    );
    for (const [name, cmd] of Object.entries(fast)) {
      const stepStarted = performance.now();
      // biome-ignore lint/performance/noAwaitInLoops: fast non-production steps run sequentially
      const res = await exec(cmd);
      if (res.stdout) {
        process.stdout.write(res.stdout);
      }
      if (res.stderr) {
        process.stderr.write(res.stderr);
      }
      if (res.code !== 0) {
        console.error(`✗ ${name} failed`);
        process.exit(1);
      }
      console.log(
        `✓ ${name} (${((performance.now() - stepStarted) / 1000).toFixed(1)} s)`
      );
    }
    process.exit(0);
  }
}

// Before queueing: lint and types on the diff (about 10 s, outside the lane), so a trivial error fails at once instead
// of after minutes in the queue (10 Dec: 24 of 50 failed landings died within 30 s, after queueing). Not for an
// already-passed tree, which takes the light lane. Guarded by LIFE_CHECK_PREFLIGHT_DONE (not HEAVY_HELD) so callers
// that wrap check.ts in heavy.sh still run preflight once.
const lane = checkLaneOf(".", {
  full: fullFlag,
  landing,
  unlessPassed,
});
if (!process.env.LIFE_CHECK_PREFLIGHT_DONE) {
  if (lane !== "light") {
    const { baseRef, changed } = readCheckChanges(".");
    if (changed) {
      // A diff too broad to scope (a dependency, a config) lints and types everything.
      const quickScope = scopeOf(changed);
      const quick = quickScope
        ? scopedSteps(steps, changed, quickScope, {
            baseRef,
            isPresent: existsSync,
            live: [],
            testRoots: TEST_ROOTS,
            testStep,
            voiceTestStep,
          })
        : steps;
      for (const name of ["biome", "types", "design types"]) {
        const cmd = quick[name];
        if (!cmd) {
          continue;
        }
        // biome-ignore lint/performance/noAwaitInLoops: fail fast in order before queueing
        const res = await exec(cmd, { timeout: 120_000 });
        if (res.code !== 0) {
          if (res.stdout) {
            process.stdout.write(res.stdout);
          }
          if (res.stderr) {
            process.stderr.write(res.stderr);
          }
          console.error(`✗ preflight ${name} failed: fix it before queueing.`);
          process.exit(1);
        }
      }
    }
  }
  process.env.LIFE_CHECK_PREFLIGHT_DONE = "1";
}
if (!process.env.HEAVY_HELD) {
  // Keep landing coverage when an already-passed tree queues in light, even if it changes while waiting.
  process.env.LIFE_CHECK_LANDING = landing ? "1" : "";
  await inHeavyLane(lane);
}

const xcodebuild = [
  "sh",
  "-c",
  `cd '${ios}' && xcodegen generate --quiet && xcodebuild -project Life.xcodeproj -scheme Life -destination 'generic/platform=iOS Simulator' -derivedDataPath '${process.cwd()}/.build/DerivedData' -jobs 8 -skipPackagePluginValidation -quiet build CODE_SIGNING_ALLOWED=NO ARCHS=arm64 ONLY_ACTIVE_ARCH=YES COMPILER_INDEX_STORE_ENABLE=NO`,
];
// The phone, the Mac helper and Life.app build on a Mac only, and only when a branch touches them or what they
// read; otherwise the gate says it skipped them. The Android app is parked: its own gradle build, outside the gate.
// LifeDev, the phone's slim dev variant (project.yml), is the Life target's sources under DEV_VARIANT: the gate builds
// Life alone, and the variant's few `#if DEV_VARIANT` lines build when `install-phone-ota.ts --dev` makes it.
const macSteps: Record<
  (typeof SWIFT_SERIAL)[number] | "debug previews" | "swift format",
  string[]
> = {
  "debug previews": [
    "awk",
    debugOnlyPreviews,
    ...new Bun.Glob(`${ios}/**/*.swift`).scanSync(),
  ],
  // Life.app's Swift (Sparkle fetched first, as `scripts/packaging/app.ts` does).
  "swift build life": [
    "sh",
    "-c",
    `bun scripts/packaging/app.ts --sparkle && swift build --jobs 8 --package-path ${lifeMac} --scratch-path .build/life-mac --cache-path '${spmCache}' --quiet`,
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
    "sh",
    "-c",
    `swift test --jobs 8 --package-path ${ios}/LifeWire --scratch-path .build/life-wire --cache-path '${spmCache}' --quiet && swift test --jobs 8 --package-path ${ios}/Kit --scratch-path .build/kit --cache-path '${spmCache}' --quiet`,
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
const { targets, isSwiftRead } = swiftTargetsOf(readSwiftTestReads());
// The steps that read his data outside the tree: a clean tree that passed (as fully as this run would) runs only these
// again (`--unless-passed`, below).
const LIVE = ["baselines", "cases", "scrub", "voice eval"];
// Without main to compare with (a clone with no origin), every step runs.
const { baseRef, changed } = readCheckChanges(".");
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
// Each test file the push adds runs 10 times and each it edits 3, so a flaky one fails its own push (scripts/gates/flaky-tests.ts).
const isTestFile = (f: string) =>
  (f.endsWith(".test.ts") || f.endsWith(".test.tsx")) && existsSync(f);
const changedTests = files.filter(isTestFile);
const addedTests = new Set(
  baseRef === ""
    ? []
    : [
        ...gitOut(".", [
          "diff",
          "--name-only",
          "--diff-filter=A",
          baseRef,
        ]).split("\n"),
        ...gitOut(".", ["ls-files", "--others", "--exclude-standard"]).split(
          "\n"
        ),
      ].filter(isTestFile)
);
// A test file that only moved (renamed, its body unchanged but for imports) runs once, in the test step (check-scope.ts).
const movedTests = new Set(
  baseRef === ""
    ? []
    : renamesOf(
        gitOut(".", ["diff", "-M", "--name-status", "--diff-filter=R", baseRef])
      )
        .filter(
          ({ from, similarity, to }) =>
            isTestFile(to) &&
            isPureMoveOf(
              similarity,
              git(".", ["show", `${baseRef}:${from}`]).stdout.toString(),
              readFileSync(to, "utf8")
            )
        )
        .map(({ to }) => to)
);
const repeatedTests = changedTests.filter((f) => !movedTests.has(f));
if (full && repeatedTests.length > 0) {
  steps["changed tests repeated"] = [
    "bun",
    "scripts/gates/flaky-tests.ts",
    ...repeatedTests.filter((f) => !addedTests.has(f)),
    "--new",
    ...repeatedTests.filter((f) => addedTests.has(f)),
  ];
}
if (movedTests.size > 0) {
  console.log(`- ${movedTests.size} moved test files run once`);
}
// Matter attention eval spends model calls: only on a branch push touching the observer, its filter, or their prompts
// beyond import-only edits (e.g. folder moves); never on landing.
const isImportOnlyVsBase = (file: string) => {
  if (!(baseRef && existsSync(file))) {
    return false;
  }
  const prev = git(".", ["show", `${baseRef}:${file}`]);
  return (
    prev.exitCode === 0 &&
    isPureMoveOf(0, prev.stdout.toString(), readFileSync(file, "utf8"))
  );
};
if (
  !landing &&
  files.some(
    (f) =>
      MATTER_EVAL_READS.test(f) &&
      !(f.startsWith("prompts/") && !existsSync(f)) &&
      !isImportOnlyVsBase(f)
  )
) {
  steps["attention eval"] = ["bun", "scripts/evals/matter-eval.ts", "--check"];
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
const passed = tree !== null && unlessPassed && hasPassed(".", tree, run);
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
  const SERIAL = SWIFT_SERIAL.filter(
    (name) => fullFlag || !changed || files.some(targets[name])
  );
  for (const [name, cmd] of Object.entries(macSteps)) {
    if (!AFTER_TS.has(name)) {
      steps[name] = cmd;
    }
  }
  for (const name of SERIAL) {
    steps[name] = macSteps[name];
  }
  for (const name of SWIFT_SERIAL) {
    if (!SERIAL.includes(name)) {
      console.log(`- ${name}: skipped, untouched Swift target`);
    }
  }
} else {
  // A push touching the phone compiles it once, landing or not: a Swift error otherwise reaches main's next OTA.
  if (process.platform === "darwin" && files.some(isPhoneFile)) {
    steps.xcodebuild = xcodebuild;
  }
  // And one touching the Mac's Swift (Life.app, the voice's Mac helper) builds and tests it: minutes, not the phone's chain.
  for (const name of macPushTargetsOf(files, targets)) {
    steps[name] = macSteps[name];
  }
  // A landing lints every Swift file whatever its diff touches (seconds): main never holds a file the next Swift push fails on.
  if (process.platform === "darwin" && landing) {
    steps["swift format"] = macSteps["swift format"];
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
    AFTER_TS.has(name) ||
    ["changed tests repeated", "attention eval"].includes(name)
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
// Busy descendants extend the worker deadline; the worker's own CPU does not hide a synchronous spin (#2820).
const workerStall = (name: string) => {
  if (name === "test") {
    return { maxMs: 150_000 };
  }
  if (name === "voice test") {
    return { maxMs: 180_000 };
  }
};
const started = performance.now();
const testReports = new Map<string, string>();
const start = ([name, cmd]: [string, string[]]) => {
  if (cmd[0] === "bun" && cmd[1] === "test") {
    const report = `${process.cwd()}/derived/check/${name}-${crypto.randomUUID()}.xml`;
    testReports.set(name, report);
    cmd = [...cmd, "--reporter=junit", `--reporter-outfile=${report}`];
  }
  return {
    name,
    startedAt: performance.now(),
    ...startStep(
      cmd,
      limitMinutes(name) * 60_000,
      `${process.cwd()}/derived/check/running/${name}`,
      undefined,
      workerStall(name),
      `derived/check/running/${name}.log`
    ),
  };
};
// Swift builds/xcodebuild start after TS/Python checks pass: beside 26 bun test workers + tsc + fallow, Swift Testing's
// 60 s per-test limit timed out healthy Kit tests (e.g. UploadDriverTests, 3 retries / 11 min lost on 9 Dec), and
// failing fast on TS/lint saves the whole Swift compile. Attention eval still goes last.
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

// Each step's time, one line a step, so a slow or slowing step shows (derived/check/timings.jsonl).
const recordTiming = (name: string, code: number, startedAt: number) => {
  mkdirSync("derived/check", { recursive: true });
  appendFileSync(
    "derived/check/timings.jsonl",
    `${JSON.stringify({ at: iso(realTime()), code, name, seconds: Number(((performance.now() - startedAt) / 1000).toFixed(1)) })}\n`
  );
};
// The steps whose failures may be flakes (`confirmFlaky`): the server's tests and voice's.
const isTestStep = (name: string) => name === "test" || name === "voice test";

const judge = async ({ name, result, startedAt }: (typeof procs)[number]) => {
  const { code, output } = await result;
  recordTiming(name, code, startedAt);
  const reportPath = testReports.get(name);
  const report =
    isTestStep(name) && reportPath
      ? await Bun.file(reportPath)
          .text()
          .catch(() => "")
      : "";
  // Per-file times, and a file over 5 s alone fails the step (rule 13; scripts/gates/slow-tests.ts).
  // Wait for sibling parallel steps before timing any file "alone" so CPU load from voice test / fallow doesn't inflate it.
  if (code === 0 && report) {
    await Promise.allSettled(
      procs.filter((p) => p.name !== name).map((p) => p.result)
    );
  }
  const slow =
    code === 0 && report
      ? await exec(["bun", "scripts/gates/slow-tests.ts", String(reportPath)])
      : undefined;
  if (reportPath) {
    await Bun.file(reportPath)
      .delete()
      .catch(() => undefined);
  }
  if (slow && slow.code !== 0) {
    console.error(`✗ ${name}: slow test files\n${slow.stderr.trim()}`);
    killAll();
    process.exit(1);
  }

  if (code === 0) {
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
  // A test step failing only on files that pass alone twice, none of them the push's, is a flake: logged on #3004 and
  // still failing, until the push deletes it (rule 13). The reruns wait for every other step (#2709), so a real failure
  // in a file the push left alone fails the check only once the rest (Swift included) is done; another step failing
  // meanwhile still stops it at once.
  if (
    isTestStep(name) &&
    code !== TIMED_OUT &&
    (await confirmFlaky(
      output,
      new Set(changedTests),
      (kill) => reruns.push(kill),
      Promise.allSettled(
        procs.filter((p) => p.name !== name).map((p) => p.result)
      ),
      report
    ))
  ) {
    console.error(
      `✗ ${name}: its failures are flaky (they pass alone twice): delete those files in this push, their cases re-homed (rule 13, logged on #3004)`
    );
    killAll();
    process.exit(1);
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
