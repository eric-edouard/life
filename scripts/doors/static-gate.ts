// Fast (~90s) `Static checks (Linux)` merge gate for `main`: keeps `main` green so promotion stops burning 4–6 repair
// rounds, while never waiting on slow 20-min Mac/Windows suites. Direct-only PRs (docs/markdown outside strict/release
// paths) need no CI wait; red-`main` repair PRs can pass `Static-check-inherited: <reason>` ONLY when `main` itself is
// proven red (`Base / Static checks (Linux)` failed on the PR's run or `Static checks (Linux)` failed on `baseOid`).
import { z } from "zod";

import policy from "../../.work-on-code.json" with { type: "json" };
import { isReleasePath } from "../gates/check-scope";
import { execSyncResult } from "../shared/script-cli";
import { unfencedLines } from "./door-helpers";

const WORKFLOW_FILE = "portable.yml";
const WORKFLOW_PATH = `.github/workflows/${WORKFLOW_FILE}`;
const STATIC_JOB_NAME = "Static checks (Linux)";
const PLAN_JOB_NAME = "Plan checks";
const BASE_STATIC_JOB_NAME = "Base / Static checks (Linux)";
const BASE_CHECK_STEP_NAME = "Run synthetic checks";
const CHECKOUT_STEP_PREFIX = "Run actions/checkout@";
const TEARDOWN_STEP = /^(?:Post |Complete job$)/u;
const ALLOWED_EVENTS = new Set(["pull_request", "push", "workflow_dispatch"]);
const ACTIVE_STATUSES = new Set([
  "queued",
  "in_progress",
  "waiting",
  "requested",
  "pending",
]);
const NON_CHECK_JOBS = new Set([
  PLAN_JOB_NAME,
  "Report dispatch start",
  "Report dispatch result",
]);
const FILTERED_TAG = "[filtered";
const INHERITED_LINE = /^Static-check-inherited:\s*(?<reason>.+)$/iu;
const GH_TIMEOUT_MS = 15_000;
const GH_DISPATCH_TIMEOUT_MS = 20_000;
const RUNS_PAGE = 20;
const JOBS_PAGE = 50;
const DEFAULT_WAIT_TIMEOUT_MS = 6 * 60_000;
const DEFAULT_POLL_INTERVAL_MS = 10_000;
const DEFAULT_JOBS_APPEAR_TIMEOUT_MS = 45_000;
const MAX_AUTO_RETRIES = 1;

const directGlobs = policy.directToMain.map(
  (pattern: string): Bun.Glob => new Bun.Glob(pattern)
);
const strictGlobs = policy.strict
  .filter((pattern: string): boolean => !pattern.startsWith("!"))
  .map((pattern: string): Bun.Glob => new Bun.Glob(pattern));

const isDirectPath = (file: string): boolean =>
  directGlobs.some((g: Bun.Glob): boolean => g.match(file)) &&
  !strictGlobs.some((g: Bun.Glob): boolean => g.match(file)) &&
  !isReleasePath(file);

/** Direct-only PRs (e.g. non-strict docs) skip the static gate; empty lists and strict/release paths always require it. */
export const needsStaticGate = (files: string[]): boolean =>
  files.length === 0 || !files.every(isDirectPath);

const RunSchema = z.object({
  conclusion: z.string().nullish(),
  display_title: z.string().default(""),
  event: z.string(),
  head_sha: z.string(),
  html_url: z.string().optional(),
  id: z.number().int().positive(),
  path: z.string(),
  status: z.string(),
});

const RunsResponseSchema = z.object({
  workflow_runs: z.array(RunSchema),
});

const JobStepSchema = z.object({
  conclusion: z.string().nullish(),
  name: z.string(),
  status: z.string().nullish(),
});

const JobSchema = z.object({
  conclusion: z.string().nullish(),
  html_url: z.string().optional(),
  name: z.string(),
  status: z.string(),
  steps: z.array(JobStepSchema).nullish(),
});

const JobsResponseSchema = z.object({
  jobs: z.array(JobSchema),
});

export type StaticGateRun = z.infer<typeof RunSchema>;
export type StaticGateJob = z.infer<typeof JobSchema>;

export interface StaticRunVerdict {
  isBaseRed: boolean;
  isGreen: boolean;
}

const isTrustedUnfilteredRun = (run: StaticGateRun, sha: string): boolean =>
  run.path.split("@")[0] === WORKFLOW_PATH &&
  run.head_sha.toLowerCase() === sha.toLowerCase() &&
  ALLOWED_EVENTS.has(run.event) &&
  !run.display_title.includes(FILTERED_TAG);

const isBaseStaticFailed = (job: StaticGateJob): boolean =>
  job.name === BASE_STATIC_JOB_NAME &&
  (job.conclusion === "failure" ||
    job.steps?.some(
      (step): boolean =>
        step.name === BASE_CHECK_STEP_NAME && step.conclusion === "failure"
    ) === true);

/** Evaluates trusted unfiltered `portable.yml` runs for `headRefOid` (accepting `Life CI [scoped-branch]`). */
export const staticRunVerdictOf = (
  runs: StaticGateRun[],
  readJobs: (runId: number) => StaticGateJob[] | undefined,
  headRefOid: string
): StaticRunVerdict => {
  let isGreen = false;
  let isBaseRed = false;
  for (const run of runs) {
    if (!isTrustedUnfilteredRun(run, headRefOid)) {
      continue;
    }
    const jobs = readJobs(run.id);
    if (jobs === undefined) {
      continue;
    }
    if (
      jobs.some(
        (job): boolean =>
          job.name === STATIC_JOB_NAME &&
          job.status === "completed" &&
          job.conclusion === "success"
      )
    ) {
      isGreen = true;
    }
    if (jobs.some(isBaseStaticFailed)) {
      isBaseRed = true;
    }
    if (isGreen) {
      break;
    }
  }
  return { isBaseRed, isGreen };
};

const inspectBaseShaStaticRed = (
  runs: StaticGateRun[],
  readJobs: (runId: number) => StaticGateJob[] | undefined,
  sha: string,
  hasBudget?: () => boolean
): boolean | "timeout" | undefined => {
  let hasFailure = false;
  let hasUnreadable = false;
  for (const run of runs) {
    if (!isTrustedUnfilteredRun(run, sha)) {
      continue;
    }
    if (hasBudget !== undefined && !hasBudget()) {
      return "timeout";
    }
    const jobs = readJobs(run.id);
    if (hasBudget !== undefined && !hasBudget()) {
      return "timeout";
    }
    if (jobs === undefined) {
      hasUnreadable = true;
      continue;
    }
    if (
      jobs.some(
        (job): boolean =>
          job.name === STATIC_JOB_NAME &&
          job.status === "completed" &&
          job.conclusion === "success"
      )
    ) {
      return false;
    }
    if (
      jobs.some(
        (job): boolean =>
          job.name === STATIC_JOB_NAME &&
          job.status === "completed" &&
          job.conclusion === "failure"
      )
    ) {
      hasFailure = true;
    }
  }
  return hasUnreadable ? undefined : hasFailure;
};

export const isShaStaticRedOf = (
  runs: StaticGateRun[],
  readJobs: (runId: number) => StaticGateJob[] | undefined,
  sha: string
): boolean | undefined => {
  const result = inspectBaseShaStaticRed(runs, readJobs, sha);
  return result === "timeout" ? undefined : result;
};

const hasInheritedBypass = (body: string): boolean =>
  unfencedLines(body).some((line): boolean => {
    const match = INHERITED_LINE.exec(line.text.trim());
    return (
      match?.groups?.reason?.trim() !== undefined &&
      match.groups.reason.trim() !== ""
    );
  });

export interface StaticCheckMergeInput {
  baseOid: string;
  body: string;
  files: string[];
  headRefOid: string;
  isBaseShaStaticRed: (baseOid: string) => boolean | undefined;
  mergeBaseOid: string;
  readVerdictForHead: (headRefOid: string) => StaticRunVerdict | undefined;
}

export const checkStaticCheckForMerge = (
  input: StaticCheckMergeInput
): string[] => {
  if (!needsStaticGate(input.files)) {
    return [];
  }
  const verdict = input.readVerdictForHead(input.headRefOid);
  if (verdict === undefined) {
    return [
      `Could not verify "${STATIC_JOB_NAME}" on ${input.headRefOid.slice(0, 12)} from GitHub Actions; retry once GitHub is reachable`,
    ];
  }
  if (verdict.isGreen) {
    return [];
  }
  if (hasInheritedBypass(input.body)) {
    // Only trust `Base / Static checks (Linux)` from the PR run when its merge-base is the current `origin/main` tip.
    if (input.mergeBaseOid === input.baseOid && verdict.isBaseRed) {
      return [];
    }
    const baseStaticRed = input.isBaseShaStaticRed(input.baseOid);
    if (baseStaticRed === true) {
      return [];
    }
    if (baseStaticRed === undefined) {
      return [
        `Static-check-inherited refused: could not verify "${STATIC_JOB_NAME}" on origin/main (${input.baseOid.slice(0, 12)}) from GitHub Actions; retry once GitHub is reachable.`,
      ];
    }
    return [
      `Static-check-inherited refused: origin/main (${input.baseOid.slice(0, 12)}) is not proven red in "${STATIC_JOB_NAME}". Fix the static check failure and re-run \`gh workflow run portable.yml --ref <branch> -f group=static\`.`,
    ];
  }
  return [
    `Main requires passing "${STATIC_JOB_NAME}" (~90s) on exact head ${input.headRefOid.slice(0, 12)}. Dispatch \`gh workflow run portable.yml --ref <branch> -f group=static\` and wait for it to pass (or, only when origin/main itself is red, add \`Static-check-inherited: <reason>\` to the PR body).`,
  ];
};

const ghJson = <S extends z.ZodType>(
  path: string,
  schema: S,
  timeoutMs?: number
): z.infer<S> | undefined => {
  const timeout =
    timeoutMs === undefined
      ? GH_TIMEOUT_MS
      : Math.min(GH_TIMEOUT_MS, Math.floor(timeoutMs));
  if (timeout <= 0) {
    return undefined;
  }
  const res = execSyncResult(["gh", "api", path], { timeout });
  if (res.code !== 0) {
    return undefined;
  }
  try {
    const parsed = schema.safeParse(JSON.parse(res.stdout));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

export type StaticRunClass =
  | "active"
  | "failed"
  | "green"
  | "not-static"
  | "pending-jobs"
  | "retryable";

/** Proven `actions/checkout` infra failure: the checkout step failed/timed out/cancelled and 0 later workflow steps ran. */
const isCheckoutInfraFailure = (job: StaticGateJob): boolean => {
  const { steps } = job;
  if (!steps || steps.length === 0) {
    return false;
  }
  const checkoutIdx = steps.findIndex((step) =>
    step.name.startsWith(CHECKOUT_STEP_PREFIX)
  );
  if (checkoutIdx === -1) {
    return false;
  }
  const checkoutStep = steps[checkoutIdx];
  if (
    checkoutStep?.conclusion !== "failure" &&
    checkoutStep?.conclusion !== "timed_out" &&
    checkoutStep?.conclusion !== "cancelled"
  ) {
    return false;
  }
  return steps
    .slice(checkoutIdx + 1)
    .filter((step) => !TEARDOWN_STEP.test(step.name))
    .every(
      (step) =>
        (step.conclusion === "skipped" ||
          step.conclusion === null ||
          step.conclusion === undefined) &&
        step.status !== "in_progress"
    );
};

/** Classifies a trusted unfiltered `portable.yml` run for static-gate waiting and single-retry decisions. */
export const classifyStaticRun = (
  run: StaticGateRun,
  jobs: StaticGateJob[]
): StaticRunClass => {
  const staticJob = jobs.find((job) => job.name === STATIC_JOB_NAME);
  if (staticJob !== undefined) {
    if (staticJob.conclusion === "skipped") {
      return "not-static";
    }
    if (staticJob.status !== "completed") {
      return "active";
    }
    if (staticJob.conclusion === "success") {
      return "green";
    }
    if (staticJob.conclusion === "cancelled") {
      return "retryable";
    }
    if (
      (staticJob.conclusion === "failure" ||
        staticJob.conclusion === "timed_out") &&
      isCheckoutInfraFailure(staticJob)
    ) {
      return "retryable";
    }
    return "failed";
  }

  // In portable.yml, other check jobs start only after `static` is green or skipped; their presence without `static` means non-static.
  if (jobs.some((job) => !NON_CHECK_JOBS.has(job.name))) {
    return "not-static";
  }
  const planJob = jobs.find((job) => job.name === PLAN_JOB_NAME);
  if (planJob?.status === "completed") {
    if (planJob.conclusion === "cancelled") {
      return "retryable";
    }
    if (
      planJob.conclusion === "failure" ||
      planJob.conclusion === "timed_out"
    ) {
      return isCheckoutInfraFailure(planJob) ? "retryable" : "failed";
    }
    return run.status === "completed" ? "not-static" : "pending-jobs";
  }
  if (run.status === "completed") {
    return run.conclusion === "cancelled" ? "retryable" : "not-static";
  }
  return "pending-jobs";
};

const runUrlOf = (run: StaticGateRun, repository: string): string =>
  run.html_url ??
  (repository
    ? `https://github.com/${repository}/actions/runs/${run.id}`
    : `run #${run.id}`);

export interface EnsureStaticCheckInput {
  baseOid: string;
  body: string;
  dispatchStaticWorkflow: (
    headRefName: string,
    timeoutMs?: number
  ) => {
    error?: string;
    ok: boolean;
  };
  files: string[];
  headRefName: string;
  headRefOid: string;
  headRepositoryNameWithOwner?: string;
  isBaseShaStaticRed: (
    baseOid: string,
    remainingMs?: () => number
  ) => boolean | "timeout" | undefined;
  isCrossRepository?: boolean;
  isReadOnly?: boolean;
  jobsAppearTimeoutMs?: number;
  log?: (message: string) => void;
  mergeBaseOid: string;
  now?: () => number;
  pollIntervalMs?: number;
  readJobs: (runId: number, timeoutMs?: number) => StaticGateJob[] | undefined;
  readRuns: (sha: string, timeoutMs?: number) => StaticGateRun[] | undefined;
  repository: string;
  sleep?: (ms: number) => void;
  waitTimeoutMs?: number;
}

export interface EnsureStaticCheckOutcome {
  errors: string[];
  waited: boolean;
}

interface InspectedRun {
  classification: StaticRunClass;
  jobs: StaticGateJob[];
  run: StaticGateRun;
}

const inspectTrustedRuns = (
  runs: StaticGateRun[],
  headRefOid: string,
  readJobs: (runId: number) => StaticGateJob[] | undefined,
  hasBudget?: () => boolean
): InspectedRun[] | "timeout" | undefined => {
  const out: InspectedRun[] = [];
  for (const run of runs) {
    if (!isTrustedUnfilteredRun(run, headRefOid)) {
      continue;
    }
    if (hasBudget !== undefined && !hasBudget()) {
      return "timeout";
    }
    const jobs = readJobs(run.id);
    if (hasBudget !== undefined && !hasBudget()) {
      return "timeout";
    }
    if (jobs === undefined) {
      return undefined;
    }
    out.push({ classification: classifyStaticRun(run, jobs), jobs, run });
  }
  return out;
};

/**
 * Ensures `"Static checks (Linux)"` is green on `headRefOid`. In read-only mode (`--check-only` or locked merge),
 * never dispatches or waits. Otherwise (`--prepare`), adopts an active static run or dispatches `group=static` once,
 * polls under one shared deadline (6m), and retries at most once on `cancelled` or proven `actions/checkout` failure.
 */
export const ensureStaticCheckForMerge = (
  input: EnsureStaticCheckInput
): EnsureStaticCheckOutcome => {
  if (!needsStaticGate(input.files)) {
    return { errors: [], waited: false };
  }
  const shortHead = input.headRefOid.slice(0, 12);
  const log =
    input.log ??
    ((message: string): void => {
      process.stderr.write(`${message}\n`);
    });
  const now = input.now ?? Date.now;
  const sleep =
    input.sleep ??
    ((ms: number): void => {
      Bun.sleepSync(ms);
    });
  const waitTimeoutMs = input.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
  const pollIntervalMs = input.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const jobsAppearTimeoutMs =
    input.jobsAppearTimeoutMs ?? DEFAULT_JOBS_APPEAR_TIMEOUT_MS;
  const deadline = now() + waitTimeoutMs;
  const remainingMs = (): number => deadline - now();
  let waited = false;
  let lastRunUrl: string | undefined;

  const timedOutOutcome = (): EnsureStaticCheckOutcome => {
    const suffix = lastRunUrl === undefined ? "" : ` (${lastRunUrl})`;
    return {
      errors: [
        `Timed out after ${Math.ceil(waitTimeoutMs / 60_000)}m waiting for "${STATIC_JOB_NAME}" on ${shortHead}${suffix}.`,
      ],
      waited,
    };
  };

  const initialRunsBudget = remainingMs();
  if (initialRunsBudget <= 0) {
    return timedOutOutcome();
  }
  const initialRuns = input.readRuns(input.headRefOid, initialRunsBudget);
  if (remainingMs() <= 0) {
    return timedOutOutcome();
  }
  if (initialRuns === undefined) {
    return {
      errors: [
        `Could not verify "${STATIC_JOB_NAME}" on ${shortHead} from GitHub Actions; retry once GitHub is reachable`,
      ],
      waited: false,
    };
  }
  const initialInspected = inspectTrustedRuns(
    initialRuns,
    input.headRefOid,
    (runId) => input.readJobs(runId, remainingMs()),
    () => remainingMs() > 0
  );
  if (initialInspected === "timeout" || remainingMs() <= 0) {
    return timedOutOutcome();
  }
  if (initialInspected === undefined) {
    return {
      errors: [
        `Could not verify "${STATIC_JOB_NAME}" jobs on ${shortHead} from GitHub Actions; retry once GitHub is reachable`,
      ],
      waited: false,
    };
  }
  if (initialInspected.some((item) => item.classification === "green")) {
    return { errors: [], waited: false };
  }
  if (hasInheritedBypass(input.body)) {
    const isBaseRed = initialInspected.some((item) =>
      item.jobs.some(isBaseStaticFailed)
    );
    if (input.mergeBaseOid === input.baseOid && isBaseRed) {
      return { errors: [], waited: false };
    }
    if (remainingMs() <= 0) {
      return timedOutOutcome();
    }
    const baseStaticRed = input.isBaseShaStaticRed(input.baseOid, remainingMs);
    if (baseStaticRed === "timeout" || remainingMs() <= 0) {
      return timedOutOutcome();
    }
    if (baseStaticRed === true) {
      return { errors: [], waited: false };
    }
    if (baseStaticRed === undefined) {
      return {
        errors: [
          `Static-check-inherited refused: could not verify "${STATIC_JOB_NAME}" on origin/main (${input.baseOid.slice(0, 12)}) from GitHub Actions; retry once GitHub is reachable.`,
        ],
        waited: false,
      };
    }
    return {
      errors: [
        `Static-check-inherited refused: origin/main (${input.baseOid.slice(0, 12)}) is not proven red in "${STATIC_JOB_NAME}". Fix the static check failure and re-run \`gh workflow run portable.yml --ref <branch> -f group=static\`.`,
      ],
      waited: false,
    };
  }
  if (input.isReadOnly === true) {
    return {
      errors: [
        `Main requires passing "${STATIC_JOB_NAME}" (~90s) on exact head ${shortHead}. Dispatch \`gh workflow run portable.yml --ref <branch> -f group=static\` and wait for it to pass (or, only when origin/main itself is red, add \`Static-check-inherited: <reason>\` to the PR body).`,
      ],
      waited: false,
    };
  }

  const headRepo = input.headRepositoryNameWithOwner?.trim() ?? "";
  if (
    input.isCrossRepository === true ||
    headRepo === "" ||
    headRepo.toLowerCase() !== input.repository.toLowerCase() ||
    input.headRefName.trim() === ""
  ) {
    return {
      errors: [
        `Refusing to auto-dispatch "${STATIC_JOB_NAME}" for cross-repo/fork PR (${headRepo || "unknown"} !== ${input.repository}); run static checks manually or push to a same-repo branch.`,
      ],
      waited: false,
    };
  }

  const preDispatchRunIds = new Set<number>();
  const ignoredRunIds = new Set<number>();
  let retriesUsed = 0;
  let trackedRunId: number | undefined;
  let pendingJobsSince: number | undefined;
  let dispatched = false;

  const dispatchOnce = (
    reason: string
  ): { error?: string; timedOut: boolean } => {
    const left = remainingMs();
    if (left <= 0) {
      return { timedOut: true };
    }
    log(
      `Dispatching "${STATIC_JOB_NAME}" (${WORKFLOW_FILE} --ref ${input.headRefName} -f group=static; ${reason})...`
    );
    const res = input.dispatchStaticWorkflow(input.headRefName, left);
    if (!res.ok) {
      return remainingMs() <= 0
        ? { timedOut: true }
        : {
            error: `Failed to dispatch "${STATIC_JOB_NAME}" on ${input.headRefName}: ${res.error ?? "unknown error"}`,
            timedOut: false,
          };
    }
    return { timedOut: false };
  };

  const maybeRetry = (
    failedRun: StaticGateRun,
    runs: StaticGateRun[]
  ): { error?: string; timedOut: boolean } => {
    const url = runUrlOf(failedRun, input.repository);
    if (retriesUsed >= MAX_AUTO_RETRIES) {
      return {
        error: `"${STATIC_JOB_NAME}" was cancelled or hit an infra failure again after automatic retry on ${shortHead} (${url}).`,
        timedOut: false,
      };
    }
    retriesUsed += 1;
    ignoredRunIds.add(failedRun.id);
    for (const r of runs) {
      preDispatchRunIds.add(r.id);
    }
    const dispatchedRetry = dispatchOnce(
      `automatic retry ${retriesUsed}/${MAX_AUTO_RETRIES} after cancelled/checkout failure at ${url}`
    );
    if (dispatchedRetry.timedOut) {
      return { timedOut: true };
    }
    return dispatchedRetry.error === undefined
      ? { timedOut: false }
      : {
          error: `${dispatchedRetry.error} (previous run: ${url})`,
          timedOut: false,
        };
  };

  const activeStatic = initialInspected.find(
    (item) =>
      ACTIVE_STATUSES.has(item.run.status) && item.classification === "active"
  );
  const pendingJobsRun = initialInspected.find(
    (item) =>
      ACTIVE_STATUSES.has(item.run.status) &&
      item.classification === "pending-jobs"
  );
  if (activeStatic !== undefined) {
    trackedRunId = activeStatic.run.id;
    lastRunUrl = runUrlOf(activeStatic.run, input.repository);
    log(
      `Waiting for active "${STATIC_JOB_NAME}" on ${shortHead} (${lastRunUrl})...`
    );
  } else if (pendingJobsRun !== undefined) {
    trackedRunId = pendingJobsRun.run.id;
    pendingJobsSince = now();
    lastRunUrl = runUrlOf(pendingJobsRun.run, input.repository);
    log(
      `Waiting briefly for jobs on active workflow run (${lastRunUrl}) to see if it includes "${STATIC_JOB_NAME}"...`
    );
  } else {
    const priorFailed = initialInspected
      .filter((item) => item.classification === "failed")
      .sort((a, b) => b.run.id - a.run.id)[0];
    if (priorFailed !== undefined) {
      return {
        errors: [
          `"${STATIC_JOB_NAME}" failed on ${shortHead} (${runUrlOf(priorFailed.run, input.repository)}); fix the failure and re-run.`,
        ],
        waited: false,
      };
    }
    for (const r of initialRuns) {
      preDispatchRunIds.add(r.id);
    }
    const initialDispatch = dispatchOnce(`head ${shortHead}`);
    if (initialDispatch.timedOut) {
      return timedOutOutcome();
    }
    if (initialDispatch.error !== undefined) {
      return { errors: [initialDispatch.error], waited: false };
    }
    dispatched = true;
    waited = true;
  }

  while (remainingMs() > 0) {
    const beforeSleep = remainingMs();
    if (beforeSleep <= 0) {
      break;
    }
    sleep(Math.min(pollIntervalMs, beforeSleep));
    waited = true;

    const beforeRuns = remainingMs();
    if (beforeRuns <= 0) {
      break;
    }
    const runs = input.readRuns(input.headRefOid, beforeRuns);
    if (remainingMs() <= 0) {
      break;
    }
    if (runs === undefined) {
      return {
        errors: [
          `Could not verify "${STATIC_JOB_NAME}" on ${shortHead} from GitHub Actions while waiting; retry once GitHub is reachable`,
        ],
        waited,
      };
    }
    const inspected = inspectTrustedRuns(
      runs,
      input.headRefOid,
      (runId) => input.readJobs(runId, remainingMs()),
      () => remainingMs() > 0
    );
    if (inspected === "timeout" || remainingMs() <= 0) {
      break;
    }
    if (inspected === undefined) {
      return {
        errors: [
          `Could not verify "${STATIC_JOB_NAME}" jobs on ${shortHead} from GitHub Actions while waiting; retry once GitHub is reachable`,
        ],
        waited,
      };
    }
    if (inspected.some((item) => item.classification === "green")) {
      return { errors: [], waited };
    }

    if (!dispatched) {
      const currentTrackedId = trackedRunId;
      const tracked =
        currentTrackedId === undefined
          ? undefined
          : inspected.find((item) => item.run.id === currentTrackedId);
      if (tracked === undefined || tracked.classification === "not-static") {
        const otherActive = inspected.find(
          (item) =>
            ACTIVE_STATUSES.has(item.run.status) &&
            item.classification === "active"
        );
        if (otherActive !== undefined) {
          trackedRunId = otherActive.run.id;
          lastRunUrl = runUrlOf(otherActive.run, input.repository);
          pendingJobsSince = undefined;
          continue;
        }
        const existingFailed = inspected
          .filter((item) => item.classification === "failed")
          .sort((a, b) => b.run.id - a.run.id)[0];
        if (existingFailed !== undefined) {
          return {
            errors: [
              `"${STATIC_JOB_NAME}" failed on ${shortHead} (${runUrlOf(existingFailed.run, input.repository)}); fix the failure and re-run.`,
            ],
            waited,
          };
        }
        for (const r of runs) {
          preDispatchRunIds.add(r.id);
        }
        const dispatchedNext = dispatchOnce(
          "active run did not include static checks"
        );
        if (dispatchedNext.timedOut) {
          break;
        }
        if (dispatchedNext.error !== undefined) {
          return { errors: [dispatchedNext.error], waited };
        }
        trackedRunId = undefined;
        pendingJobsSince = undefined;
        dispatched = true;
        continue;
      }
      lastRunUrl = runUrlOf(tracked.run, input.repository);
      if (tracked.classification === "active") {
        pendingJobsSince = undefined;
        continue;
      }
      if (tracked.classification === "pending-jobs") {
        if (
          pendingJobsSince === undefined ||
          now() - pendingJobsSince < jobsAppearTimeoutMs
        ) {
          continue;
        }
        const otherActive = inspected.find(
          (item) =>
            ACTIVE_STATUSES.has(item.run.status) &&
            item.classification === "active"
        );
        if (otherActive !== undefined) {
          trackedRunId = otherActive.run.id;
          lastRunUrl = runUrlOf(otherActive.run, input.repository);
          pendingJobsSince = undefined;
          continue;
        }
        const existingFailed = inspected
          .filter((item) => item.classification === "failed")
          .sort((a, b) => b.run.id - a.run.id)[0];
        if (existingFailed !== undefined) {
          return {
            errors: [
              `"${STATIC_JOB_NAME}" failed on ${shortHead} (${runUrlOf(existingFailed.run, input.repository)}); fix the failure and re-run.`,
            ],
            waited,
          };
        }
        for (const r of runs) {
          preDispatchRunIds.add(r.id);
        }
        const dispatchedNext = dispatchOnce(
          "no active run includes static checks"
        );
        if (dispatchedNext.timedOut) {
          break;
        }
        if (dispatchedNext.error !== undefined) {
          return { errors: [dispatchedNext.error], waited };
        }
        trackedRunId = undefined;
        pendingJobsSince = undefined;
        dispatched = true;
        continue;
      }
      if (tracked.classification === "retryable") {
        const retried = maybeRetry(tracked.run, runs);
        if (retried.timedOut) {
          break;
        }
        if (retried.error !== undefined) {
          return { errors: [retried.error], waited };
        }
        trackedRunId = undefined;
        pendingJobsSince = undefined;
        dispatched = true;
        continue;
      }
      return {
        errors: [
          `"${STATIC_JOB_NAME}" failed on ${shortHead} (${lastRunUrl}); fix the failure and re-run.`,
        ],
        waited,
      };
    }

    const current = inspected
      .filter(
        (item) =>
          !preDispatchRunIds.has(item.run.id) &&
          !ignoredRunIds.has(item.run.id) &&
          item.classification !== "not-static"
      )
      .sort((a, b) => b.run.id - a.run.id)[0];
    if (current === undefined) {
      continue;
    }
    lastRunUrl = runUrlOf(current.run, input.repository);
    if (
      current.classification === "active" ||
      current.classification === "pending-jobs"
    ) {
      continue;
    }
    if (current.classification === "retryable") {
      const retried = maybeRetry(current.run, runs);
      if (retried.timedOut) {
        break;
      }
      if (retried.error !== undefined) {
        return { errors: [retried.error], waited };
      }
      continue;
    }
    return {
      errors: [
        `"${STATIC_JOB_NAME}" failed on ${shortHead} (${lastRunUrl}); fix the failure and re-run.`,
      ],
      waited,
    };
  }

  return timedOutOutcome();
};

export const createGitHubStaticGateReader = (repository: string) => {
  const readRuns = (
    sha: string,
    timeoutMs?: number
  ): StaticGateRun[] | undefined =>
    ghJson(
      `repos/${repository}/actions/workflows/${WORKFLOW_FILE}/runs?head_sha=${sha}&per_page=${RUNS_PAGE}`,
      RunsResponseSchema,
      timeoutMs
    )?.workflow_runs;
  const readJobs = (
    runId: number,
    timeoutMs?: number
  ): StaticGateJob[] | undefined =>
    ghJson(
      `repos/${repository}/actions/runs/${runId}/jobs?per_page=${JOBS_PAGE}`,
      JobsResponseSchema,
      timeoutMs
    )?.jobs;
  const dispatchStaticWorkflow = (
    headRefName: string,
    timeoutMs?: number
  ): { error?: string; ok: boolean } => {
    const timeout =
      timeoutMs === undefined
        ? GH_DISPATCH_TIMEOUT_MS
        : Math.min(GH_DISPATCH_TIMEOUT_MS, Math.floor(timeoutMs));
    if (timeout <= 0) {
      return { error: "wait deadline exceeded before dispatch", ok: false };
    }
    const res = execSyncResult(
      [
        "gh",
        "workflow",
        "run",
        WORKFLOW_FILE,
        "--repo",
        repository,
        "--ref",
        headRefName,
        "-f",
        "group=static",
      ],
      { timeout }
    );
    if (res.code !== 0) {
      return {
        error:
          res.stderr.trim() ||
          res.stdout.trim() ||
          `gh workflow run exited ${res.code}`,
        ok: false,
      };
    }
    return { ok: true };
  };
  return {
    dispatchStaticWorkflow,
    isBaseShaStaticRed: (
      baseOid: string,
      remainingMs?: () => number
    ): boolean | "timeout" | undefined => {
      if (remainingMs !== undefined && remainingMs() <= 0) {
        return "timeout";
      }
      const runs = readRuns(baseOid, remainingMs?.());
      if (remainingMs !== undefined && remainingMs() <= 0) {
        return "timeout";
      }
      return runs === undefined
        ? undefined
        : inspectBaseShaStaticRed(
            runs,
            (runId) => readJobs(runId, remainingMs?.()),
            baseOid,
            remainingMs === undefined ? undefined : () => remainingMs() > 0
          );
    },
    readJobs,
    readRuns,
    readVerdictForHead: (headRefOid: string): StaticRunVerdict | undefined => {
      const runs = readRuns(headRefOid);
      return runs === undefined
        ? undefined
        : staticRunVerdictOf(runs, readJobs, headRefOid);
    },
  };
};
