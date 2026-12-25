// Fast (~90s) `Static checks (Linux)` merge gate for `main`: keeps `main` green so promotion stops burning 4–6 repair
// rounds, while never waiting on slow 20-min Mac/Windows suites. Direct-only PRs (docs/markdown outside strict/release
// paths) need no CI wait; red-`main` repair PRs can pass `Static-check-inherited: <reason>` ONLY when `main` itself is
// proven red (`Base / Static checks (Linux)` failed on the PR's run or `Static checks (Linux)` failed on `baseOid`).
import { z } from "zod";

import policy from "../../.work-on-code.json" with { type: "json" };
import { isReleasePath } from "../gates/check-scope";
import { execSyncResult } from "../shared/script-cli";
import { unfencedLines } from "./door-helpers";

const WORKFLOW_PATH = ".github/workflows/portable.yml";
const STATIC_JOB_NAME = "Static checks (Linux)";
const BASE_STATIC_JOB_NAME = "Base / Static checks (Linux)";
const BASE_CHECK_STEP_NAME = "Run synthetic checks";
const ALLOWED_EVENTS = new Set(["pull_request", "push", "workflow_dispatch"]);
const FILTERED_TAG = "[filtered";
const INHERITED_LINE = /^Static-check-inherited:\s*(?<reason>.+)$/iu;
const GH_TIMEOUT_MS = 15_000;
const RUNS_PAGE = 20;
const JOBS_PAGE = 50;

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
  display_title: z.string().default(""),
  event: z.string(),
  head_sha: z.string(),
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
});

const JobSchema = z.object({
  conclusion: z.string().nullish(),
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

export const createGitHubStaticGateReader = (repository: string) => {
  const readRuns = (sha: string): StaticGateRun[] | undefined =>
    ghJson(
      `repos/${repository}/actions/workflows/portable.yml/runs?head_sha=${sha}&per_page=${RUNS_PAGE}`,
      RunsResponseSchema
    )?.workflow_runs;
  const readJobs = (runId: number): StaticGateJob[] | undefined =>
    ghJson(
      `repos/${repository}/actions/runs/${runId}/jobs?per_page=${JOBS_PAGE}`,
      JobsResponseSchema
    )?.jobs;
  return {
    isBaseShaStaticRed: (baseOid: string): boolean | undefined => {
      const runs = readRuns(baseOid);
      return runs === undefined
        ? undefined
        : isShaStaticRedOf(runs, readJobs, baseOid);
    },
    readVerdictForHead: (headRefOid: string): StaticRunVerdict | undefined => {
      const runs = readRuns(headRefOid);
      return runs === undefined
        ? undefined
        : staticRunVerdictOf(runs, readJobs, headRefOid);
    },
  };
};
