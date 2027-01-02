// Consumes exact-commit, trusted-workflow synthetic check passes from GitHub Actions.
// Private/live local checks are never skipped here; any mismatch or offline state falls back to local execution.

import { z } from "zod";

import { execSyncResult } from "../shared/script-cli";
import { hasStaticTests, scopeOf } from "./check-scope";
import { hostedGroups } from "./hosted-check";

const TRUSTED_WORKFLOW_PATH = ".github/workflows/portable.yml";
const FILTERED_TITLE_TAG = "[filtered";
const SCOPED_TAG_RE = /\[scoped\b/u;
const SCOPED_TITLE_RE = /\[scoped:(?<base>[0-9a-f]{7,40})\]/u;
const GH_TIMEOUT_MS = 5000;
const ALLOWED_EVENTS = new Set(["pull_request", "push", "workflow_dispatch"]);
const HOSTED_JOB_LABELS: Record<string, keyof typeof hostedGroups> = {
  "Static checks (Linux)": "static",
  "Voice tests (Linux)": "voice",
  "Server & script tests (Linux)": "application",
  "Server & script tests (macOS)": "application",
  "iOS & macOS Swift checks (macOS)": "apple",
};
const HOSTED_JOB_RE =
  /^check \((?<group>static|voice|application|apple), (?<runner>ubuntu-24\.04|xcode-27)\)$/u;

const SELF_CERTIFYING_PATHS = new Set([
  ".github/workflows/portable.yml",
  "scripts/gates/check-commands.ts",
  "scripts/gates/check-scope.ts",
  "scripts/gates/check-swift-targets.ts",
  "scripts/gates/check-trees.ts",
  "scripts/gates/static-tests.json",
  "scripts/gates/note-test-file.ts",
  "apps/server/src/core/git.ts",
  "scripts/gates/check.ts",
  "scripts/gates/hosted-check.ts",
  "scripts/gates/hosted-failures.ts",
  "scripts/gates/findings-baseline.ts",
  "scripts/gates/hosted-digest.ts",
  "scripts/gates/hosted-plan.ts",
  "scripts/gates/hosted-proof.ts",
  "scripts/gates/swift-check-steps.ts",
]);

const runSchema = z.object({
  display_title: z.string().default(""),
  event: z.string(),
  head_sha: z.string(),
  id: z.number(),
  path: z.string(),
  status: z.string(),
});

const runsResponseSchema = z.object({
  workflow_runs: z.array(runSchema),
});

const jobSchema = z.object({
  conclusion: z.string().nullable(),
  name: z.string(),
  status: z.string(),
});

const jobsResponseSchema = z.object({
  jobs: z.array(jobSchema),
});

export type HostedRunRecord = z.infer<typeof runSchema>;
export type HostedJobRecord = z.infer<typeof jobSchema>;

export interface HostedProofResult {
  groups: string[];
  runId: number;
  steps: ReadonlySet<string>;
}

/** A PR that changes the hosted workflow or gate harness must not self-certify via hosted proof. */
export const canReuseHostedProof = (changed: string[] | null): boolean =>
  changed !== null &&
  !changed.some((file: string): boolean => SELF_CERTIFYING_PATHS.has(file));

export interface HostedProofOptions {
  baseRef?: string;
  isFull?: boolean;
}

const isCompatibleScope = (
  title: string,
  options?: HostedProofOptions
): boolean => {
  if (!SCOPED_TAG_RE.test(title)) {
    return true;
  }
  const scoped = SCOPED_TITLE_RE.exec(title)?.groups?.base;
  if (scoped === undefined || scoped === "" || options?.isFull === true) {
    return false;
  }
  return Boolean(options?.baseRef?.startsWith(scoped));
};

/** Pure selection of trusted, unfiltered runs matching the exact commit SHA and compatible scope. */
export const selectTrustedHostedRun = (
  runs: HostedRunRecord[],
  headSha: string,
  options?: HostedProofOptions
): HostedRunRecord | undefined =>
  runs.find(
    (run: HostedRunRecord): boolean =>
      run.head_sha === headSha &&
      run.path === TRUSTED_WORKFLOW_PATH &&
      ALLOWED_EVENTS.has(run.event) &&
      !run.display_title.includes(FILTERED_TITLE_TAG) &&
      isCompatibleScope(run.display_title, options) &&
      (run.status === "completed" || run.status === "in_progress")
  );

const groupOfJob = (job: HostedJobRecord): [string, string[]] | undefined => {
  if (job.status !== "completed" || job.conclusion !== "success") {
    return undefined;
  }
  const labeledGroup = HOSTED_JOB_LABELS[job.name];
  const match = labeledGroup ? undefined : HOSTED_JOB_RE.exec(job.name);
  const groupName = labeledGroup ?? match?.groups?.group;
  const runner = labeledGroup ? "xcode-27" : match?.groups?.runner;
  if (
    runner === undefined ||
    runner === "" ||
    (groupName === "apple" && runner !== "xcode-27")
  ) {
    return undefined;
  }
  return Object.entries(hostedGroups).find(
    ([key]: [string, string[]]): boolean => key === groupName
  );
};

/** Maps successful hosted jobs from a trusted run to their exact step names. */
export const hostedProofFromJobs = (
  run: HostedRunRecord,
  jobs: HostedJobRecord[],
  changed: string[] | null,
  baseRef?: string
): HostedProofResult | undefined => {
  const entries = jobs
    .map(groupOfJob)
    .filter((entry): entry is [string, string[]] => entry !== undefined);
  const groups = entries.map(
    ([groupName]: [string, string[]]): string => groupName
  );
  const steps = new Set<string>(
    entries.flatMap(([, stepNames]: [string, string[]]): string[] => stepNames)
  );
  // The PR application job also runs the extra static suite for this selection.
  // A full application job, a static lint job or a cache hit alone cannot prove it.
  if (
    groups.includes("application") &&
    run.event === "pull_request" &&
    baseRef?.length === run.head_sha.length &&
    run.display_title === `Life CI [scoped:${baseRef}]` &&
    changed &&
    hasStaticTests(scopeOf(changed))
  ) {
    steps.add("static tests");
  }
  const runId = run.id;
  return groups.length > 0 ? { groups, runId, steps } : undefined;
};

const ghJson = (endpoint: string): unknown => {
  const res = execSyncResult(["gh", "api", endpoint], {
    timeout: GH_TIMEOUT_MS,
  });
  if (res.code !== 0) {
    return undefined;
  }
  try {
    return JSON.parse(res.stdout);
  } catch {
    return undefined;
  }
};

/** Queries GitHub for a trusted Synthetic checks run on `headSha`. Fails closed to undefined. */
export const readHostedProof = (
  headSha: string,
  changed: string[] | null,
  options?: HostedProofOptions
): HostedProofResult | undefined => {
  if (
    process.env.LIFE_NO_HOSTED_PROOF === "1" ||
    !headSha ||
    !canReuseHostedProof(changed)
  ) {
    return undefined;
  }
  const rawRuns = ghJson(
    `repos/eric-edouard/life/actions/workflows/portable.yml/runs?head_sha=${headSha}&per_page=10`
  );
  const parsedRuns = runsResponseSchema.safeParse(rawRuns);
  if (!parsedRuns.success) {
    return undefined;
  }
  const run = selectTrustedHostedRun(
    parsedRuns.data.workflow_runs,
    headSha,
    options
  );
  if (!run) {
    return undefined;
  }
  const rawJobs = ghJson(
    `repos/eric-edouard/life/actions/runs/${run.id}/jobs?per_page=20`
  );
  const parsedJobs = jobsResponseSchema.safeParse(rawJobs);
  if (!parsedJobs.success) {
    return undefined;
  }
  return hostedProofFromJobs(
    run,
    parsedJobs.data.jobs,
    changed,
    options?.baseRef
  );
};

export { jobsResponseSchema };
