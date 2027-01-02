// Nightly full regression and E2E sweep (`bun scripts/e2e/nightly-qa.ts [run|status|install|release-check <sha>]`):
// Runs `bun run check --full`, `bun run e2e:phone`, and (when phone, agent service, or host code changed since the last green
// demo) `bun run e2e:demo`, in a clean temporary worktree of `origin/main`. Logs each run to
// `derived/check/nightly-qa.jsonl` and delivers a failure report through Life's `sendReport` only on failure.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { Dirent } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";

import { cliEnv } from "@life/server/src/core/cli-env";
import { iso, realTime } from "@life/server/src/core/clock";
import { git, gitOut } from "@life/server/src/core/git";
import { exec, execOk } from "@life/server/src/core/proc";
import { sendReport } from "@life/server/src/host/outputs/report";
import {
  launchdDomain,
  plistOf,
} from "@life/server/src/host/platform/launchd-mac";
import { z } from "zod";

import { isPhoneFile } from "../gates/check-scope";
import { maskCredentials } from "../gates/scrub-check";
import { parseScriptArgs } from "../shared/script-cli";

const STATE_DIR = join(homedir(), ".local/state/life-nightly-qa");
const LOG_FILE = "derived/check/nightly-qa.jsonl";
const LABEL = "com.ericedouard.life-nightly-qa";
const STEP_TIMEOUT_MS = 45 * 60_000;
const PERF_BUDGET = {
  checkFullJumpMinSeconds: 60,
  checkFullJumpRatio: 1.35,
  checkFullMaxSeconds: 480,
  decimalPlaces: 1,
  half: 2,
  msPerSecond: 1000,
  shaShort: 8,
  testSumJumpMinSeconds: 30,
  testSumJumpRatio: 1.2,
  testSumMaxSeconds: 750,
  topSlowFiles: 5,
  trendMinRuns: 3,
  trendWindow: 7,
} as const;

export interface NightlyStepResult {
  code: number;
  flaky?: boolean;
  retries?: number;
  seconds: number;
}

export interface NightlyRecord {
  at: string;
  demoSha?: string;
  failedStep?: string;
  flaky?: boolean;
  ok: boolean;
  perfWarnings?: string[];
  sha: string;
  steps: Record<string, NightlyStepResult>;
  testSumSeconds?: number;
  yielded?: boolean;
  yieldReason?: string;
}

export interface FlakeRateSummary {
  flakyRuns: number;
  rate: number;
  totalRuns: number;
}

const DEFAULT_FLAKE_WINDOW = 14;
const FLAKE_DECIMALS = 3;
const STATUS_HOOK_TIMEOUT_MS = 5000;

/** Computes flake rate over the most recent non-yielded runs. Pure. */
export const flakeRateOf = (
  records: NightlyRecord[],
  window = DEFAULT_FLAKE_WINDOW
): FlakeRateSummary => {
  const recent = records.filter((r) => r.yielded !== true).slice(-window);
  const flakyRuns = recent.filter(
    (r) =>
      r.flaky === true || Object.values(r.steps).some((s) => s.flaky === true)
  ).length;
  return {
    flakyRuns,
    rate:
      recent.length > 0
        ? Number((flakyRuns / recent.length).toFixed(FLAKE_DECIMALS))
        : 0,
    totalRuns: recent.length,
  };
};

const medianOf = (values: number[]): number => {
  const sorted = values.toSorted((a, b): number => a - b);
  const mid = Math.floor(sorted.length / PERF_BUDGET.half);
  if (sorted.length % PERF_BUDGET.half === 1) {
    return sorted[mid] ?? 0;
  }
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / PERF_BUDGET.half;
};

const trendWarningOf = (input: {
  current: number | undefined;
  label: string;
  minDelta: number;
  prior: number[];
  ratio: number;
}): string[] => {
  if (
    input.current === undefined ||
    input.prior.length < PERF_BUDGET.trendMinRuns
  ) {
    return [];
  }
  const baseline = medianOf(input.prior.slice(-PERF_BUDGET.trendWindow));
  const delta = input.current - baseline;
  return input.current > baseline * input.ratio && delta > input.minDelta
    ? [
        `${input.label} jumped to ${input.current.toFixed(PERF_BUDGET.decimalPlaces)} s (7-run median ${baseline.toFixed(PERF_BUDGET.decimalPlaces)} s, +${delta.toFixed(PERF_BUDGET.decimalPlaces)} s)`,
      ]
    : [];
};

/** Flags uncontended nightly speed regressions against hard ceilings and the rolling 7-run median. Pure. */
export const perfBudgetWarningsOf = (
  current: { checkFullSeconds?: number; testSumSeconds?: number },
  history: NightlyRecord[]
): string[] => {
  const passing = history.filter((r): boolean => r.ok);
  const warnings: string[] = [];
  if (
    current.checkFullSeconds !== undefined &&
    current.checkFullSeconds > PERF_BUDGET.checkFullMaxSeconds
  ) {
    warnings.push(
      `check --full took ${current.checkFullSeconds.toFixed(PERF_BUDGET.decimalPlaces)} s (ceiling ${PERF_BUDGET.checkFullMaxSeconds} s)`
    );
  }
  if (
    current.testSumSeconds !== undefined &&
    current.testSumSeconds > PERF_BUDGET.testSumMaxSeconds
  ) {
    warnings.push(
      `aggregate test-file sum reached ${current.testSumSeconds.toFixed(PERF_BUDGET.decimalPlaces)} s (ceiling ${PERF_BUDGET.testSumMaxSeconds} s)`
    );
  }
  const priorChecks = passing
    .map((r): number | undefined => r.steps["check --full"]?.seconds)
    .filter((v): v is number => typeof v === "number");
  const priorSums = passing
    .map((r): number | undefined => r.testSumSeconds)
    .filter((v): v is number => typeof v === "number");
  return [
    ...warnings,
    ...trendWarningOf({
      current: current.checkFullSeconds,
      label: "check --full",
      minDelta: PERF_BUDGET.checkFullJumpMinSeconds,
      prior: priorChecks,
      ratio: PERF_BUDGET.checkFullJumpRatio,
    }),
    ...trendWarningOf({
      current: current.testSumSeconds,
      label: "aggregate test-file sum",
      minDelta: PERF_BUDGET.testSumJumpMinSeconds,
      prior: priorSums,
      ratio: PERF_BUDGET.testSumJumpRatio,
    }),
  ];
};

const readTimingEntries = async (path: string): Promise<[string, number][]> => {
  const file = Bun.file(path);
  if (!(await file.exists())) {
    return [];
  }
  try {
    const parsed: unknown = await file.json();
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("files" in parsed) ||
      typeof parsed.files !== "object" ||
      parsed.files === null
    ) {
      return [];
    }
    return Object.entries(parsed.files).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number"
    );
  } catch {
    return [];
  }
};

const readWorktreeTestTimingSummary = async (
  wt: string
): Promise<{ testSumSeconds?: number; topSlow: string[] }> => {
  const entries = (
    await Promise.all([
      readTimingEntries(join(wt, "derived/check/test-times.json")),
      readTimingEntries(join(wt, "derived/check/voice-test-times.json")),
    ])
  ).flat();
  if (entries.length === 0) {
    return { topSlow: [] };
  }
  const totalMs = entries.reduce((sum, [, ms]): number => sum + ms, 0);
  const topSlow = entries
    .toSorted((a, b): number => b[1] - a[1])
    .slice(0, PERF_BUDGET.topSlowFiles)
    .map(
      ([file, ms]): string =>
        `${(ms / PERF_BUDGET.msPerSecond).toFixed(PERF_BUDGET.decimalPlaces)} s ${file}`
    );
  return {
    testSumSeconds: Number(
      (totalMs / PERF_BUDGET.msPerSecond).toFixed(PERF_BUDGET.decimalPlaces)
    ),
    topSlow,
  };
};

/** Whether `e2e:demo` should run: true when no prior demo SHA exists or phone, agent service, or host files changed since it. */
export const shouldRunDemo = (
  lastDemoSha: string | null,
  changedSinceLastDemo: string[]
) =>
  lastDemoSha === null ||
  lastDemoSha === "" ||
  changedSinceLastDemo.some(
    (f) =>
      isPhoneFile(f) ||
      f.startsWith("apps/server/src/agent-service/") ||
      f.startsWith("apps/server/src/host/")
  );

const NightlyStepResultSchema = z.object({
  code: z.number(),
  flaky: z.boolean().optional(),
  retries: z.number().optional(),
  seconds: z.number(),
});

const NightlyRecordSchema = z.object({
  at: z.string().default(""),
  demoSha: z.string().optional(),
  failedStep: z.string().optional(),
  flaky: z.boolean().optional(),
  ok: z.boolean(),
  perfWarnings: z.array(z.string()).optional(),
  sha: z.string(),
  steps: z.record(z.string(), NightlyStepResultSchema).default({}),
  testSumSeconds: z.number().optional(),
  yieldReason: z.string().optional(),
  yielded: z.boolean().optional(),
});

/** Reads the most recent nightly records from `file` (ignoring blank or malformed lines). */
export function readNightlyLog(file = LOG_FILE): NightlyRecord[] {
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        const parsed = NightlyRecordSchema.safeParse(JSON.parse(line));
        return parsed.success ? [parsed.data] : [];
      } catch {
        return [];
      }
    });
}

/** The most recent SHA where `e2e:demo` passed, or null. */
export const lastPassedDemoSha = (records: NightlyRecord[]) =>
  records.findLast((r) => r.demoSha !== undefined && r.demoSha !== "")
    ?.demoSha ?? null;

/** A failed nightly veto applies only to the exact release SHA; absence never delays a release. */
export const hasNightlyFailedAt = (
  records: NightlyRecord[],
  sha: string
): boolean => records.findLast((record) => record.sha === sha)?.ok === false;

export async function runCmd(cmd: string[], cwd: string) {
  const started = performance.now();
  const proc = await exec(cmd, {
    cwd,
    env: cliEnv(),
    timeout: STEP_TIMEOUT_MS,
  });
  return {
    code: proc.code,
    output: maskCredentials(proc.stdout + proc.stderr),
    seconds: Number(((performance.now() - started) / 1000).toFixed(1)),
  };
}

/** Runs a step, retrying up to `maxRetries` times on non-zero exit; marks `flaky` when a retry succeeds. */
export async function runStepWithRetry(
  cmd: string[],
  cwd: string,
  maxRetries = 1,
  runner: typeof runCmd = runCmd
): Promise<{
  code: number;
  flaky: boolean;
  output: string;
  retries: number;
  seconds: number;
}> {
  let attempts = 0;
  let totalSeconds = 0;
  let last = await runner(cmd, cwd);
  totalSeconds += last.seconds;
  while (last.code !== 0 && attempts < maxRetries) {
    attempts += 1;
    last = await runner(cmd, cwd);
    totalSeconds += last.seconds;
  }
  return {
    code: last.code,
    flaky: last.code === 0 && attempts > 0,
    output: last.output,
    retries: attempts,
    seconds: Number(totalSeconds.toFixed(PERF_BUDGET.decimalPlaces)),
  };
}

const isPidAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Checks whether interactive heavy work is currently active (local heavy-lane locks or optional status hook). */
export async function checkInteractiveBusy(
  toolsStateDir = process.env.LIFE_TOOLS_STATE ?? "/private/tmp/life-tools",
  statusCmd = process.env.LIFE_NIGHTLY_STATUS_CMD
): Promise<string | null> {
  if (existsSync(toolsStateDir)) {
    let entries: Dirent[] = [];
    try {
      entries = readdirSync(toolsStateDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (
        !entry.isDirectory() ||
        entry.name === "queue" ||
        entry.name.endsWith(".reap")
      ) {
        continue;
      }
      const pidFile = join(toolsStateDir, entry.name, "pid");
      let rawPid = "";
      try {
        rawPid = readFileSync(pidFile, "utf8").trim();
      } catch {
        continue;
      }
      const pid = Number.parseInt(rawPid, 10);
      if (isPidAlive(pid)) {
        return `active heavy lane: ${entry.name}`;
      }
    }
  }
  if (statusCmd !== undefined && statusCmd !== "") {
    const res = await exec(["sh", "-c", statusCmd], {
      timeout: STATUS_HOOK_TIMEOUT_MS,
    });
    const firstLine = (res.stdout + res.stderr).trim().split("\n")[0] ?? "";
    if (res.code !== 0 || (firstLine !== "" && !/\bidle\b/iu.test(firstLine))) {
      return `interactive work active: ${firstLine || `exit ${res.code}`}`;
    }
  }
  return null;
}

/** Logs a clean yielded record and returns it when interactive work is active; returns null when clear to run. */
export async function maybeYieldIfBusy(
  repo: string,
  isBusy: () => Promise<string | null> = checkInteractiveBusy
): Promise<NightlyRecord | null> {
  const yieldReason = await isBusy();
  if (yieldReason === null) {
    return null;
  }
  const record: NightlyRecord = {
    at: iso(realTime()),
    ok: true,
    sha: "yielded",
    steps: {},
    yielded: true,
    yieldReason,
  };
  mkdirSync(join(repo, "derived/check"), { recursive: true });
  appendFileSync(join(repo, LOG_FILE), `${JSON.stringify(record)}\n`);
  process.stdout.write(`${JSON.stringify(record)}\n`);
  return record;
}

/**
 * The release check's flows, as a path: a bare name is a filter, and the live checkout's `derived/` (a link into Life's
 * state) holds other checkouts whose copies of the file would run too, without their dependencies.
 */
export const RELEASE_CHECK_TEST = "./scripts/e2e/e2e-key-flows.test.ts";
// The flows take under a second, but the release job runs them cold on a Mac that may be building (load 400+ seen):
// bun's 5 s default failed a healthy release, so a real hang still fails, only later.
export const RELEASE_CHECK_TIMEOUT_MS = 60_000;
// Each suite owns its mocks and synthetic store. Run one Bun process per exact checkout path.
export const releaseCheckArgs = [
  RELEASE_CHECK_TEST,
  "./apps/server/src/agent-service/main-session/spoken-and-told-asks.test.ts",
  "./apps/server/src/host/watcher/watch.test.ts",
].map((path) => [
  "bun",
  "test",
  "--timeout",
  String(RELEASE_CHECK_TIMEOUT_MS),
  path,
]);
// `execOk` ends a command at one minute by default, which killed a passing suite partway on a loaded Mac.
export const RELEASE_CHECK_SUITE_TIMEOUT_MS = 10 * 60_000;

export async function runReleaseChecks(
  repo: string,
  run: typeof execOk = execOk
): Promise<void> {
  for (const args of releaseCheckArgs) {
    await run(args, { cwd: repo, timeout: RELEASE_CHECK_SUITE_TIMEOUT_MS });
  }
}

/** Launch without a login shell; only the executable search path is needed. */
export const nightlyArgs = (bun = process.execPath): string[] => [
  "/usr/bin/env",
  `PATH=${dirname(bun)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
  bun,
  "scripts/e2e/nightly-qa.ts",
  "run",
];

async function installAgent(repo: string) {
  mkdirSync(STATE_DIR, { recursive: true });
  const { path, text } = plistOf(
    { label: LABEL, output: join(STATE_DIR, "agent.log") },
    repo,
    nightlyArgs(),
    {
      calendar: { hour: 3, minute: 30 },
    }
  );
  mkdirSync(join(homedir(), "Library/LaunchAgents"), { recursive: true });
  writeFileSync(path, text);
  await exec(["launchctl", "bootout", `${launchdDomain()}/${LABEL}`]);
  const boot = await exec(["launchctl", "bootstrap", launchdDomain(), path]);
  if (boot.code !== 0) {
    process.stderr.write(`${boot.stderr}\n`);
    process.exit(1);
  }
  process.stdout.write(`installed ${LABEL} (daily at 03:30)\n`);
}

const sendPerfAlert = async (
  sha: string,
  perfWarnings: string[],
  topSlow: string[]
): Promise<void> => {
  if (perfWarnings.length === 0) {
    return;
  }
  const shortSha = sha.slice(0, PERF_BUDGET.shaShort);
  const subject = `Life nightly QA speed regression (${shortSha})`;
  const slowBlock =
    topSlow.length > 0 ? `\n\nSlowest files:\n- ${topSlow.join("\n- ")}` : "";
  const text = `Nightly QA passed on origin/main (${shortSha}) but exceeded speed budgets:\n- ${perfWarnings.join("\n- ")}${slowBlock}`;
  await sendReport(`nightly-qa-perf/${shortSha}`, {
    html: `<pre>${Bun.escapeHTML(text)}</pre>`,
    subject,
    text,
  });
};

const sendFailureAlert = async (
  sha: string,
  failedStep: string,
  failureTail: string
): Promise<never> => {
  const shortSha = sha.slice(0, PERF_BUDGET.shaShort);
  const subject = `Life nightly QA failed: ${failedStep} (${shortSha})`;
  const text = `Step "${failedStep}" failed on origin/main (${shortSha}).\n\nLast lines:\n${failureTail}`;
  await sendReport(`nightly-qa/${shortSha}/${failedStep}`, {
    html: `<pre>${Bun.escapeHTML(text)}</pre>`,
    subject,
    text,
  });
  process.exit(1);
};

const buildNightlyPlan = (
  shouldRunDemoSteps: boolean
): [string, string[]][] => [
  ["install", ["bun", "install", "--ignore-scripts"]],
  ["check --full", ["bun", "run", "check", "--full"]],
  ["e2e:phone", ["bun", "run", "e2e:phone"]],
  ...(shouldRunDemoSteps
    ? ([["e2e:demo", ["bun", "run", "e2e:demo"]]] as [string, string[]][])
    : []),
];

async function runNightly(
  repo: string,
  options: {
    isInteractiveBusy?: () => Promise<string | null>;
    yieldIfBusy?: boolean;
  } = {}
) {
  if (options.yieldIfBusy === true) {
    const yielded = await maybeYieldIfBusy(repo, options.isInteractiveBusy);
    if (yielded !== null) {
      return;
    }
  }
  const steps: Record<string, NightlyStepResult> = {};
  let sha = "unknown";
  let wt = "";
  let failedStep: string | undefined;
  let failureTail = "";
  let demoSha: string | undefined;
  let testSumSeconds: number | undefined;
  let checkFullSeconds: number | undefined;
  let anyFlaky = false;
  let topSlow: string[] = [];
  let history: NightlyRecord[] = [];

  try {
    gitOut(repo, ["fetch", "-q", "origin", "main"]);
    sha = gitOut(repo, ["rev-parse", "origin/main"]);
    history = readNightlyLog(join(repo, LOG_FILE));
    const lastDemo = lastPassedDemoSha(history);
    const changedSinceDemo =
      lastDemo !== null && lastDemo !== ""
        ? gitOut(repo, ["diff", "--name-only", lastDemo, sha])
            .split("\n")
            .filter(Boolean)
        : [];
    const runDemo = shouldRunDemo(lastDemo, changedSinceDemo);

    wt = `/private/tmp/life-nightly-qa-${sha.slice(0, 8)}`;
    rmSync(wt, { force: true, recursive: true });
    gitOut(repo, ["worktree", "add", "--detach", wt, sha]);

    for (const [name, cmd] of buildNightlyPlan(runDemo)) {
      const res = await runStepWithRetry(cmd, wt);
      steps[name] = {
        code: res.code,
        seconds: res.seconds,
        ...(res.retries > 0 ? { retries: res.retries } : {}),
        ...(res.flaky ? { flaky: true } : {}),
      };
      if (res.flaky) {
        anyFlaky = true;
      }
      if (name === "check --full") {
        checkFullSeconds = res.seconds;
      }
      if (res.code !== 0) {
        failedStep = name;
        failureTail = res.output.trim().split("\n").slice(-30).join("\n");
        break;
      }
      if (name === "e2e:demo") {
        demoSha = sha;
      }
    }
    if (failedStep === undefined || failedStep === "") {
      ({ testSumSeconds, topSlow } = await readWorktreeTestTimingSummary(wt));
    }
  } catch (error) {
    failedStep = "setup";
    failureTail = error instanceof Error ? error.message : String(error);
  } finally {
    if (wt) {
      git(repo, ["worktree", "remove", "--force", wt]);
      rmSync(wt, { force: true, recursive: true });
    }
  }

  const hasFailedStep = failedStep !== undefined && failedStep !== "";
  const perfWarnings = hasFailedStep
    ? []
    : perfBudgetWarningsOf({ checkFullSeconds, testSumSeconds }, history);

  const record: NightlyRecord = {
    at: iso(realTime()),
    ...(demoSha !== undefined && demoSha !== "" ? { demoSha } : {}),
    ...(hasFailedStep ? { failedStep } : {}),
    ...(anyFlaky ? { flaky: true } : {}),
    ok: !hasFailedStep,
    ...(perfWarnings.length > 0 ? { perfWarnings } : {}),
    sha,
    steps,
    ...(testSumSeconds === undefined ? {} : { testSumSeconds }),
  };
  mkdirSync(join(repo, "derived/check"), { recursive: true });
  appendFileSync(join(repo, LOG_FILE), `${JSON.stringify(record)}\n`);
  process.stdout.write(`${JSON.stringify(record)}\n`);

  if (failedStep !== undefined && failedStep !== "") {
    await sendFailureAlert(sha, failedStep, failureTail);
  }
  await sendPerfAlert(sha, perfWarnings, topSlow);
}

if (import.meta.main) {
  const repo = process.cwd();
  const {
    positionals: [cmd = "run", sha = ""],
    values,
  } = parseScriptArgs({
    allowPositionals: true,
    options: {
      "no-yield": { type: "boolean" },
      yield: { type: "boolean" },
    },
    usage:
      "usage: bun scripts/e2e/nightly-qa.ts [run [--yield|--no-yield]|status|install|release-check <sha>]",
  });
  if (cmd === "release-check") {
    if (!sha || gitOut(repo, ["rev-parse", "HEAD"]) !== sha) {
      throw new Error("release checkout does not match the candidate SHA");
    }
    if (hasNightlyFailedAt(readNightlyLog(join(repo, LOG_FILE)), sha)) {
      throw new Error("nightly QA failed on the release SHA");
    }
    await runReleaseChecks(repo);
  } else if (cmd === "status") {
    for (const r of readNightlyLog(join(repo, LOG_FILE)).slice(-5)) {
      process.stdout.write(`${JSON.stringify(r)}\n`);
    }
  } else if (cmd === "install") {
    await installAgent(repo);
  } else if (cmd === "run") {
    const yieldIfBusy =
      values.yield === true ||
      (values["no-yield"] !== true && !process.stdout.isTTY);
    await runNightly(repo, { yieldIfBusy });
  } else {
    process.stderr.write(
      "usage: bun scripts/e2e/nightly-qa.ts [run [--yield|--no-yield]|status|install|release-check <sha>]\n"
    );
    process.exit(1);
  }
}
