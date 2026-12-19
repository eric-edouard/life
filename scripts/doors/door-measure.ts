// Post-land static measurement for main landings: runs detached outside the publication lock in one persistent
// worktree under `<git common dir>/life-door/`, under its own bounded lock, and appends one JSON line to `measure.jsonl`.

import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { clock } from "@life/server/src/core/clock";
import { git, gitOut } from "@life/server/src/core/git";
import { sha256Hex } from "@life/server/src/core/hash";
import { releasePath, takeOwned } from "@life/server/src/core/lock";
import { readChangedPaths } from "../gates/check-scope";
import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
import { mapPool } from "../shared/worker-pool";
import type { BiomeShaEval } from "./door-measure-biome";
import {
  defaultBiomeOutcomeOf,
  evaluateBiomeAtSha,
  finalizeBiomeAtParent,
} from "./door-measure-biome";
import type {
  CheckMeasurement,
  CheckName,
  CommandRun,
  GateTestsRun,
  MeasureTimeouts,
} from "./door-measure-checks";
import {
  checkEnvOf,
  classifyCheckOutcomeOf,
  clipLineOf,
  DEFAULT_TIMEOUTS,
  firstFailureLineOf,
  isPresent,
  isProcessTimedOutOf,
  recheckGateTestsAtParent,
  runCommandInWorktree,
  runGateTestsAt,
  selectGateTestPathsOf,
} from "./door-measure-checks";

interface DoorMeasurement {
  at: string;
  checks: Record<CheckName, CheckMeasurement>;
  installMs: number;
  loadAvg: [number, number, number];
  pr: "direct" | number;
  sha: string;
}

interface DoorMeasurementError {
  at: string;
  error: string;
  loadAvg: [number, number, number];
  pr: "direct" | number;
  sha: string;
}

type DoorMeasurementRecord = DoorMeasurement | DoorMeasurementError;

interface ParentRecheckResult {
  biomeCheck: CheckMeasurement;
  gateTestsCheck: CheckMeasurement;
  installMs: number;
  isDupesParentPassed?: boolean;
  isDupesParentTimedOut?: boolean;
  isNamingParentPassed?: boolean;
  isNamingParentTimedOut?: boolean;
}

const FULL_SHA = /^[0-9a-f]{40}$/iu;
const DECIMAL = /^\d+$/u;
const ZERO_EXIT = 0;
const SINGLE_WORKER = 1;
const LOAD_DECIMALS = 100;
// 10 min accommodates ~15 burst landings (typical 15-40 s each) or 2 worst-case timed-out runs without polling forever.
const DEFAULT_QUEUE_TIMEOUT_MS = 600_000;
const DEFAULT_FETCH_TIMEOUT_MS = 60_000;
const LOCK_POLL_MS = 100;
const NAMING_CMD = ["python3", "tools/life-naming.py", "--check-all"];
const DUPES_CMD = ["bun", "run", "check:dupes"];

/** Parses target (`<pr-number>` or `direct`). Pure. */
const parseTarget = (raw: string): "direct" | number => {
  const trimmed = raw.trim();
  if (trimmed === "direct") {
    return "direct";
  }
  if (DECIMAL.test(trimmed)) {
    return Number(trimmed);
  }
  throw new Error(`Invalid target "${raw}": expected PR number or "direct"`);
};

const roundedLoadOf = (raw: readonly number[]): [number, number, number] => [
  Math.round((raw[0] ?? 0) * LOAD_DECIMALS) / LOAD_DECIMALS,
  Math.round((raw[1] ?? 0) * LOAD_DECIMALS) / LOAD_DECIMALS,
  Math.round((raw[2] ?? 0) * LOAD_DECIMALS) / LOAD_DECIMALS,
];

const isDoorMeasureOff = async (commonDir: string): Promise<boolean> =>
  Bun.env.LIFE_DOOR_MEASURE === "0" ||
  (await isPresent(join(commonDir, "life-door", "off")));

const appendMeasurementLine = async (
  logPath: string,
  record: DoorMeasurementRecord
): Promise<void> => {
  await mkdir(dirname(logPath), { recursive: true });
  await appendFile(logPath, `${JSON.stringify(record)}\n`, "utf8");
};

const buildErrorRecordOf = (
  pr: "direct" | number,
  sha: string,
  message: string
): DoorMeasurementError => ({
  at: clock().toISOString(),
  error: clipLineOf(message),
  loadAvg: roundedLoadOf(loadavg()),
  pr,
  sha,
});

const acquireBoundedLock = async (input: {
  deadline: number;
  every: number;
  lockPath: string;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}): Promise<string | undefined> => {
  const owner = takeOwned(input.lockPath);
  if (typeof owner === "string" && owner.length > 0) {
    return owner;
  }
  if (input.now() >= input.deadline) {
    return undefined;
  }
  await input.sleep(input.every);
  return await acquireBoundedLock(input);
};

/** Scoped prune: removes only the registration matching `worktree`, leaving all other worktrees untouched. */
const pruneStaleWorktreeRegistration = async (
  commonDir: string,
  worktree: string
): Promise<void> => {
  const worktreesDir = join(commonDir, "worktrees");
  if (!(await isPresent(worktreesDir))) {
    return;
  }
  const targetGitdir = resolve(join(worktree, ".git"));
  const entries = await readdir(worktreesDir);
  await mapPool(
    entries,
    SINGLE_WORKER,
    async (entry: string): Promise<void> => {
      const adminDir = join(worktreesDir, entry);
      const gitdirFile = join(adminDir, "gitdir");
      if (!(await isPresent(gitdirFile))) {
        return;
      }
      const recorded = resolve((await readFile(gitdirFile, "utf8")).trim());
      if (recorded === targetGitdir) {
        await rm(adminDir, { force: true, recursive: true });
      }
    }
  );
};

const isWorktreeHealthy = async (
  commonDir: string,
  worktree: string
): Promise<boolean> => {
  if (!(await isPresent(join(worktree, ".git")))) {
    return false;
  }
  const inside = git(worktree, ["rev-parse", "--is-inside-work-tree"]);
  const gitDir = git(worktree, [
    "rev-parse",
    "--path-format=absolute",
    "--git-dir",
  ]);
  if (inside.exitCode !== ZERO_EXIT || gitDir.exitCode !== ZERO_EXIT) {
    return false;
  }
  const expectedPrefix = `${resolve(join(commonDir, "worktrees"))}/`;
  return resolve(gitDir.stdout.toString().trim()).startsWith(expectedPrefix);
};

const ensureCommitPresent = (
  commonDir: string,
  sha: string,
  now: () => number,
  timeoutMs: number
): void => {
  if (
    git(commonDir, ["cat-file", "-e", `${sha}^{commit}`]).exitCode === ZERO_EXIT
  ) {
    return;
  }
  const started = now();
  const fetched = execSyncResult(
    ["git", "-C", commonDir, "fetch", "--quiet", "origin", sha],
    { timeout: timeoutMs }
  );
  const elapsed = Math.round(now() - started);
  // A killed fetch (its timeout) has no exit code.
  const rawCode: unknown = fetched.killed === undefined ? fetched.code : null;
  if (isProcessTimedOutOf(rawCode, elapsed, timeoutMs)) {
    throw new Error(`git fetch origin ${sha} timed out after ${timeoutMs}ms`);
  }
  if (
    git(commonDir, ["cat-file", "-e", `${sha}^{commit}`]).exitCode !== ZERO_EXIT
  ) {
    throw new Error(`Commit ${sha} is not present in repository`);
  }
};

const checkoutCommit = (worktree: string, sha: string): void => {
  const checked = git(worktree, ["checkout", "--detach", "--force", sha]);
  if (checked.exitCode !== ZERO_EXIT) {
    throw new Error(
      `Failed to checkout ${sha} in door worktree: ${checked.stderr.toString().trim()}`
    );
  }
  git(worktree, ["clean", "-fd", "-e", "node_modules"]);
};

interface MeasureContext {
  commonDir: string;
  doorDir: string;
  fetchTimeoutMs: number;
  lockStampPath: string;
  now: () => number;
  timeouts: MeasureTimeouts;
  worktree: string;
}

const ensureDoorWorktree = async (
  ctx: MeasureContext,
  sha: string
): Promise<void> => {
  const { commonDir, fetchTimeoutMs, lockStampPath, now, worktree } = ctx;
  ensureCommitPresent(commonDir, sha, now, fetchTimeoutMs);
  if (await isWorktreeHealthy(commonDir, worktree)) {
    checkoutCommit(worktree, sha);
    return;
  }
  if (await isPresent(worktree)) {
    git(commonDir, ["worktree", "remove", "--force", worktree]);
  }
  await pruneStaleWorktreeRegistration(commonDir, worktree);
  await rm(worktree, { force: true, recursive: true });
  await rm(lockStampPath, { force: true });
  await mkdir(join(commonDir, "life-door"), { recursive: true });
  const added = git(commonDir, [
    "worktree",
    "add",
    "--quiet",
    "--detach",
    worktree,
    sha,
  ]);
  if (added.exitCode !== ZERO_EXIT) {
    throw new Error(
      `Failed to create door worktree at ${worktree}: ${added.stderr.toString().trim()}`
    );
  }
};

const ensureDoorDeps = async (
  worktree: string,
  lockStampPath: string,
  now: () => number,
  timeoutMs: number
): Promise<number> => {
  const lockFile = join(worktree, "bun.lock");
  if (!(await isPresent(lockFile))) {
    return 0;
  }
  const desired = sha256Hex(await readFile(lockFile));
  const previous = (await isPresent(lockStampPath))
    ? (await readFile(lockStampPath, "utf8")).trim()
    : "";
  if (
    previous === desired &&
    (await isPresent(join(worktree, "node_modules")))
  ) {
    return 0;
  }
  const started = now();
  const installed = execSyncResult(["bun", "install", "--ignore-scripts"], {
    cwd: worktree,
    env: checkEnvOf(worktree),
    timeout: timeoutMs,
  });
  const elapsed = Math.round(now() - started);
  const rawCode: unknown =
    installed.killed === undefined ? installed.code : null;
  if (isProcessTimedOutOf(rawCode, elapsed, timeoutMs)) {
    throw new Error(
      `bun install --ignore-scripts timed out after ${timeoutMs}ms`
    );
  }
  if (installed.code !== ZERO_EXIT) {
    throw new Error(
      `bun install --ignore-scripts failed (${installed.code}): ${firstFailureLineOf(installed.stdout, installed.stderr)}`
    );
  }
  const temp = `${lockStampPath}.tmp`;
  await writeFile(temp, `${desired}\n`, "utf8");
  await rename(temp, lockStampPath);
  return elapsed;
};

const readParentSha = (worktree: string, sha: string): string | undefined => {
  const res = git(worktree, ["rev-parse", "--verify", "--quiet", `${sha}^`]);
  if (res.exitCode !== ZERO_EXIT) {
    return undefined;
  }
  const parent = res.stdout.toString().trim().toLowerCase();
  return FULL_SHA.test(parent) ? parent : undefined;
};

const resolveComparisonSha = (
  ctx: MeasureContext,
  resolvedSha: string,
  base: string | undefined
): string | undefined => {
  if (base === undefined) {
    return readParentSha(ctx.worktree, resolvedSha);
  }
  ensureCommitPresent(ctx.commonDir, base, ctx.now, ctx.fetchTimeoutMs);
  return gitOut(ctx.commonDir, [
    "rev-parse",
    "--verify",
    `${base}^{commit}`,
  ]).toLowerCase();
};

const readCommitChangedPaths = (
  worktree: string,
  sha: string,
  parent: string | undefined
): string[] => {
  if (parent !== undefined) {
    return readChangedPaths(worktree, parent, sha);
  }
  const root = git(worktree, [
    "diff-tree",
    "--no-commit-id",
    "--name-only",
    "-r",
    "-z",
    "--root",
    sha,
  ]);
  if (root.exitCode !== ZERO_EXIT) {
    throw new Error(
      `Cannot read root commit changed paths: ${root.stderr.toString().trim()}`
    );
  }
  return root.stdout.toString().split("\0").filter(Boolean);
};

interface ShaChecksResult {
  biomeAtSha: BiomeShaEval;
  changed: string[];
  dupesAtSha: CommandRun;
  gateTestsAtSha: GateTestsRun;
  namingAtSha: CommandRun;
  selectedGateTests: string[];
}

const runChecksAtSha = async (
  ctx: MeasureContext,
  resolvedSha: string,
  parentSha: string | undefined
): Promise<ShaChecksResult> => {
  const { doorDir, now, timeouts, worktree } = ctx;
  const changed = readCommitChangedPaths(worktree, resolvedSha, parentSha);
  const namingAtSha = runCommandInWorktree(
    worktree,
    NAMING_CMD,
    now,
    timeouts.namingMs
  );
  const dupesAtSha = runCommandInWorktree(
    worktree,
    DUPES_CMD,
    now,
    timeouts.dupesMs
  );
  const biomeAtSha = await evaluateBiomeAtSha(
    worktree,
    changed,
    now,
    timeouts.biomeMs
  );
  const selectedGateTests = selectGateTestPathsOf(changed);
  const gateTestsAtSha = await runGateTestsAt(
    worktree,
    doorDir,
    selectedGateTests,
    now,
    timeouts.gateTestsMs
  );
  return {
    biomeAtSha,
    changed,
    dupesAtSha,
    gateTestsAtSha,
    namingAtSha,
    selectedGateTests,
  };
};

const recheckGateTestsOutcome = async (
  ctx: MeasureContext,
  shaChecks: ShaChecksResult
): Promise<CheckMeasurement> => {
  if (shaChecks.gateTestsAtSha.isTimedOut) {
    return classifyCheckOutcomeOf({
      firstFailureLine: `timed out after ${shaChecks.gateTestsAtSha.timeoutMs}ms`,
      hasParent: true,
      isFailedAtSha: true,
      isTimedOut: true,
      wallMs: shaChecks.gateTestsAtSha.wallMs,
    });
  }
  if (shaChecks.gateTestsAtSha.code === ZERO_EXIT) {
    return {
      result: "pass",
      wallMs: Math.round(shaChecks.gateTestsAtSha.wallMs),
    };
  }
  return await recheckGateTestsAtParent(
    ctx.worktree,
    ctx.doorDir,
    shaChecks.selectedGateTests,
    shaChecks.gateTestsAtSha,
    ctx.now
  );
};

const recheckCommandAtParent = (
  ctx: MeasureContext,
  run: CommandRun,
  cmd: string[],
  timeoutMs: number
): CommandRun | undefined =>
  run.isTimedOut || run.result.code === ZERO_EXIT
    ? undefined
    : runCommandInWorktree(ctx.worktree, cmd, ctx.now, timeoutMs);

const recheckFailuresAtParent = async (
  ctx: MeasureContext,
  opts: {
    hasBiomeParent: boolean;
    parentSha: string;
    resolvedSha: string;
    shaChecks: ShaChecksResult;
  }
): Promise<ParentRecheckResult> => {
  const { hasBiomeParent, parentSha, resolvedSha, shaChecks } = opts;
  checkoutCommit(ctx.worktree, parentSha);
  const installMs = await ensureDoorDeps(
    ctx.worktree,
    ctx.lockStampPath,
    ctx.now,
    ctx.timeouts.installMs
  );
  const namingParent = recheckCommandAtParent(
    ctx,
    shaChecks.namingAtSha,
    NAMING_CMD,
    ctx.timeouts.namingMs
  );
  const dupesParent = recheckCommandAtParent(
    ctx,
    shaChecks.dupesAtSha,
    DUPES_CMD,
    ctx.timeouts.dupesMs
  );
  const biomeCheck = hasBiomeParent
    ? await finalizeBiomeAtParent(
        ctx.worktree,
        shaChecks.changed,
        shaChecks.biomeAtSha,
        ctx.now
      )
    : defaultBiomeOutcomeOf(shaChecks.biomeAtSha, true);
  const gateTestsCheck = await recheckGateTestsOutcome(ctx, shaChecks);
  checkoutCommit(ctx.worktree, resolvedSha);
  return {
    biomeCheck,
    gateTestsCheck,
    installMs,
    isDupesParentPassed:
      dupesParent === undefined
        ? undefined
        : dupesParent.result.code === ZERO_EXIT && !dupesParent.isTimedOut,
    isDupesParentTimedOut: dupesParent?.isTimedOut,
    isNamingParentPassed:
      namingParent === undefined
        ? undefined
        : namingParent.result.code === ZERO_EXIT && !namingParent.isTimedOut,
    isNamingParentTimedOut: namingParent?.isTimedOut,
  };
};

const outcomeForCommandOf = (
  run: CommandRun,
  hasParent: boolean,
  isParentPassed: boolean | undefined,
  isParentTimedOut: boolean | undefined
): CheckMeasurement => {
  const isTimedOut = run.isTimedOut || isParentTimedOut === true;
  return classifyCheckOutcomeOf({
    firstFailureLine: isTimedOut
      ? `timed out after ${run.timeoutMs}ms`
      : firstFailureLineOf(run.result.stdout, run.result.stderr),
    hasParent,
    isFailedAtSha: run.result.code !== ZERO_EXIT,
    isParentPassed,
    isTimedOut,
    wallMs: run.wallMs,
  });
};

const buildMeasurementOf = (input: {
  hasParent: boolean;
  installMs: number;
  parentResult?: ParentRecheckResult;
  pr: "direct" | number;
  resolvedSha: string;
  shaChecks: ShaChecksResult;
}): DoorMeasurement => {
  const { hasParent, installMs, parentResult, pr, resolvedSha, shaChecks } =
    input;
  const defaultGateTests = classifyCheckOutcomeOf({
    firstFailureLine: shaChecks.gateTestsAtSha.isTimedOut
      ? `timed out after ${shaChecks.gateTestsAtSha.timeoutMs}ms`
      : (shaChecks.gateTestsAtSha.failures[0]?.line ??
        firstFailureLineOf(
          shaChecks.gateTestsAtSha.stdout,
          shaChecks.gateTestsAtSha.stderr
        )),
    hasParent,
    isFailedAtSha: shaChecks.gateTestsAtSha.code !== ZERO_EXIT,
    isTimedOut: shaChecks.gateTestsAtSha.isTimedOut,
    wallMs: shaChecks.gateTestsAtSha.wallMs,
  });
  return {
    at: clock().toISOString(),
    checks: {
      biome:
        parentResult?.biomeCheck ??
        defaultBiomeOutcomeOf(shaChecks.biomeAtSha, hasParent),
      dupes: outcomeForCommandOf(
        shaChecks.dupesAtSha,
        hasParent,
        parentResult?.isDupesParentPassed,
        parentResult?.isDupesParentTimedOut
      ),
      "gate-tests": parentResult?.gateTestsCheck ?? defaultGateTests,
      naming: outcomeForCommandOf(
        shaChecks.namingAtSha,
        hasParent,
        parentResult?.isNamingParentPassed,
        parentResult?.isNamingParentTimedOut
      ),
    },
    installMs,
    loadAvg: roundedLoadOf(loadavg()),
    pr,
    sha: resolvedSha,
  };
};

const parentRecheckFlagsOf = (
  shaChecks: ShaChecksResult,
  hasParent: boolean
): { hasBiomeParent: boolean; hasParentCheck: boolean } => {
  const hasBiomeParent =
    hasParent &&
    !shaChecks.biomeAtSha.isTimedOut &&
    (shaChecks.biomeAtSha.isGlobal
      ? shaChecks.biomeAtSha.ceilingProblemsAtSha.length > 0
      : shaChecks.biomeAtSha.findingsAtSha.length > 0);
  const hasParentCheck =
    hasParent &&
    ((shaChecks.namingAtSha.result.code !== ZERO_EXIT &&
      !shaChecks.namingAtSha.isTimedOut) ||
      (shaChecks.dupesAtSha.result.code !== ZERO_EXIT &&
        !shaChecks.dupesAtSha.isTimedOut) ||
      (shaChecks.gateTestsAtSha.code !== ZERO_EXIT &&
        !shaChecks.gateTestsAtSha.isTimedOut) ||
      hasBiomeParent);
  return { hasBiomeParent, hasParentCheck };
};

const measureCommitInWorktree = async (
  ctx: MeasureContext,
  pr: "direct" | number,
  resolvedSha: string,
  base?: string
): Promise<DoorMeasurement> => {
  const initialInstallMs = await ensureDoorDeps(
    ctx.worktree,
    ctx.lockStampPath,
    ctx.now,
    ctx.timeouts.installMs
  );
  const parentSha = resolveComparisonSha(ctx, resolvedSha, base);
  const shaChecks = await runChecksAtSha(ctx, resolvedSha, parentSha);
  const { hasBiomeParent, hasParentCheck } = parentRecheckFlagsOf(
    shaChecks,
    parentSha !== undefined
  );
  const parentResult =
    hasParentCheck && parentSha !== undefined
      ? await recheckFailuresAtParent(ctx, {
          hasBiomeParent,
          parentSha,
          resolvedSha,
          shaChecks,
        })
      : undefined;
  return buildMeasurementOf({
    hasParent: parentSha !== undefined,
    installMs: initialInstallMs + (parentResult?.installMs ?? 0),
    parentResult,
    pr,
    resolvedSha,
    shaChecks,
  });
};

const executeLockedMeasure = async (input: {
  base?: string;
  commonDir: string;
  doorDir: string;
  fetchTimeoutMs: number;
  logPath: string;
  now: () => number;
  pr: "direct" | number;
  sha: string;
  timeouts: MeasureTimeouts;
}): Promise<DoorMeasurementRecord | undefined> => {
  if (await isDoorMeasureOff(input.commonDir)) {
    return undefined;
  }
  const ctx: MeasureContext = {
    commonDir: input.commonDir,
    doorDir: input.doorDir,
    fetchTimeoutMs: input.fetchTimeoutMs,
    lockStampPath: join(input.doorDir, "bun-lock.sha256"),
    now: input.now,
    timeouts: input.timeouts,
    worktree: join(input.doorDir, "worktree"),
  };
  let recordedSha = input.sha;
  try {
    ensureCommitPresent(ctx.commonDir, input.sha, ctx.now, ctx.fetchTimeoutMs);
    const resolvedSha = gitOut(ctx.commonDir, [
      "rev-parse",
      "--verify",
      `${input.sha}^{commit}`,
    ]).toLowerCase();
    recordedSha = resolvedSha;
    await ensureDoorWorktree(ctx, resolvedSha);
    const measurement = await measureCommitInWorktree(
      ctx,
      input.pr,
      resolvedSha,
      input.base
    );
    await appendMeasurementLine(input.logPath, measurement);
    return measurement;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const errRecord = buildErrorRecordOf(input.pr, recordedSha, message);
    await appendMeasurementLine(input.logPath, errRecord);
    return errRecord;
  }
};

interface MeasureRunOptions {
  base?: string;
  commonDir?: string;
  fetchTimeoutMs?: number;
  logPath?: string;
  now?: () => number;
  pr: "direct" | number;
  queueTimeoutMs?: number;
  sha: string;
  sleep?: (ms: number) => Promise<void>;
  timeouts?: Partial<MeasureTimeouts>;
}

const runDoorMeasure = async (
  opts: MeasureRunOptions
): Promise<DoorMeasurementRecord | undefined> => {
  const now = opts.now ?? ((): number => performance.now());
  const sleep =
    opts.sleep ?? (async (ms: number): Promise<void> => Bun.sleep(ms));
  const timeouts: MeasureTimeouts = { ...DEFAULT_TIMEOUTS, ...opts.timeouts };
  const commonDir =
    opts.commonDir ??
    gitOut(".", ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const doorDir = join(commonDir, "life-door");
  const logPath = opts.logPath ?? join(doorDir, "measure.jsonl");
  if (await isDoorMeasureOff(commonDir)) {
    return undefined;
  }
  await mkdir(doorDir, { recursive: true });
  const lockPath = join(doorDir, "measure.lock");
  const queueTimeoutMs = opts.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS;
  const owner = await acquireBoundedLock({
    deadline: now() + queueTimeoutMs,
    every: LOCK_POLL_MS,
    lockPath,
    now,
    sleep,
  });
  if (owner === undefined) {
    const queuedErr = buildErrorRecordOf(opts.pr, opts.sha, "queue timeout");
    await appendMeasurementLine(logPath, queuedErr);
    return queuedErr;
  }
  try {
    return await executeLockedMeasure({
      base: opts.base,
      commonDir,
      doorDir,
      fetchTimeoutMs: opts.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
      logPath,
      now,
      pr: opts.pr,
      sha: opts.sha,
      timeouts,
    });
  } finally {
    releasePath(lockPath, owner);
  }
};

const runCli = async (): Promise<void> => {
  const { values } = parseScriptArgs({
    options: {
      base: { type: "string" },
      "common-dir": { type: "string" },
      log: { type: "string" },
      print: { type: "boolean" },
      sha: { type: "string" },
      target: { type: "string" },
    },
    usage:
      "Usage: bun scripts/doors/door-measure.ts --target <pr|direct> --sha <sha> [--base <sha>] [--common-dir <path>] [--log <path>] [--print]",
  });
  const target = values.target?.trim() ?? "";
  const sha = values.sha?.trim() ?? "";
  if (!(target && sha)) {
    throw new Error("Both --target and --sha are required");
  }
  const record = await runDoorMeasure({
    base: values.base?.trim() || undefined,
    commonDir: values["common-dir"]?.trim() || undefined,
    logPath: values.log?.trim() || undefined,
    pr: parseTarget(target),
    sha,
  });
  if (values.print === true && record !== undefined) {
    process.stdout.write(`${JSON.stringify(record)}\n`);
  }
};

if (import.meta.main) {
  await runCli();
}

export type { DoorMeasurement, DoorMeasurementError, DoorMeasurementRecord };
export { parseTarget, pruneStaleWorktreeRegistration, runDoorMeasure };
