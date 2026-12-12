// Step execution, process-group abort, and post-step judging for `scripts/gates/check.ts`.
import { mkdir, rm } from "node:fs/promises";
import process from "node:process";
import { MIN, SECOND } from "@life/server/src/core/clock";
import { recordStepOutcome } from "./check-outcome";
import { readCleanTree } from "./check-trees";
import { confirmFlaky } from "./flaky-tests";
import { createAbortGroup, startStep, TIMED_OUT } from "./run-step";

const STALL_MS = { other: 150_000, voice: 180_000 } as const;
const SLOW_CHECK_MINUTES = 10;
const LOG_TAIL_LINES = 20;

type KillFn = (signal?: NodeJS.Signals) => unknown;

interface StepOutput {
  code: number;
  output: string;
}

interface RunningStep {
  kill: KillFn;
  name: string;
  result: Promise<StepOutput>;
  startedAt: number;
}

interface AbortHandle {
  addKill: (kill: KillFn) => void;
  killAll: () => void;
}

/** Registers `exit`, `SIGINT`, and `SIGTERM` cleanup for active steps and the per-run temp folder. */
const createAbortController = (runTmp: string): AbortHandle => {
  const abort = createAbortGroup({ cleanDirsOnExit: true });
  abort.addDir(runTmp);
  return abort;
};

const failNonProduction = (name: string, output: string): never => {
  const tail = output.trim().split("\n").slice(-LOG_TAIL_LINES).join("\n");
  const suffix = tail ? `\n${tail}` : "";
  console.error(
    `✗ ${name} failed (full log: derived/check/running/${name}.log)${suffix}`
  );
  process.exit(1);
};

const startNonProductionStep = (
  entry: [string, string[]],
  stepMinutes: { other: number; test: number },
  abort: AbortHandle
): RunningStep => {
  const [name, cmd] = entry;
  const isBunTest = cmd[0] === "bun" && cmd[1] === "test";
  const step = startStep(
    cmd,
    (isBunTest ? stepMinutes.test : stepMinutes.other) * MIN,
    `${process.cwd()}/derived/check/running/${name}`,
    undefined,
    isBunTest ? { maxMs: STALL_MS.other } : undefined,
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

/** Runs non-production diff steps concurrently under process-group limits and stall protection. */
const runNonProductionSteps = async (
  fast: Record<string, string[]>,
  stepMinutes: { other: number; test: number },
  abort: AbortHandle
): Promise<never> => {
  const labels = Object.keys(fast);
  console.log(
    labels.length > 0
      ? `- non-production diff: ${labels.join(", ")} (skipped heavy lane and the apps' checks)`
      : "- non-production diff: skipped checks"
  );
  await rm("derived/check/running", { force: true, recursive: true });
  await mkdir("derived/check/running", { recursive: true });
  const npTree = readCleanTree(".");
  const npProcs = Object.entries(fast).map((entry) =>
    startNonProductionStep(entry, stepMinutes, abort)
  );
  let hasFailed = false;
  await Promise.all(
    npProcs.map(async ({ name, result, startedAt }): Promise<void> => {
      const res = await result;
      if (hasFailed) {
        return;
      }
      if (res.code !== 0) {
        hasFailed = true;
        abort.killAll();
        await recordStepOutcome(name, res.code, startedAt, () => npTree);
        failNonProduction(name, res.output);
      }
      await recordStepOutcome(name, res.code, startedAt, () => npTree);
      console.log(
        `✓ ${name} (${((performance.now() - startedAt) / SECOND).toFixed(1)} s)`
      );
    })
  );
  process.exit(0);
};

const workerStallOf = (name: string): { maxMs: number } | undefined => {
  if (name === "test" || name === "static tests") {
    return { maxMs: STALL_MS.other };
  }
  return name === "voice test" ? { maxMs: STALL_MS.voice } : undefined;
};

const isTestStep = (name: string): boolean =>
  name === "test" || name === "voice test" || name === "static tests";

const reportStepFailure = (
  name: string,
  output: string,
  isFlaky: boolean,
  slowFailure: StepOutput | undefined
): void => {
  const log = `derived/check/running/${name}.log`;
  if (slowFailure) {
    console.error(`✗ ${name}: slow test files\n${slowFailure.output.trim()}`);
  } else if (isFlaky) {
    console.error(
      `✗ ${name}: its failures are flaky (they pass alone twice): delete those files in this push, their cases re-homed (rule 13, logged on #3004; full log: ${log})`
    );
  } else {
    console.error(
      `✗ ${name} (full log: ${log})\n${output.trim().split("\n").slice(-LOG_TAIL_LINES).join("\n")}`
    );
  }
};

const reportStepSuccess = (
  name: string,
  output: string,
  started: number
): void => {
  console.log(
    `✓ ${name} (${((performance.now() - started) / SECOND).toFixed(1)} s)`
  );
  for (const line of output.split("\n")) {
    if (line.startsWith("matter eval skipped")) {
      console.log(`  ${line}`);
    }
  }
};

interface JudgeContext {
  abort: AbortHandle;
  changedTests: string[];
  started: number;
  testReports: Map<string, string>;
  tree: string | null;
}

interface JudgeState {
  hasDecisiveFailure: boolean;
  slowChecks: Promise<StepOutput | undefined>;
}

const runSlowIfSiblingsPassed = async (
  reportPath: string,
  siblings: RunningStep[],
  abort: AbortHandle,
  state: JudgeState
): Promise<StepOutput | undefined> => {
  const outcomes = await Promise.allSettled(
    siblings.map((p): Promise<StepOutput> => p.result)
  );
  const hasSiblingFailed = outcomes.some(
    (outcome) => outcome.status === "rejected" || outcome.value.code !== 0
  );
  if (hasSiblingFailed) {
    return undefined;
  }
  state.slowChecks = state.slowChecks.then((): Promise<StepOutput> => {
    const step = startStep(
      ["bun", "scripts/gates/slow-tests.ts", reportPath],
      SLOW_CHECK_MINUTES * MIN,
      `${process.cwd()}/derived/check/running/slow-tests`,
      undefined,
      undefined,
      "derived/check/running/slow-tests.log"
    );
    abort.addKill(step.kill);
    return step.result;
  });
  return state.slowChecks;
};

const readTestReport = async (
  input: { code: number; name: string; siblings: RunningStep[] },
  ctx: JudgeContext,
  state: JudgeState
): Promise<{
  report: string;
  slowFailure: StepOutput | undefined;
}> => {
  const reportPath = ctx.testReports.get(input.name);
  const hasReport = reportPath !== undefined && reportPath.length > 0;
  const report =
    isTestStep(input.name) && hasReport
      ? await Bun.file(reportPath)
          .text()
          .catch((): string => "")
      : "";
  const slow =
    input.code === 0 && report.length > 0 && hasReport
      ? await runSlowIfSiblingsPassed(
          reportPath,
          input.siblings,
          ctx.abort,
          state
        )
      : undefined;
  if (hasReport) {
    await Bun.file(reportPath)
      .delete()
      .catch((): undefined => undefined);
  }
  return { report, slowFailure: slow?.code === 0 ? undefined : slow };
};

const isFlakyStep = (
  input: {
    code: number;
    name: string;
    output: string;
    report: string;
    siblings: RunningStep[];
  },
  ctx: JudgeContext,
  state: JudgeState
): Promise<boolean> => {
  const canCheck =
    !state.hasDecisiveFailure &&
    input.code !== 0 &&
    isTestStep(input.name) &&
    input.code !== TIMED_OUT;
  if (!canCheck) {
    return Promise.resolve(false);
  }
  return confirmFlaky(
    input.output,
    new Set(ctx.changedTests),
    (kill: KillFn): void => ctx.abort.addKill(kill),
    Promise.allSettled(
      input.siblings.map(
        (p): Promise<{ code: number; output: string }> => p.result
      )
    ),
    input.report
  );
};

const finishJudgedStep = async (
  input: {
    finalCode: number;
    isFlaky: boolean;
    name: string;
    output: string;
    slowFailure: StepOutput | undefined;
    startedAt: number;
  },
  ctx: JudgeContext,
  state: JudgeState
): Promise<void> => {
  if (input.finalCode !== 0) {
    state.hasDecisiveFailure = true;
    ctx.abort.killAll();
  }
  await recordStepOutcome(
    input.name,
    input.finalCode,
    input.startedAt,
    () => ctx.tree
  );
  if (input.finalCode === 0) {
    reportStepSuccess(input.name, input.output, ctx.started);
    return;
  }
  reportStepFailure(input.name, input.output, input.isFlaky, input.slowFailure);
  process.exit(1);
};

/** Coordinates wave execution, JUnit slow-test gating, flaky confirmation, and fail-fast cancellation. */
const createWaveJudge = (
  ctx: JudgeContext
): ((wave: RunningStep[]) => (step: RunningStep) => Promise<void>) => {
  const state: JudgeState = {
    hasDecisiveFailure: false,
    slowChecks: Promise.resolve(undefined),
  };
  return (wave: RunningStep[]) =>
    async ({ name, result, startedAt }: RunningStep): Promise<void> => {
      const { code, output } = await result;
      if (state.hasDecisiveFailure) {
        return;
      }
      const siblings = wave.filter((p): boolean => p.name !== name);
      const { report, slowFailure } = await readTestReport(
        { code, name, siblings },
        ctx,
        state
      );
      const isFlaky = await isFlakyStep(
        { code, name, output, report, siblings },
        ctx,
        state
      );
      if (state.hasDecisiveFailure) {
        return;
      }
      await finishJudgedStep(
        {
          finalCode: slowFailure ? slowFailure.code : code,
          isFlaky,
          name,
          output,
          slowFailure,
          startedAt,
        },
        ctx,
        state
      );
    };
};

export {
  createAbortController,
  createWaveJudge,
  runNonProductionSteps,
  workerStallOf,
};
