// `bun run check`: the single quality gate. Runs every step concurrently and fails fast.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { MIN } from "@life/server/src/core/clock";
import { git, gitOut } from "@life/server/src/core/git";
import { parseScriptArgs } from "../shared/script-cli";
import { checkCommands, TEST_ROOTS } from "./check-commands";
import { INTERRUPTED_CHECK, isInterruptedStep } from "./check-interruption";
import {
  beginCheckAttempt,
  execAndRecord,
  finishCheckAttempt,
  markCheckWaveStarted,
} from "./check-outcome";
import {
  createAbortController,
  createWaveJudge,
  runNonProductionSteps,
  workerStallOf,
} from "./check-runner";
import {
  isNonProductionOnly,
  isPhoneFile,
  isPureMoveOf,
  isScriptsIsolatedLanding,
  nonProductionStepsOf,
  scopedSteps,
  scopeOf,
  testRootsOf,
} from "./check-scope";
import { SWIFT_SERIAL, swiftTargetsOf } from "./check-swift-targets";
import {
  affectedRun,
  checkLaneOf,
  hasPassed,
  macPushTargetsOf,
  proofKey,
  proofMissReasonOf,
  readCheckChanges,
  readCleanTree,
  recordPassed,
  reusablePreflightOf,
  swiftSkipReason,
} from "./check-trees";
import { inHeavyLane, STALE_CHECK_PASS } from "./heavy-lane";
import { hostedGroups } from "./hosted-check";
import { readHostedProof } from "./hosted-proof";
import { startStep } from "./run-step";
import { prepareTestTimings } from "./slow-tests";
import { swiftGateStepsOf } from "./swift-check-steps";

const checkEnvironment = process.env;
Reflect.deleteProperty(checkEnvironment, "FORCE_COLOR");
Reflect.deleteProperty(checkEnvironment, "CLICOLOR_FORCE");

// Both publishers use the same selector. Explicit full always executes.
// An already-passed clean tree takes the light lane before queuing.
const landing =
  checkEnvironment.HEAVY_LANE === "land" ||
  checkEnvironment.LIFE_CHECK_LANDING === "1";
const { values: cli } = parseScriptArgs({
  options: {
    full: { type: "boolean" },
    promotion: { type: "boolean" },
    "unless-passed": { type: "boolean" },
  },
  usage:
    "Usage: bun scripts/gates/check.ts [--full | --promotion] [--unless-passed]",
});
// Promotion selects every full step, less the hosted groups the promoter verified on this exact commit
// (LIFE_PROMOTION_GROUPS, set only by scripts/doors/promotion.ts). Private and live steps always run here.
const isPromotion = Boolean(cli.promotion);
const promotedGroups: string[] = isPromotion
  ? (checkEnvironment.LIFE_PROMOTION_GROUPS ?? "").split(",").filter(Boolean)
  : [];
const fullFlag: boolean = Boolean(cli.full) || isPromotion;
const unlessPassed = Boolean(cli["unless-passed"]);
const full = fullFlag;
const STEP_MINUTES = { deferred: 30, other: 10, test: 5, voice: 6 } as const;
const MATTER_EVAL_READS =
  /^(?<capture1>apps\/server\/src\/memory\/matters\/matter-(?<capture2>observer|observer-actions|filter)\.ts|prompts\/memory-matter-)/u;
const AFTER_TS: ReadonlySet<string> = new Set([...SWIFT_SERIAL, "periphery"]);

mkdirSync(".build", { recursive: true });
await prepareTestTimings();
const commands = checkCommands(landing);
const { macSteps, testStep, voiceTestStep } = commands;
let { steps } = commands;
const runTmp = mkdtempSync(join(tmpdir(), "life-check-"));
checkEnvironment.TMPDIR = `${runTmp}/`;
checkEnvironment.LIFE_CHECK_RUN_TMP = runTmp;
const abort = createAbortController(runTmp);
const exitCheck = (code: number): never => process.exit(code);

// Non-production diffs never queue in the heavy lane and never run the apps' checks, even on a landing push (`--full`
// still runs everything): what they run is `check-scope.ts`'s `nonProductionStepsOf`.
if (!fullFlag) {
  const { baseRef: npBase, changed } = readCheckChanges(".");
  const diffFiles = (changed ?? []).filter(Boolean);
  if (isNonProductionOnly(diffFiles)) {
    const clean = readCleanTree(".");
    await beginCheckAttempt({
      lane: "local",
      revision: clean,
      scope: "non_production",
    });
    const lightRun = affectedRun(npBase, diffFiles);
    await runNonProductionSteps(
      nonProductionStepsOf(steps, diffFiles, {
        baseRef: npBase,
        isPresent: existsSync,
        testStep,
      }),
      STEP_MINUTES,
      abort
    );
    if (
      clean !== null &&
      clean === readCleanTree(".") &&
      npBase === readCheckChanges(".").baseRef
    ) {
      recordPassed(".", clean, lightRun);
    }
    await finishCheckAttempt({
      adjudication: "accepted",
      code: 0,
      result: "passed",
      revision: clean,
    });
    process.exit(0);
  }
}

// Preflight fails lint/types before queueing.
// LIFE_CHECK_PREFLIGHT_DONE also prevents reruns when callers wrap check.ts in heavy.sh.
const lane = checkLaneOf(".", {
  full: fullFlag,
  landing,
  unlessPassed,
});
let initialLane: "landing" | "light" | "preflight" = "preflight";
if (landing) {
  initialLane = "landing";
} else if (lane === "light") {
  initialLane = "light";
}
let initialScope: "default" | "full" | "light_lane" = "default";
if (fullFlag) {
  initialScope = "full";
} else if (lane === "light") {
  initialScope = "light_lane";
}
await beginCheckAttempt({
  lane: initialLane,
  revision: readCleanTree("."),
  scope: initialScope,
});
if (!checkEnvironment.LIFE_CHECK_PREFLIGHT_DONE) {
  if (lane !== "light") {
    const { baseRef, changed } = readCheckChanges(".");
    if (changed) {
      // A diff too broad to scope (a dependency, a config) lints and types everything.
      const quickScope = scopeOf(changed);
      const quick =
        !full && quickScope
          ? scopedSteps(steps, changed, quickScope, {
              baseRef,
              live: [],
              testRoots: TEST_ROOTS,
              testStep,
              voiceTestStep,
            })
          : steps;
      const preflightTree = readCleanTree(".");
      // Re-read after the queue. An early pass can only defer work to the main check.
      const hosted =
        unlessPassed && !full && preflightTree !== null
          ? readHostedProof(gitOut(".", ["rev-parse", "HEAD"]), changed, {
              baseRef,
            })
          : undefined;
      const preflightSteps = [
        "biome",
        "types",
        "design types",
        "naming retirement",
      ]
        .filter((name) => hosted?.steps.has(name) !== true)
        .map((name) => [name, quick[name]] as const)
        .filter((entry): entry is [string, string[]] => Boolean(entry[1]));
      const results = await Promise.all(
        preflightSteps.map(async ([name, cmd]) => ({
          name,
          res: await execAndRecord(
            name,
            cmd,
            { env: { ...checkEnvironment }, timeout: 120_000 },
            { readTree: () => preflightTree, stage: "preflight" }
          ),
        }))
      );
      const checked: string[] = [];
      const failed: string[] = [];
      let isInterrupted = isPromotion;
      for (const { name, res } of results) {
        if (res.code === 0) {
          for (const line of res.stdout.split("\n")) {
            if (line.startsWith("listed:")) {
              process.stdout.write(`${line}\n`);
            }
          }
          process.stderr.write(name === "biome" ? res.stderr : "");
          checked.push(name);
        } else {
          if (res.stdout) {
            process.stdout.write(res.stdout);
          }
          if (res.stderr) {
            process.stderr.write(res.stderr);
          }
          console.error(`✗ preflight ${name} failed: fix it before queueing.`);
          failed.push(name);
          isInterrupted &&= isInterruptedStep(
            name,
            res.killed,
            `${res.stdout}\n${res.stderr}`
          );
        }
      }
      if (failed.length > 0) {
        if (failed.length > 1) {
          process.stderr.write(
            `✗ preflight failed (${failed.join(", ")}): fix them before queueing.\n`
          );
        }
        await finishCheckAttempt({
          adjudication: "rejected",
          code: 1,
          hasExecutedTests: false,
          lane: "preflight",
          result: "preflight_failed",
          revision: preflightTree,
        });
        exitCheck(isInterrupted ? INTERRUPTED_CHECK : 1);
      }
      if (preflightTree !== null && preflightTree === readCleanTree(".")) {
        checkEnvironment.LIFE_CHECK_PREFLIGHT_TREE = preflightTree + baseRef;
        checkEnvironment.LIFE_CHECK_PREFLIGHT_STEPS = checked.join(",");
      }
    }
  }
  checkEnvironment.LIFE_CHECK_PREFLIGHT_DONE = "1";
}
if (process.platform === "darwin" && !checkEnvironment.HEAVY_HELD) {
  // Keep landing coverage when an already-passed tree queues in light, even if it changes while waiting.
  checkEnvironment.LIFE_CHECK_LANDING = landing ? "1" : "";
  await inHeavyLane(lane, landing ? "land" : "");
}
let waveLane: "heavy" | "landing" | "light" = "heavy";
if (landing) {
  waveLane = "landing";
} else if (lane === "light") {
  waveLane = "light";
}
markCheckWaveStarted(waveLane);

// And every server file the phone's tests read by path (ContractTests' mirrored enums): a change there can break them.
const { targets, isSwiftRead } = swiftTargetsOf();
// The steps that read his data outside the tree: a clean tree that passed (as fully as this run would) runs only these
// again (`--unless-passed`, below).
const LIVE = ["baselines", "cases", "scrub", "voice eval", "attention eval"];
// Without main to compare with (a clone with no origin), every step runs.
const { baseRef, changed } = readCheckChanges(".");
// A scoped run: affected TS tests via `bun test --changed`, non-import edge tests, lint and types on what changed, and live steps (check-scope.ts).
const files = (changed ?? []).filter(Boolean);
const isScriptsLanding = !fullFlag && isScriptsIsolatedLanding(files);
const scope = fullFlag || !changed ? null : scopeOf(files);
const testRoots = await testRootsOf(TEST_ROOTS, scope ? changed : null);
steps.test = testStep(testRoots);

if (scope) {
  steps = scopedSteps(steps, files, scope, {
    baseRef,
    live: LIVE,
    testRoots,
    testStep,
    voiceTestStep,
  });
  if (isScriptsLanding) {
    steps["release tests"] = testStep(["./scripts/release/"]);
  }
}
// Re-evaluate affected prompts on publication as well as manual runs.
const isImportOnlyVsBase = (file: string): boolean => {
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
  files.some(
    (f: string): boolean =>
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
const run = { ...affectedRun(baseRef, files), full: fullFlag, swift };
const identity = tree === null ? "" : proofKey(".", tree, run);
const hasProof =
  !fullFlag && tree !== null && unlessPassed && hasPassed(".", tree, run);
// A cached pass can disappear while queued. A light slot never entitles us to run a heavy wave.
if (
  !hasProof &&
  process.platform === "darwin" &&
  checkEnvironment.HEAVY_LANE === "light"
) {
  exitCheck(STALE_CHECK_PASS);
}
const proofMiss = proofMissReasonOf({
  baseRef,
  full: fullFlag,
  hasProof,
  scope: run.scope,
  swift,
  tree,
  unlessPassed,
});
if (proofMiss.length > 0) {
  process.stdout.write(`- proof miss: ${proofMiss}\n`);
}
if (scope && !hasProof) {
  console.log(
    `- scoped to the diff (not --full): ${Object.keys(steps).join(", ")}${scope.changed ? ` (changed vs ${baseRef.slice(0, 8)})` : ""}`
  );
}
if (hasProof) {
  console.log(
    `- matched proof for ${tree.slice(0, 8)}. Rechecking ${LIVE.filter((name) => steps[name]).join(", ")}`
  );
  for (const name of Object.keys(steps)) {
    if (!LIVE.includes(name)) {
      Reflect.deleteProperty(steps, name);
    }
  }
} else if (swift) {
  // The Swift builds and tests and xcodebuild each take every core: one after another, so they and the server tests are not
  // all starved at once (load 188 with 0% idle at a landing, 21 Nov). On a diff-aware landing (not --full), run only the
  // Swift packages touched by the diff (wire/contract changes still run all 5).
  const SERIAL = SWIFT_SERIAL.filter(
    (
      name: "swift test" | "swift test mac" | "swift test life" | "xcodebuild"
    ): boolean => fullFlag || !changed || files.some(targets[name])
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
    steps.xcodebuild = macSteps.xcodebuild;
  }
  // And one touching the Mac's Swift (Life.app, the voice's Mac helper) builds and tests it: minutes, not the phone's chain.
  for (const name of macPushTargetsOf(files, targets)) {
    steps[name] = macSteps[name];
  }
  // A landing lints every Swift file whatever its diff touches (seconds): main never holds a file the next Swift push fails on.
  if (process.platform === "darwin" && landing && files.some(isSwiftRead)) {
    steps["swift format"] = macSteps["swift format"];
  }
  for (const name of Object.keys(macSteps)) {
    if (!steps[name]) {
      console.log(`- ${name}: skipped, ${why}`);
    }
  }
}

if (!hasProof) {
  Object.assign(steps, swiftGateStepsOf(changed, fullFlag));
}

if (isPromotion) {
  const proven = new Set(
    Object.entries(hostedGroups).flatMap(
      ([group, names]: [string, string[]]): string[] =>
        promotedGroups.includes(group) ? names : []
    )
  );
  const skipped = Object.keys(steps).filter(
    (name: string): boolean => !LIVE.includes(name) && proven.has(name)
  );
  for (const name of skipped) {
    Reflect.deleteProperty(steps, name);
  }
  process.stdout.write(
    `- promotion: ${promotedGroups.join(", ") || "no"} hosted groups verified on this commit (${skipped.length} steps); running ${Object.keys(steps).join(", ")}\n`
  );
}

if (
  !(hasProof || fullFlag) &&
  tree !== null &&
  (unlessPassed || checkEnvironment.LIFE_USE_HOSTED_PROOF === "1")
) {
  const headSha = gitOut(".", ["rev-parse", "HEAD"]);
  const hostedProof = readHostedProof(headSha, changed, { baseRef });
  if (hostedProof) {
    const skipped = Object.keys(steps).filter(
      (name: string): boolean =>
        !LIVE.includes(name) && hostedProof.steps.has(name)
    );
    for (const name of skipped) {
      Reflect.deleteProperty(steps, name);
    }
    if (skipped.length > 0) {
      process.stdout.write(
        `- hosted proof (run ${hostedProof.runId}, ${headSha.slice(0, 8)}): reusing ${hostedProof.groups.join(", ")} (${skipped.length} steps)\n`
      );
    }
  }
}

if (!hasProof) {
  const reused = reusablePreflightOf(
    tree === null ? tree : tree + baseRef,
    checkEnvironment.LIFE_CHECK_PREFLIGHT_TREE,
    checkEnvironment.LIFE_CHECK_PREFLIGHT_STEPS
  );
  steps = Object.fromEntries(
    Object.entries(steps).filter(
      ([name]: [string, string[]]): boolean => !reused.includes(name)
    )
  );
}

// Only the current failures stay in derived/check, alongside reusable timings and the flaky log.
await Promise.all(
  (existsSync("derived/check") ? readdirSync("derived/check") : [])
    .filter(
      (entry: string): boolean =>
        ![
          "flaky.jsonl",
          "timings.jsonl",
          "test-times.jsonl",
          "test-times.json",
          "voice-test-times.json",
        ].includes(entry)
    )
    .map(
      (entry: string): Promise<void> =>
        rm(`derived/check/${entry}`, { force: true, recursive: true })
    )
);

// Wall-clock limits, so no step holds the machine-wide lock for good: about four times the slowest run seen on the
// loaded Mac (tests 155 s, the Swift chain 429 s, 28 Nov).
const limitMinutes = (
  name: string
): (typeof STEP_MINUTES)[keyof typeof STEP_MINUTES] => {
  if (AFTER_TS.has(name) || name === "attention eval") {
    return STEP_MINUTES.deferred;
  }
  if (name === "test") {
    return STEP_MINUTES.test;
  }
  if (name === "voice test") {
    return STEP_MINUTES.voice;
  }
  return STEP_MINUTES.other;
};
const started = performance.now();
const testReports = new Map<string, string>();
const start = ([name, cmd]: [string, string[]]) => {
  if (cmd[0] === "bun" && cmd[1] === "test") {
    const report = `${process.cwd()}/derived/check/${name}-${crypto.randomUUID()}.xml`;
    testReports.set(name, report);
    cmd = [...cmd, "--reporter=junit", `--reporter-outfile=${report}`];
  }
  const step = startStep(
    cmd,
    limitMinutes(name) * MIN,
    `${process.cwd()}/derived/check/running/${name}`,
    undefined,
    workerStallOf(name),
    `derived/check/running/${name}.log`
  );
  abort.addKill(step.kill);
  return {
    kill: step.kill,
    name,
    result: step.result,
    startedAt: performance.now(),
  };
};
// Landing's secondary Bun test wave (`voice test`) runs after `test` frees the 12 cores.
const AFTER_MAIN_TESTS: ReadonlySet<string> =
  landing || full ? new Set(["voice test"]) : new Set();
// Swift follows TS/Python to avoid compiler contention and wasted builds; attention eval stays last.
const LAST = "attention eval";
const procs = Object.entries(steps)
  .filter(
    ([name]: [string, string[]]): boolean =>
      !(AFTER_TS.has(name) || AFTER_MAIN_TESTS.has(name) || name === LAST)
  )
  .map(start);

const judgeInWave = createWaveJudge({
  isPromotion,
  abort,
  checkTiming: fullFlag,
  started,
  testReports,
  tree,
});

await Promise.all(procs.map(judgeInWave(procs)));
// Landing's secondary Bun test wave (`voice test`) runs once `test` has freed the cores.
const postTest = Object.entries(steps).filter(
  ([name]: [string, string[]]): boolean => AFTER_MAIN_TESTS.has(name)
);
if (postTest.length > 0) {
  const postProcs = postTest.map(start);
  procs.push(...postProcs);
  await Promise.all(postProcs.map(judgeInWave(postProcs)));
}
// The two small Mac packages share eight compiler jobs; all other Swift stages remain serialized.
const after = Object.entries(steps).filter(
  ([name]: [string, string[]]): boolean => AFTER_TS.has(name)
);
const macEntries = after.filter(([name]: [string, string[]]): boolean =>
  ["swift test mac", "swift test life"].includes(name)
);
for (const entry of after) {
  if (["swift test mac", "swift test life"].includes(entry[0])) {
    if (entry !== macEntries[0]) {
      continue;
    }
    const macProcs = macEntries.map(start);
    procs.push(...macProcs);
    // biome-ignore lint/performance/noAwaitInLoops: one bounded Swift stage at a time
    await Promise.all(macProcs.map(judgeInWave(macProcs)));
  } else {
    const proc = start(entry);
    procs.push(proc);
    await judgeInWave([proc])(proc);
  }
}
const last = steps[LAST];
if (last) {
  const proc = start([LAST, last]);
  procs.push(proc);
  await judgeInWave([proc])(proc);
}

// Recorded only when nothing changed while it ran.
if (
  !hasProof &&
  tree !== null &&
  tree.length > 0 &&
  tree === readCleanTree(".") &&
  baseRef === readCheckChanges(".").baseRef &&
  identity === proofKey(".", tree, run)
) {
  recordPassed(".", tree, run);
}
let finalScope: "default" | "full" | "reuse" | "scoped" = "default";
if (hasProof) {
  finalScope = "reuse";
} else if (fullFlag) {
  finalScope = "full";
} else if (scope) {
  finalScope = "scoped";
}
await finishCheckAttempt({
  adjudication: hasProof ? "reused" : "accepted",
  code: 0,
  isReusedProof: hasProof,
  lane: waveLane,
  result: hasProof ? "reused" : "passed",
  revision: tree,
  scope: finalScope,
});
