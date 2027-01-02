// Step execution, process-group abort, and post-step judging for `scripts/gates/check.ts`.

import { mkdir, rm } from "node:fs/promises";
import process from "node:process";

import { MIN, SECOND } from "@life/server/src/core/clock";

import { INTERRUPTED_CHECK, isInterruptedStep } from "./check-interruption";
import { finishCheckAttempt, recordStepOutcome } from "./check-outcome";
import { readCleanTree } from "./check-trees";
import { LISTED_STEPS } from "./finding-classes";
import { createAbortGroup, startStep } from "./run-step";
import { fileTimesOf, persistSuiteTimings } from "./slow-tests";

const STALL_MS = { other: 150_000, voice: 180_000 } as const;
const SLOW_CHECK_MINUTES = 10;
const LOG_TAIL_LINES = 20;

type KillFn = (signal?: NodeJS.Signals) => unknown;

interface StepOutput {
  code: number;
  killed?: NodeJS.Signals | number;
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

const reportListedLines = (output: string): void => {
  for (const line of output.split("\n")) {
    if (line.startsWith("listed:")) {
      process.stdout.write(`${line}\n`);
    }
  }
};

const reportListedStepOutput = (
  name: string,
  code: number,
  output: string
): void => {
  const lines = output
    .split("\n")
    .map((line: string): string => line.trimEnd())
    .filter(Boolean);
  if (lines.length === 0) {
    process.stdout.write(`listed: ${name} exited ${code}\n`);
    return;
  }
  for (const line of lines.slice(-LOG_TAIL_LINES)) {
    process.stdout.write(
      `${line.startsWith("listed:") ? line : `listed: ${name}: ${line}`}\n`
    );
  }
};
const failNonProduction = (name: string, output: string): never => {
  const tail = output.trim().split("\n").slice(-LOG_TAIL_LINES).join("\n");
  const suffix = tail ? `\n${tail}` : "";
  process.stderr.write(
    `✗ ${name} failed (full log: derived/check/running/${name}.log)${suffix}\n`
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
): Promise<void> => {
  const labels = Object.keys(fast);
  process.stdout.write(
    `${
      labels.length > 0
        ? `- non-production diff: ${labels.join(", ")} (skipped heavy lane and the apps' checks)`
        : "- non-production diff: skipped checks"
    }\n`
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
      if (res.code !== 0 && LISTED_STEPS.has(name)) {
        await recordStepOutcome(name, res.code, startedAt, {
          readTree: () => npTree,
          stage: "non-production",
        });
        reportListedStepOutput(name, res.code, res.output);
        process.stdout.write(
          `✓ ${name} (${((performance.now() - startedAt) / SECOND).toFixed(1)} s, listed)\n`
        );
        return;
      }
      if (res.code !== 0) {
        hasFailed = true;
        abort.killAll();
        await recordStepOutcome(name, res.code, startedAt, {
          readTree: () => npTree,
          stage: "non-production",
        });
        await finishCheckAttempt({
          adjudication: "rejected",
          code: res.code,
          result: "failed",
          revision: npTree,
        });
        failNonProduction(name, res.output);
      }
      await recordStepOutcome(name, res.code, startedAt, {
        readTree: () => npTree,
        stage: "non-production",
      });
      reportListedLines(res.output);
      process.stdout.write(
        `✓ ${name} (${((performance.now() - startedAt) / SECOND).toFixed(1)} s)\n`
      );
    })
  );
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
  slowFailure: StepOutput | undefined
): void => {
  const log = `derived/check/running/${name}.log`;
  if (slowFailure) {
    process.stderr.write(
      `✗ ${name}: slow test files\n${slowFailure.output.trim()}\n`
    );
  } else {
    process.stderr.write(
      `✗ ${name} (full log: ${log})\n${output.trim().split("\n").slice(-LOG_TAIL_LINES).join("\n")}\n`
    );
  }
};

const formatStepDuration = (
  startedAt: number,
  waveStarted: number,
  now = performance.now()
): string => {
  const stepSeconds = ((now - startedAt) / SECOND).toFixed(1);
  if (startedAt - waveStarted < SECOND) {
    return `${stepSeconds} s`;
  }
  const waveSeconds = ((now - waveStarted) / SECOND).toFixed(1);
  return `${stepSeconds} s, wave +${waveSeconds} s`;
};

const reportStepSuccess = (
  name: string,
  output: string,
  startedAt: number,
  waveStarted: number
): void => {
  process.stdout.write(
    `✓ ${name} (${formatStepDuration(startedAt, waveStarted)})\n`
  );
  for (const line of output.split("\n")) {
    if (line.startsWith("listed:")) {
      process.stdout.write(`${line}\n`);
    } else if (
      line.startsWith("matter eval skipped") ||
      line.startsWith("matter eval coverage:")
    ) {
      process.stdout.write(`  ${line}\n`);
    }
  }
};

interface JudgeContext {
  abort: AbortHandle;
  checkTiming: boolean;
  isPromotion?: boolean;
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
    siblings.map(async (p): Promise<{ name: string; outcome: StepOutput }> => ({
      name: p.name,
      outcome: await p.result,
    }))
  );
  const hasSiblingFailed = outcomes.some(
    (outcome) =>
      outcome.status === "rejected" ||
      (outcome.value.outcome.code !== 0 &&
        !LISTED_STEPS.has(outcome.value.name))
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
  return await state.slowChecks;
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
  if (!ctx.checkTiming && report.length > 0 && hasReport) {
    await persistSuiteTimings(reportPath, fileTimesOf(report)).catch(() => {
      process.stderr.write("Could not save test timings\n");
    });
  }
  const slow =
    ctx.checkTiming && input.code === 0 && report.length > 0 && hasReport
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

const finishJudgedStep = async (
  input: {
    finalCode: number;
    isInterrupted: boolean;
    name: string;
    output: string;
    slowFailure: StepOutput | undefined;
    startedAt: number;
  },
  ctx: JudgeContext,
  state: JudgeState
): Promise<void> => {
  if (input.finalCode !== 0 && LISTED_STEPS.has(input.name)) {
    await recordStepOutcome(
      input.name,
      input.finalCode,
      input.startedAt,
      () => ctx.tree
    );
    reportListedStepOutput(input.name, input.finalCode, input.output);
    process.stdout.write(
      `✓ ${input.name} (${formatStepDuration(input.startedAt, ctx.started)}, listed)\n`
    );
    return;
  }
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
    reportStepSuccess(input.name, input.output, input.startedAt, ctx.started);
    return;
  }
  await finishCheckAttempt({
    adjudication: "rejected",
    code: input.finalCode,
    result: "failed",
    revision: ctx.tree,
  });
  reportStepFailure(input.name, input.output, input.slowFailure);
  if (isTestStep(input.name)) {
    process.stderr.write(
      "Reproduce with bun test --isolate <failed-file> using the path in the log.\n"
    );
  }
  process.exit(input.isInterrupted ? INTERRUPTED_CHECK : 1);
};

/** Coordinates wave execution, JUnit slow-test gating, and fail-fast cancellation. */
const createWaveJudge = (
  ctx: JudgeContext
): ((wave: RunningStep[]) => (step: RunningStep) => Promise<void>) => {
  const state: JudgeState = {
    hasDecisiveFailure: false,
    slowChecks: Promise.resolve(undefined),
  };
  const hasDecisiveFailure = (): boolean => state.hasDecisiveFailure;
  return (wave: RunningStep[]) =>
    async ({ name, result, startedAt }: RunningStep): Promise<void> => {
      const { code, output, killed } = await result;
      if (hasDecisiveFailure()) {
        return;
      }
      const siblings = wave.filter((p): boolean => p.name !== name);
      const isInterrupted =
        ctx.isPromotion === true &&
        code !== 0 &&
        !LISTED_STEPS.has(name) &&
        isInterruptedStep(name, killed, output);
      // Let a real sibling failure win before cancelling anything for an interruption.
      if (isInterrupted) {
        const failures = await Promise.all(
          siblings.map(async (sibling) => {
            const other = await sibling.result;
            return (
              other.code !== 0 &&
              !LISTED_STEPS.has(sibling.name) &&
              !isInterruptedStep(sibling.name, other.killed, other.output)
            );
          })
        );
        if (failures.includes(true)) {
          return;
        }
      }
      const { slowFailure } = await readTestReport(
        { code, name, siblings },
        ctx,
        state
      );
      if (hasDecisiveFailure()) {
        return;
      }
      await finishJudgedStep(
        {
          isInterrupted,
          finalCode: slowFailure ? slowFailure.code : code,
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
  formatStepDuration,
  runNonProductionSteps,
  workerStallOf,
};
