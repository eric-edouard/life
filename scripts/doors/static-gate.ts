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
const PLAN_STEP_NAME = "Plan hosted check groups";
const BASE_STATIC_JOB_NAME = "Base / Static checks (Linux)";
const BASE_CHECK_STEP_NAME = "Run synthetic checks";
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

export const isShaStaticRedOf = (
  runs: StaticGateRun[],
  readJobs: (runId: number) => StaticGateJob[] | undefined,
  sha: string
): boolean => {
  let hasFailure = false;
  for (const run of runs) {
    if (!isTrustedUnfilteredRun(run, sha)) {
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
  return hasFailure;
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
    const isRed =
      (input.mergeBaseOid === input.baseOid && verdict.isBaseRed) ||
      input.isBaseShaStaticRed(input.baseOid) === true;
    if (isRed) {
      return [];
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
  schema: S
): z.infer<S> | undefined => {
  const res = execSyncResult(["gh", "api", path], { timeout: GH_TIMEOUT_MS });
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

const isPreStepInfraFailure = (
  job: StaticGateJob,
  targetStepName: string
): boolean => {
  const { steps } = job;
  if (!steps || steps.length === 0) {
    return false;
  }
  const targetIdx = steps.findIndex((step) => step.name === targetStepName);
  const targetStep = targetIdx === -1 ? undefined : steps[targetIdx];
  if (
    targetStep?.conclusion === "failure" ||
    targetStep?.conclusion === "success"
  ) {
    return false;
  }
  const before = targetIdx === -1 ? steps : steps.slice(0, targetIdx);
  return before.some(
    (step) =>
      step.conclusion === "failure" ||
      step.conclusion === "timed_out" ||
      step.conclusion === "cancelled"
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
      isPreStepInfraFailure(staticJob, BASE_CHECK_STEP_NAME)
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
      return isPreStepInfraFailure(planJob, PLAN_STEP_NAME)
        ? "retryable"
        : "failed";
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
  dispatchStaticWorkflow: (headRefName: string) => {
    error?: string;
    ok: boolean;
  };
  files: string[];
  headRefName: string;
  headRefOid: string;
  headRepositoryNameWithOwner?: string;
  isBaseShaStaticRed: (baseOid: string) => boolean | undefined;
  isCrossRepository?: boolean;
  isReadOnly?: boolean;
  jobsAppearTimeoutMs?: number;
  log?: (message: string) => void;
  mergeBaseOid: string;
  now?: () => number;
  pollIntervalMs?: number;
  readJobs: (runId: number) => StaticGateJob[] | undefined;
  readRuns: (sha: string) => StaticGateRun[] | undefined;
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
  readJobs: (runId: number) => StaticGateJob[] | undefined
): InspectedRun[] | undefined => {
  const out: InspectedRun[] = [];
  for (const run of runs) {
    if (!isTrustedUnfilteredRun(run, headRefOid)) {
      continue;
    }
    const jobs = readJobs(run.id);
    if (jobs === undefined) {
      return undefined;
    }
    out.push({ classification: classifyStaticRun(run, jobs), jobs, run });
  }
  return out;
};

/**
 * Ensures `"Static checks (Linux)"` is green on `headRefOid`. In read-only mode (`--check-only`), never dispatches or
 * waits. Otherwise, adopts an active static run or dispatches `group=static` once, polls boundedly (6m), and retries
 * at most once on `cancelled` or pre-`"Run synthetic checks"` infra failure.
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

  const initialRuns = input.readRuns(input.headRefOid);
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
    input.readJobs
  );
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
    const isRed =
      (input.mergeBaseOid === input.baseOid && isBaseRed) ||
      input.isBaseShaStaticRed(input.baseOid) === true;
    if (isRed) {
      return { errors: [], waited: false };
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
  let waited = false;
  let lastRunUrl: string | undefined;

  const dispatchOnce = (reason: string): string | undefined => {
    log(
      `Dispatching "${STATIC_JOB_NAME}" (${WORKFLOW_FILE} --ref ${input.headRefName} -f group=static; ${reason})...`
    );
    const res = input.dispatchStaticWorkflow(input.headRefName);
    if (!res.ok) {
      return `Failed to dispatch "${STATIC_JOB_NAME}" on ${input.headRefName}: ${res.error ?? "unknown error"}`;
    }
    return undefined;
  };

  const maybeRetry = (
    failedRun: StaticGateRun,
    runs: StaticGateRun[]
  ): string | undefined => {
    const url = runUrlOf(failedRun, input.repository);
    if (retriesUsed >= MAX_AUTO_RETRIES) {
      return `"${STATIC_JOB_NAME}" was cancelled or hit an infra failure again after automatic retry on ${shortHead} (${url}).`;
    }
    retriesUsed += 1;
    ignoredRunIds.add(failedRun.id);
    for (const r of runs) {
      preDispatchRunIds.add(r.id);
    }
    const err = dispatchOnce(
      `automatic retry ${retriesUsed}/${MAX_AUTO_RETRIES} after cancelled/infra failure at ${url}`
    );
    return err === undefined ? undefined : `${err} (previous run: ${url})`;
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
    const err = dispatchOnce(`head ${shortHead}`);
    if (err !== undefined) {
      return { errors: [err], waited: false };
    }
    dispatched = true;
    waited = true;
  }

  const deadline = now() + waitTimeoutMs;
  while (now() < deadline) {
    const remaining = deadline - now();
    if (remaining <= 0) {
      break;
    }
    sleep(Math.min(pollIntervalMs, remaining));
    waited = true;

    const runs = input.readRuns(input.headRefOid);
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
      input.readJobs
    );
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
      if (trackedRunId !== undefined) {
        const currentTrackedId = trackedRunId;
        const tracked = inspected.find(
          (item) => item.run.id === currentTrackedId
        );
        if (tracked === undefined || tracked.classification === "not-static") {
          for (const r of runs) {
            preDispatchRunIds.add(r.id);
          }
          const err = dispatchOnce("active run did not include static checks");
          if (err !== undefined) {
            return { errors: [err], waited };
          }
          trackedRunId = undefined;
          dispatched = true;
          continue;
        }
        lastRunUrl = runUrlOf(tracked.run, input.repository);
        if (
          tracked.classification === "active" ||
          tracked.classification === "pending-jobs"
        ) {
          continue;
        }
        if (tracked.classification === "retryable") {
          const err = maybeRetry(tracked.run, runs);
          if (err !== undefined) {
            return { errors: [err], waited };
          }
          trackedRunId = undefined;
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

      const appearedActive = inspected.find(
        (item) =>
          ACTIVE_STATUSES.has(item.run.status) &&
          item.classification === "active"
      );
      if (appearedActive !== undefined) {
        trackedRunId = appearedActive.run.id;
        lastRunUrl = runUrlOf(appearedActive.run, input.repository);
        pendingJobsSince = undefined;
        continue;
      }
      const stillPending = inspected.some(
        (item) =>
          ACTIVE_STATUSES.has(item.run.status) &&
          item.classification === "pending-jobs"
      );
      if (
        stillPending &&
        now() - (pendingJobsSince ?? now()) < jobsAppearTimeoutMs
      ) {
        continue;
      }
      for (const r of runs) {
        preDispatchRunIds.add(r.id);
      }
      const err = dispatchOnce("no active run includes static checks");
      if (err !== undefined) {
        return { errors: [err], waited };
      }
      pendingJobsSince = undefined;
      dispatched = true;
      continue;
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
      const err = maybeRetry(current.run, runs);
      if (err !== undefined) {
        return { errors: [err], waited };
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

  const suffix = lastRunUrl === undefined ? "" : ` (${lastRunUrl})`;
  return {
    errors: [
      `Timed out after ${Math.ceil(waitTimeoutMs / 60_000)}m waiting for "${STATIC_JOB_NAME}" on ${shortHead}${suffix}.`,
    ],
    waited,
  };
};

export const createGitHubStaticGateReader = (repository: string) => {
  const readRuns = (sha: string): StaticGateRun[] | undefined =>
    ghJson(
      `repos/${repository}/actions/workflows/${WORKFLOW_FILE}/runs?head_sha=${sha}&per_page=${RUNS_PAGE}`,
      RunsResponseSchema
    )?.workflow_runs;
  const readJobs = (runId: number): StaticGateJob[] | undefined =>
    ghJson(
      `repos/${repository}/actions/runs/${runId}/jobs?per_page=${JOBS_PAGE}`,
      JobsResponseSchema
    )?.jobs;
  const dispatchStaticWorkflow = (
    headRefName: string
  ): { error?: string; ok: boolean } => {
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
      { timeout: GH_DISPATCH_TIMEOUT_MS }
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
    isBaseShaStaticRed: (baseOid: string): boolean | undefined => {
      const runs = readRuns(baseOid);
      return runs === undefined
        ? undefined
        : isShaStaticRedOf(runs, readJobs, baseOid);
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
