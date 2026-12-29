// The promoter's hosted run: finds the dispatched portable.yml run of a candidate and verifies it, read through `gh`.
// GitHub's field names are snake_case: they are named once here, as string constants.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { z } from "zod";

import { hostedProofFromJobs, jobsResponseSchema } from "../gates/hosted-proof";
import { parseScriptArgs } from "../shared/script-cli";
import { commandOf } from "./promotion-io";
import {
  isSpareTitle,
  readPackageRecord,
  spareDeadlineOf,
  spareTitleOf,
} from "./promotion-package";
import { evidenceDirOf } from "./promotion-state";
import type { SwiftReceipt } from "./promotion-swift";
import { readSwiftReceipt } from "./promotion-swift";

/** A promotion run's title names its version and size (promotion-version.ts); filtered and scoped runs never match. */
const PROMOTION_TITLE = /^Promote v\d+\.\d+\.\d+ · \d+ changes?$/u;
const PROMOTION_GROUPS = ["static", "voice", "application", "apple"] as const;
const STATIC_JOB_LABEL = "Static checks (Linux)";
const WINDOWS_JOBS = "Windows install & Codex proof / ";
const SWIFT_JOB_LABEL = "iOS & macOS Swift checks (macOS)";
const MAC_PACKAGED_LABEL = "Mac packaged onboarding & Codex proof";
const CANCEL_TIMEOUT_MS = 10_000;
const WORKFLOW = ".github/workflows/portable.yml";
const RUNS_PAGE = 5;
const JOBS_PAGE = 50;
const DISPLAY_TITLE = "display_title";
const FULL_NAME = "full_name";
const HEAD_BRANCH = "head_branch";
const HEAD_SHA = "head_sha";
const WORKFLOW_RUNS = "workflow_runs";
const COMPLETED_AT = "completed_at";
const CREATED_AT = "created_at";
/** A run created this long before the recorded dispatch is an earlier dispatch's (clock skew allowance). */
const DISPATCH_SKEW_MS = 60_000;
const RUNNER_NAME = "runner_name";
const RUN_ATTEMPT = "run_attempt";
const RUNNER_FAULTS = ["cancelled", "timed_out", "startup_failure"];
const PASSED = ["success", "skipped"];

const runSchema = z.object({
  conclusion: z.string().nullish(),
  [DISPLAY_TITLE]: z.string(),
  event: z.string(),
  [HEAD_BRANCH]: z.string(),
  [HEAD_SHA]: z.string(),
  id: z.number(),
  path: z.string(),
  repository: z.object({ [FULL_NAME]: z.string() }),
  [RUN_ATTEMPT]: z.number().int().positive(),
  status: z.string(),
});
/** GitHub's jobs as the hosted proof reads them, with each job's id: an early repair reads a failed job's own log. */
const promotionJobsSchema = z.object({
  jobs: z.array(
    jobsResponseSchema.shape.jobs.element.extend({
      [COMPLETED_AT]: z.string().nullish(),
      id: z.number(),
      [RUNNER_NAME]: z.string().nullish(),
      steps: z.array(z.unknown()).nullish(),
    })
  ),
});
type JobRecord = z.infer<typeof promotionJobsSchema>["jobs"][number];
const runsSchema = z.object({
  [WORKFLOW_RUNS]: z
    .array(
      z.object({
        [CREATED_AT]: z.string(),
        [DISPLAY_TITLE]: z.string().default(""),
        id: z.number(),
      })
    )
    .optional(),
});
/** A baseline needs the list itself: a response without it is unreadable, never "no runs". */
const listedRunsSchema = z.object({
  [WORKFLOW_RUNS]: z.array(z.object({ id: z.number() })),
});

type RunRecord = z.infer<typeof runSchema>;

/** What reading a run needs: `gh` and the repository it runs in. */
interface GhReader {
  gh: (
    args: string[],
    timeoutMs?: number
  ) => { code: number; stdout: string; stderr: string };
  repository: string;
}

/** One GitHub call at most: a stalled one is unreadable, and never holds the promoter. */
const GH_TIMEOUT_MS = 60_000;

const ghParsed = <S extends z.ZodType>(
  io: GhReader,
  args: string[],
  schema: S
): z.infer<S> | undefined => {
  const res = io.gh(args, GH_TIMEOUT_MS);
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

/** Finds this dispatch's run of portable.yml: the candidate's branch and commit, created at or after the dispatch and newer than any run seen before it. */
const findRun = (
  io: GhReader,
  state: {
    branch?: string;
    candidate?: string;
    lastStart?: number;
    priorRun?: number;
  }
): number | undefined => {
  const runs =
    ghParsed(
      io,
      [
        "api",
        `repos/${io.repository}/actions/workflows/portable.yml/runs?event=workflow_dispatch&branch=${state.branch}&head_sha=${state.candidate}&per_page=${RUNS_PAGE}`,
      ],
      runsSchema
    )?.[WORKFLOW_RUNS] ?? [];
  const since = (state.lastStart ?? 0) - DISPATCH_SKEW_MS;
  const ids = runs
    .filter(
      (r: { [CREATED_AT]: string; [DISPLAY_TITLE]: string }): boolean =>
        Date.parse(r[CREATED_AT]) >= since && !isSpareTitle(r[DISPLAY_TITLE])
    )
    .map((r: { id: number }): number => r.id)
    .filter((id: number): boolean => id > (state.priorRun ?? 0));
  return ids.length === 0 ? undefined : Math.max(...ids);
};

/** The newest run already on the candidate's branch before a dispatch: 0 for none, undefined when unreadable. */
const latestRunOf = (
  io: GhReader,
  state: { branch?: string; candidate?: string }
): number | undefined => {
  const listed = ghParsed(
    io,
    [
      "api",
      `repos/${io.repository}/actions/workflows/portable.yml/runs?event=workflow_dispatch&branch=${state.branch}&head_sha=${state.candidate}&per_page=${RUNS_PAGE}`,
    ],
    listedRunsSchema
  );
  return listed === undefined
    ? undefined
    : Math.max(
        0,
        ...listed[WORKFLOW_RUNS].map((r: { id: number }): number => r.id)
      );
};

const readRun = (io: GhReader, run: number): RunRecord | undefined =>
  ghParsed(
    io,
    ["api", `repos/${io.repository}/actions/runs/${run}`],
    runSchema
  );

/** The run's jobs, or undefined when GitHub could not be read (infrastructure, never a passing or failing run). */
const readJobs = (
  io: GhReader,
  run: number,
  attempt?: number
): JobRecord[] | undefined =>
  ghParsed(
    io,
    [
      "api",
      `repos/${io.repository}/actions/runs/${run}${attempt === undefined ? "" : `/attempts/${attempt}`}/jobs?per_page=${JOBS_PAGE}`,
    ],
    promotionJobsSchema
  )?.jobs;

const JSON_INDENT = 2;

/** Keeps the run and its jobs as read, beside the promoter's state: what a verdict or an early repair rested on. */
const writeRunEvidence = async (
  common: string,
  state: { candidate?: string; run?: number },
  evidence: {
    jobs: JobRecord[];
    run: RunRecord;
    /** The own Mac's answer for the Swift checks, when it gave one. */
    swift?: unknown;
    verdict: unknown;
  }
): Promise<void> => {
  const dir = evidenceDirOf(common);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, `${state.candidate}-run-${state.run}.json`),
    JSON.stringify(evidence, undefined, JSON_INDENT)
  );
};

/** Creates a branch at a commit GitHub already has: "" when created, else why not. */
const createBranchAt = (io: GhReader, branch: string, sha: string): string => {
  const made = io.gh([
    "api",
    "-X",
    "POST",
    `repos/${io.repository}/git/refs`,
    "-f",
    `ref=refs/heads/${branch}`,
    "-f",
    `sha=${sha}`,
  ]);
  return made.code === 0
    ? ""
    : made.stderr.trim() || "could not create the branch";
};

/** Best-effort cancellation of a still-running doomed run so it stops burning runners. */
const cancelRun = (io: GhReader, run?: number): void => {
  if (run !== undefined && run > 0) {
    io.gh(
      [
        "api",
        "-X",
        "POST",
        `repos/${io.repository}/actions/runs/${run}/cancel`,
      ],
      CANCEL_TIMEOUT_MS
    );
  }
};

/**
 * Creates the promotion branch at the candidate and dispatches every group on it, titled for its version. Returns ""
 * when started, else why not. A version's branch can outlive a failed attempt, so it is cleared first.
 */
const startRunOn = (
  io: GhReader,
  run: {
    branch: string;
    candidate: string;
    group?: "all" | "all-without-apple";
    /** Pushes a candidate GitHub does not have yet (a picked one) instead of creating the branch at it. */
    push?: () => string;
    title?: string;
  }
): string => {
  io.gh([
    "api",
    "-X",
    "DELETE",
    `repos/${io.repository}/git/refs/heads/${run.branch}`,
  ]);
  const made = run.push?.() ?? createBranchAt(io, run.branch, run.candidate);
  if (made !== "") {
    return made;
  }
  const dispatched = io.gh([
    "workflow",
    "run",
    "portable.yml",
    "--ref",
    run.branch,
    "-f",
    `group=${run.group ?? "all"}`,
    ...(run.title === undefined ? [] : ["-f", `title=${run.title}`]),
  ]);
  return dispatched.code === 0
    ? ""
    : dispatched.stderr.trim() || "could not dispatch";
};

/** No runner took it and no step ran, whatever GitHub concluded: a missing runner, never the code or a hang. */
const isNeverStarted = (j: JobRecord): boolean =>
  j.status === "completed" &&
  !PASSED.includes(j.conclusion ?? "") &&
  (j[RUNNER_NAME] ?? "") === "" &&
  j.steps?.length === 0;

const isUnpassed = (j: JobRecord): boolean =>
  j.status !== "completed" || !PASSED.includes(j.conclusion ?? "");

const hasSwiftJob = (jobs: JobRecord[]): boolean =>
  jobs.some((j: JobRecord): boolean => j.name === SWIFT_JOB_LABEL);

/** Own-Mac primary run (`all-without-apple`): Static passed and GitHub has no Swift job. */
const isSwiftPrimaryPending = (jobs: JobRecord[]): boolean =>
  !hasSwiftJob(jobs) &&
  jobs.some(
    (j: JobRecord): boolean =>
      j.name === STATIC_JOB_LABEL &&
      j.status === "completed" &&
      j.conclusion === "success"
  );

const isSwiftStarved = (jobs: JobRecord[]): boolean =>
  jobs.some(
    (j: JobRecord): boolean => j.name === SWIFT_JOB_LABEL && isNeverStarted(j)
  );

/** Swift is still queued without a runner once Static has passed by at least `graceMs`. */
const isSwiftQueuedFor = (
  jobs: JobRecord[],
  now: number,
  graceMs: number
): boolean => {
  const staticJob = jobs.find(
    (j: JobRecord): boolean =>
      j.name === STATIC_JOB_LABEL &&
      j.status === "completed" &&
      j.conclusion === "success"
  );
  const completedAt = Date.parse(staticJob?.[COMPLETED_AT] ?? "");
  if (!Number.isFinite(completedAt) || now - completedAt < graceMs) {
    return false;
  }
  return jobs.some(
    (j: JobRecord): boolean =>
      j.name === SWIFT_JOB_LABEL &&
      j.status === "queued" &&
      (j[RUNNER_NAME] ?? "") === "" &&
      (j.steps?.length ?? 0) === 0
  );
};

const isPackageStarved = (jobs: JobRecord[]): boolean =>
  jobs.some(
    (j: JobRecord): boolean =>
      j.name === MAC_PACKAGED_LABEL && isNeverStarted(j)
  );

/** The jobs a full run always runs beside the four groups; promotion-swift.test.ts holds them to the workflows. */
const PACKAGED_JOBS: string[] = [
  MAC_PACKAGED_LABEL,
  "Android Kotlin compile (Linux)",
  ...[
    "Ask Life in the installed app on claudeAgent and a loopback model; a send refused",
    "Ask Life in the installed app on codex and a loopback model; a send refused",
    "Build the Windows installer on Windows",
    "Install as the pilot did and drive setup in Chromium",
    "Pair a loopback phone with life.exe offline",
    "Run the messaging server and bridges in the installed app",
    "Synapse's own file-path tests on the source Life patches",
    "Update installed Windows Life from N to N+1 (desktop)",
    "Update installed Windows Life from N to N+1 (recovery-repair)",
    "Update installed Windows Life from N to N+1 (recovery-rollback)",
    "Verify Windows Codex signature & loopback",
    "Windows T3 / Look up the staged Windows T3",
    "Windows tray desktop probe",
  ].map((name) => `${WINDOWS_JOBS}${name}`),
];
/** The jobs a healthy full run skips (portable.yml, windows-codex.yml). A run cancelled early skips others too. */
const SKIPPED_BY_DESIGN = new Set([
  // GitHub leaves a skipped matrix job its template for a name.
  ["Base / $", "{{ matrix.label }}"].join(""),
  "Compare failed checks",
  "Prune Mac app build caches",
  "Prune Swift build caches",
  `${WINDOWS_JOBS}Download the public Windows installer`,
  `${WINDOWS_JOBS}Windows T3 / Prepare Windows x64 runtime on macOS`,
  "failed",
]);

/** Every job of a full run but the `settled` ones really ran and passed: the run's own conclusion no longer says so. */
const isRestProven = (rest: JobRecord[], settled: string[]): boolean =>
  rest.every(
    ({ conclusion, name }: JobRecord): boolean =>
      conclusion === "success" || SKIPPED_BY_DESIGN.has(name)
  ) &&
  PACKAGED_JOBS.every(
    (name) =>
      settled.includes(name) ||
      rest.some((j) => j.name === name && j.conclusion === "success")
  );

/**
 * The run as it counts once each Mac job GitHub never started was proven elsewhere (`proven`, by name: Swift by the own
 * Mac, the packaged check by its accepted spare). Those jobs and the run's own conclusion, cancelled or failed for them
 * alone, succeed. Anything else unpassed or skipped in a full run, or a proven job that ever had a runner or a step,
 * changes nothing. Pure.
 */
const settleStarved = (
  run: RunRecord,
  jobs: JobRecord[],
  own: {
    /** False for a scoped recheck, which skips every other group and never proves a promotion. */
    isFullRun: boolean;
    /** The jobs of the run's earlier attempts: a rerun hides a job that did run. */
    past: JobRecord[];
    proven: string[];
  }
): { jobs: JobRecord[]; run: RunRecord } => {
  const names = own.proven.filter((name) =>
    jobs.some((j) => j.name === name && isNeverStarted(j))
  );
  const isSwiftOmitted =
    own.isFullRun && own.proven.includes(SWIFT_JOB_LABEL) && !hasSwiftJob(jobs);
  const settled = isSwiftOmitted ? [...names, SWIFT_JOB_LABEL] : names;
  const isSettled = (j: JobRecord): boolean => names.includes(j.name);
  const rest = jobs.filter((j) => !isSettled(j));
  const isConclusionOk =
    names.length > 0
      ? ["cancelled", "failure"].includes(run.conclusion ?? "")
      : run.conclusion === "success";
  if (
    settled.length > 0 &&
    run.status === "completed" &&
    isConclusionOk &&
    jobs.length - rest.length === names.length &&
    [...jobs, ...own.past]
      .filter((j: JobRecord): boolean => settled.includes(j.name))
      .every(isNeverStarted) &&
    !rest.some(isUnpassed) &&
    (!own.isFullRun || isRestProven(rest, names))
  ) {
    const updated = jobs.map((j: JobRecord) =>
      isSettled(j) ? { ...j, conclusion: "success" } : j
    );
    if (isSwiftOmitted) {
      updated.push({
        [COMPLETED_AT]: null,
        conclusion: "success",
        id: 0,
        name: SWIFT_JOB_LABEL,
        [RUNNER_NAME]: "own-mac",
        status: "completed",
        steps: [{ name: "Run" }],
      });
    }
    return { jobs: updated, run: { ...run, conclusion: "success" } };
  }
  return { jobs, run };
};

/**
 * Whether the packaged Mac check passed by `deadline` (epoch ms) in `spare`, if it is the very run asked for `primary`:
 * same repository, branch and commit, dispatched, titled for it, never rerun. Pure.
 */
const isPackagedPass = (
  primary: RunRecord,
  spare: RunRecord,
  jobs: JobRecord[],
  deadline: number
): boolean => {
  const [job, ...others] = jobs.filter((j) => j.name === MAC_PACKAGED_LABEL);
  const passedAt = Date.parse(job?.[COMPLETED_AT] ?? "");
  return (
    spare.path.split("@")[0] === WORKFLOW &&
    spare.event === "workflow_dispatch" &&
    spare.repository.full_name === primary.repository.full_name &&
    spare.head_branch === primary.head_branch &&
    spare.head_sha === primary.head_sha &&
    spare.display_title === spareTitleOf(primary.id) &&
    spare[RUN_ATTEMPT] === 1 &&
    spare.status === "completed" &&
    spare.conclusion === "success" &&
    job?.conclusion === "success" &&
    others.length === 0 &&
    passedAt <= deadline
  );
};

/**
 * Whether the promoter accepted a spare for this run and GitHub still says it passed in time; undefined when GitHub can't be
 * read. The record is read again last: one withdrawn meanwhile proves nothing.
 */
const isSpareProven = async (
  io: GhReader,
  common: string,
  run: RunRecord
): Promise<boolean | undefined> => {
  const record = await readPackageRecord(common, run[HEAD_SHA], run.id);
  if (record?.isAccepted !== true || record.spare === undefined) {
    return false;
  }
  const spare = readRun(io, record.spare);
  const jobs = spare && readJobs(io, record.spare);
  if (spare === undefined || jobs === undefined) {
    return undefined;
  }
  return (
    isPackagedPass(run, spare, jobs, spareDeadlineOf(record)) &&
    Bun.deepEquals(
      record,
      await readPackageRecord(common, run[HEAD_SHA], run.id)
    )
  );
};

/** `settleStarved` with the own Mac's receipt, the accepted spare and GitHub's earlier attempts; undefined when GitHub can't be read. */
const settledByOutsideProof = async (
  io: GhReader,
  common: string,
  hosted: { isFullRun: boolean; jobs: JobRecord[]; run: RunRecord }
): Promise<
  { jobs: JobRecord[]; receipt?: SwiftReceipt; run: RunRecord } | undefined
> => {
  const { isFullRun, jobs, run } = hosted;
  const receipt = await readSwiftReceipt(common, run[HEAD_SHA]);
  const isSwiftOmitted = isFullRun && !hasSwiftJob(jobs);
  const isSwiftProven =
    receipt?.outcome === "passed" && (isSwiftStarved(jobs) || isSwiftOmitted);
  const isPackaged = isPackageStarved(jobs);
  if (!isSwiftProven && !isPackaged) {
    return { jobs, receipt, run };
  }
  const past: JobRecord[] = [];
  for (let attempt = 1; attempt < run[RUN_ATTEMPT]; attempt += 1) {
    const earlier = readJobs(io, run.id, attempt);
    if (earlier === undefined) {
      return undefined;
    }
    past.push(...earlier);
  }
  const isPackageProven = isPackaged && (await isSpareProven(io, common, run));
  if (isPackageProven === undefined) {
    return undefined;
  }
  const proven = [
    ...(isSwiftProven ? [SWIFT_JOB_LABEL] : []),
    ...(isPackageProven ? [MAC_PACKAGED_LABEL] : []),
  ];
  return { ...settleStarved(run, jobs, { isFullRun, past, proven }), receipt };
};

const isRunnerEnded = (j: JobRecord): boolean =>
  RUNNER_FAULTS.includes(j.conclusion ?? "") || isNeverStarted(j);

/** Jobs already failed for the code (not the runner): repair starts on the first, without waiting for the whole run. */
const failedJobsOf = (jobs: JobRecord[]): JobRecord[] =>
  jobs.filter(
    (j: JobRecord): boolean =>
      j.status === "completed" &&
      !PASSED.includes(j.conclusion ?? "") &&
      !isRunnerEnded(j)
  );

const identityProblemsOf = (
  run: RunRecord,
  expected: { branch: string; candidate: string; repository: string }
): string[] =>
  [
    run.path.split("@")[0] === WORKFLOW || `workflow ${run.path}`,
    run.event === "workflow_dispatch" || `event ${run.event}`,
    run.head_branch === expected.branch || `branch ${run.head_branch}`,
    run.head_sha === expected.candidate || `commit ${run.head_sha}`,
    run.repository.full_name === expected.repository ||
      `repository ${run.repository.full_name}`,
    run.display_title === "Life CI" ||
      PROMOTION_TITLE.test(run.display_title) ||
      `title "${run.display_title}" (filtered or scoped)`,
  ].filter((v: string | boolean): v is string => typeof v === "string");

const provenGroupsOf = (run: RunRecord, jobs: JobRecord[]): string[] => {
  const proof = hostedProofFromJobs(
    {
      [DISPLAY_TITLE]: run.display_title,
      event: run.event,
      [HEAD_SHA]: run.head_sha,
      id: run.id,
      path: WORKFLOW,
      status: run.status,
    },
    jobs,
    // A dispatch is no pull request: its changed files never select extra steps.
    []
  );
  return PROMOTION_GROUPS.filter(
    (g: string): boolean => proof?.groups.includes(g) === true
  );
};

/**
 * Verifies the run is exactly this candidate's unfiltered dispatch and every group passed. Pure. Returns the problems,
 * the proven groups, whether the failure looks like a runner fault (cancelled or never started, nothing failed) and
 * whether every unpassed job never started, so rerunning just those on the same run can still prove the candidate.
 */
const verifyRunOf = (
  run: RunRecord,
  jobs: JobRecord[],
  expected: { branch: string; candidate: string; repository: string }
): {
  groups: string[];
  isRunnerFault: boolean;
  isUnstarted: boolean;
  problems: string[];
} => {
  const identity = identityProblemsOf(run, expected);
  const groups = provenGroupsOf(run, jobs);
  const unfinished = jobs.filter(isUnpassed);
  const problems = [
    ...identity.map((v: string): string => `run identity mismatch: ${v}`),
    ...(run.status === "completed" && run.conclusion === "success"
      ? []
      : [`run ${run.status}/${run.conclusion}`]),
    ...PROMOTION_GROUPS.filter((g: string): boolean => !groups.includes(g)).map(
      (g: string): string => `group ${g} has no passing job`
    ),
    ...unfinished.map(
      (j: JobRecord): string => `job "${j.name}" ${j.status}/${j.conclusion}`
    ),
  ];
  const isOurs = identity.length === 0 && unfinished.length > 0;
  const isRunnerFault = isOurs && unfinished.every(isRunnerEnded);
  const isUnstarted = isOurs && unfinished.every(isNeverStarted);
  return { groups, isRunnerFault, isUnstarted, problems };
};

/**
 * Re-reads a run from GitHub and verifies it for the candidate: the publisher and the pre-push hook call this, so a
 * production write never rests on evidence its caller wrote. The own Mac's answer for the Swift checks and the promoter's
 * accepted spare are read from the promoter's directory in the caller's Git common directory. Exit 0 only for a verified run.
 */
const verifyFromGitHub = async (args: string[]): Promise<0 | 1> => {
  const [runArg = "", candidate = "", branch = "", common = ""] = args;
  const repository =
    Bun.env.LIFE_PROMOTION_REPOSITORY ??
    commandOf([
      "gh",
      "repo",
      "view",
      "--json",
      "nameWithOwner",
      "-q",
      ".nameWithOwner",
    ]).stdout.trim();
  const io: GhReader = {
    gh: (ghArgs, timeoutMs) =>
      commandOf(["gh", ...ghArgs], undefined, undefined, timeoutMs),
    repository,
  };
  const run = Number(runArg);
  const record =
    Number.isInteger(run) && run > 0 ? readRun(io, run) : undefined;
  const jobs = record === undefined ? undefined : readJobs(io, run);
  if (record === undefined || jobs === undefined) {
    process.stderr.write(`run ${runArg} could not be read from GitHub\n`);
    return 1;
  }
  const settled = await settledByOutsideProof(io, common, {
    isFullRun: true,
    jobs,
    run: record,
  });
  if (settled === undefined) {
    process.stderr.write(`run ${runArg}'s attempts could not be read\n`);
    return 1;
  }
  const { problems } = verifyRunOf(settled.run, settled.jobs, {
    branch,
    candidate,
    repository,
  });
  if (problems.length > 0) {
    process.stderr.write(
      `run ${run} does not verify ${candidate}: ${problems.join("; ")}\n`
    );
    return 1;
  }
  return 0;
};

if (import.meta.main) {
  const { positionals } = parseScriptArgs({
    allowPositionals: true,
    usage:
      "Usage: bun scripts/doors/promotion-run.ts verify <run> <candidate> <branch> <git common dir>",
  });
  const [command, ...rest] = positionals;
  process.exitCode = command === "verify" ? await verifyFromGitHub(rest) : 2;
}

/**
 * Whether a completed `all-without-apple` run proved every non-Swift group and packaged job (allowing a starved Mac
 * packaged check that already has a spare). Broken or cancelled runs return false. Pure.
 */
const isNonSwiftProvenFor = (
  run: RunRecord,
  jobs: JobRecord[],
  spare: "accepted" | "none" | "waiting"
): boolean => {
  if (hasSwiftJob(jobs) || run.status !== "completed") {
    return false;
  }
  const groups = provenGroupsOf(run, jobs);
  if (!["static", "voice", "application"].every((g) => groups.includes(g))) {
    return false;
  }
  const answeredStarved =
    spare !== "none" && isPackageStarved(jobs) ? [MAC_PACKAGED_LABEL] : [];
  const rest = jobs.filter((j) => !answeredStarved.includes(j.name));
  const isConclusionOk =
    answeredStarved.length > 0
      ? ["cancelled", "failure"].includes(run.conclusion ?? "")
      : run.conclusion === "success";
  return (
    isConclusionOk &&
    !rest.some(isUnpassed) &&
    isRestProven(rest, answeredStarved)
  );
};

export type { GhReader, JobRecord, RunRecord };
export {
  cancelRun,
  failedJobsOf,
  findRun,
  GH_TIMEOUT_MS,
  hasSwiftJob,
  isNonSwiftProvenFor,
  isPackagedPass,
  isPackageStarved,
  isSwiftPrimaryPending,
  isSwiftQueuedFor,
  isSwiftStarved,
  isUnpassed,
  latestRunOf,
  MAC_PACKAGED_LABEL,
  PACKAGED_JOBS,
  PROMOTION_GROUPS,
  readJobs,
  readRun,
  settledByOutsideProof,
  settleStarved,
  SKIPPED_BY_DESIGN,
  STATIC_JOB_LABEL,
  startRunOn,
  SWIFT_JOB_LABEL,
  verifyRunOf,
  writeRunEvidence,
};
