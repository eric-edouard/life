// Pure verdict, classification, and schema helpers for the static Linux merge gate.
import { z } from "zod";

import policy from "../../.work-on-code.json" with { type: "json" };
import { isReleasePath } from "../gates/check-scope";
import { execSyncResult } from "../shared/script-cli";
import { unfencedLines } from "./door-helpers";

export const WORKFLOW_FILE = "portable.yml";
export const WORKFLOW_PATH = `.github/workflows/${WORKFLOW_FILE}`;
export const STATIC_JOB_NAME = "Static checks (Linux)";
export const PLAN_JOB_NAME = "Plan checks";
export const BASE_STATIC_JOB_NAME = "Base / Static checks (Linux)";
export const BASE_CHECK_STEP_NAME = "Run synthetic checks";
export const CHECKOUT_STEP_PREFIX = "Run actions/checkout@";
export const TEARDOWN_STEP = /^(?:Post |Complete job$)/u;
export const ALLOWED_EVENTS = new Set([
  "pull_request",
  "push",
  "workflow_dispatch",
]);
export const ACTIVE_STATUSES = new Set([
  "queued",
  "in_progress",
  "waiting",
  "requested",
  "pending",
]);
export const NON_CHECK_JOBS = new Set([
  PLAN_JOB_NAME,
  "Report dispatch start",
  "Report dispatch result",
]);
export const FILTERED_TAG = "[filtered";
export const INHERITED_LINE = /^Static-check-inherited:\s*(?<reason>.+)$/iu;
export const GH_TIMEOUT_MS = 15_000;
export const GH_DISPATCH_TIMEOUT_MS = 20_000;
export const RUNS_PAGE = 20;
export const JOBS_PAGE = 50;
export const DEFAULT_WAIT_TIMEOUT_MS = 6 * 60_000;
export const DEFAULT_POLL_INTERVAL_MS = 10_000;
// Wait long enough for queued runs to materialize jobs before treating a jobless run as non-static.
export const DEFAULT_JOBS_APPEAR_TIMEOUT_MS = 180_000;
export const MAX_AUTO_RETRIES = 1;

export const directGlobs = policy.directToMain.map(
  (pattern: string): Bun.Glob => new Bun.Glob(pattern)
);
export const strictGlobs = policy.strict
  .filter((pattern: string): boolean => !pattern.startsWith("!"))
  .map((pattern: string): Bun.Glob => new Bun.Glob(pattern));

export const isDirectPath = (file: string): boolean =>
  directGlobs.some((g: Bun.Glob): boolean => g.match(file)) &&
  !strictGlobs.some((g: Bun.Glob): boolean => g.match(file)) &&
  !isReleasePath(file);

/** Direct-only PRs (e.g. non-strict docs) skip the static gate; empty lists and strict/release paths always require it. */
export const needsStaticGate = (files: string[]): boolean =>
  files.length === 0 || !files.every(isDirectPath);

export const RunSchema = z.object({
  conclusion: z.string().nullish(),
  display_title: z.string().default(""),
  event: z.string(),
  head_sha: z.string(),
  html_url: z.string().optional(),
  id: z.number().int().positive(),
  path: z.string(),
  status: z.string(),
});

export const RunsResponseSchema = z.object({
  workflow_runs: z.array(RunSchema),
});

export const JobStepSchema = z.object({
  conclusion: z.string().nullish(),
  name: z.string(),
  status: z.string().nullish(),
});

export const JobSchema = z.object({
  conclusion: z.string().nullish(),
  html_url: z.string().optional(),
  name: z.string(),
  status: z.string(),
  steps: z.array(JobStepSchema).nullish(),
});

export const JobsResponseSchema = z.object({
  jobs: z.array(JobSchema),
});

export type StaticGateRun = z.infer<typeof RunSchema>;
export type StaticGateJob = z.infer<typeof JobSchema>;

export interface StaticRunVerdict {
  isBaseRed: boolean;
  isGreen: boolean;
}

export const isTrustedUnfilteredRun = (
  run: StaticGateRun,
  sha: string
): boolean =>
  run.path.split("@")[0] === WORKFLOW_PATH &&
  run.head_sha.toLowerCase() === sha.toLowerCase() &&
  ALLOWED_EVENTS.has(run.event) &&
  !run.display_title.includes(FILTERED_TAG);

export const isBaseStaticFailed = (job: StaticGateJob): boolean =>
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

export const inspectBaseShaStaticRed = (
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

export const hasInheritedBypass = (body: string): boolean =>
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

export const ghJson = <S extends z.ZodType>(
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
export const isCheckoutInfraFailure = (job: StaticGateJob): boolean => {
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
