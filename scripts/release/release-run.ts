// A public release tag's one `release.yml` run, read and acted on from the Mac:
//   bun scripts/release/release-run.ts approve vX.Y.0
// `approve` is the owner's word "release" (his ruling, 21 Dec 2026): run only by the agent he said it to, through
// `tools/promote.sh release`. It waits for the tag, checks its safe audit, finds the tag's own push run and approves
// every pending `release-tags` deployment of that run as each job reaches it. Any other environment, run or ref is
// refused, and every wait is bounded: a refusal or timeout leaves the run pending for approval on GitHub.
// `isPrepareSucceeded` is the signing Mac's trigger for internal Pilots delivery at the approved tag (`release-cut.ts`).
import { clock, HOUR, MIN } from "@life/server/src/core/clock";
import { gitOut } from "@life/server/src/core/git";
import { sha256Hex } from "@life/server/src/core/hash";
import { z } from "zod";

import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
import type { SpeculativeRelease } from "./release-cut-state";
import { readSpeculative, writeSpeculative } from "./release-cut-state";
import type { RemoteTagDetails } from "./release-notes";
import { readRemoteTagDetailsIn, speculativeTagParts } from "./release-notes";

const RELEASE_WORKFLOW_PATH = ".github/workflows/release.yml";
const PREPARE_JOB_NAME = "Verify the release and select changed platforms";
const RELEASE_ENVIRONMENT = "release-tags";
const AUDIT_LINE = "Independent privacy audit: safe";
const MINOR_TAG_RE = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.0$/u;
const COMMIT_RE = /^[0-9a-f]{40}$/u;
const GH_TIMEOUT_MS = 60_000;
const TAG_WAIT_MS = 45 * MIN;
const RUN_WAIT_MS = 3 * HOUR;
const POLL_MS = 15_000;

const TagRunSchema = z.object({
  attempt: z.number().int().positive(),
  conclusion: z.string().nullish(),
  event: z.string(),
  headBranch: z.string().nullish(),
  headSha: z.string(),
  id: z.number().int().positive(),
  path: z.string(),
  status: z.string(),
  url: z.string().nullish(),
});
const RunJobSchema = z.object({
  attempt: z.number().int().positive(),
  conclusion: z.string().nullish(),
  name: z.string(),
});
const PendingDeploymentSchema = z.object({
  canApprove: z.boolean(),
  environmentId: z.number().int().positive(),
  environmentName: z.string(),
});

type TagRun = z.infer<typeof TagRunSchema>;
type RunJob = z.infer<typeof RunJobSchema>;
type PendingDeployment = z.infer<typeof PendingDeploymentSchema>;
/** A refusal ends the wait: the run stays pending for approval on GitHub. */
class ApprovalRefused extends Error {}

type TagRunLookup =
  | { reason: string; status: "refused" }
  | { run: TagRun; status: "found" }
  | { status: "none" };

/** The tag's own push run of release.yml: one run, built from the tag's commit. Never a rehearsal or a branch run. */
const tagRunOf = (
  runs: TagRun[],
  tag: { commit: string; version: string }
): TagRunLookup => {
  const ofTag = runs.filter(
    (run) =>
      run.event === "push" &&
      run.headBranch === tag.version &&
      run.path === RELEASE_WORKFLOW_PATH
  );
  if (ofTag.length === 0) {
    return { status: "none" };
  }
  const foreign = ofTag.find((run) => run.headSha !== tag.commit);
  if (foreign !== undefined) {
    return {
      reason: `Run ${foreign.id} for ${tag.version} built ${foreign.headSha}, not the tag's commit ${tag.commit}`,
      status: "refused",
    };
  }
  const [run, second] = ofTag;
  if (run === undefined || second !== undefined) {
    return {
      reason: `${tag.version} has ${ofTag.length} release runs; approve the right one on GitHub`,
      status: "refused",
    };
  }
  return { run, status: "found" };
};

/** The run's latest attempt verified the approved tag: its prepare job concluded success. */
const isPrepareSucceeded = (lookup: TagRunLookup, jobs: RunJob[]): boolean =>
  lookup.status === "found" &&
  jobs.some(
    (job) =>
      job.name === PREPARE_JOB_NAME &&
      job.attempt === lookup.run.attempt &&
      job.conclusion === "success"
  );

/** Throws unless origin's tag is the annotated release tag of `version` with the safe audit; returns its commit. */
const auditedTagCommitOf = (
  version: string,
  details: RemoteTagDetails
): string => {
  const lines = details.message.split("\n");
  if (
    !details.isAnnotated ||
    !COMMIT_RE.test(details.peeledCommit) ||
    lines[0] !== `Life ${version}` ||
    lines[1] !== `Commit: ${details.peeledCommit}` ||
    lines[4] !== AUDIT_LINE
  ) {
    throw new ApprovalRefused(
      `Tag ${version} is not an annotated release tag with "${AUDIT_LINE}"; nothing approved`
    );
  }
  return details.peeledCommit;
};

/** Throws unless origin's tag is the annotated speculative RC tag for `version` on `candidate` with safe audit. */
const auditedSpeculativeTagOf = (
  args: { candidate: string; rcTag: string; version: string },
  details: RemoteTagDetails
): string => {
  const lines = details.message.split("\n");
  if (
    !details.isAnnotated ||
    details.peeledCommit !== args.candidate ||
    lines[0] !== `Speculative release candidate for ${args.version}` ||
    lines[1] !== `Commit: ${args.candidate}` ||
    lines[2] !== `Intended-Version: ${args.version}` ||
    lines[5] !== AUDIT_LINE
  ) {
    throw new ApprovalRefused(
      `Tag ${args.rcTag} is not an annotated speculative tag for ${args.version} on ${args.candidate} with "${AUDIT_LINE}"; nothing approved`
    );
  }
  return details.peeledCommit;
};

type Env = Record<string, string | undefined>;

const ghJson = (
  cwd: string,
  args: string[],
  what: string,
  env?: Env
): unknown => {
  const res = execSyncResult(["gh", "api", ...args], {
    cwd,
    env,
    timeout: GH_TIMEOUT_MS,
  });
  if (res.code !== 0) {
    throw new Error(`Cannot read ${what} from GitHub`);
  }
  return JSON.parse(res.stdout);
};

const readTagRunsIn = (cwd: string, version: string, env?: Env): TagRun[] =>
  z
    .array(TagRunSchema)
    .parse(
      ghJson(
        cwd,
        [
          `repos/{owner}/{repo}/actions/workflows/release.yml/runs?event=push&branch=${version}&per_page=20`,
          "--jq",
          "[.workflow_runs[] | {attempt: .run_attempt, conclusion, event, headBranch: .head_branch, headSha: .head_sha, id, path, status, url: .html_url}]",
        ],
        "release runs",
        env
      )
    );

const readRunJobsIn = (cwd: string, runId: number, env?: Env): RunJob[] =>
  z
    .array(RunJobSchema)
    .parse(
      ghJson(
        cwd,
        [
          `repos/{owner}/{repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100`,
          "--jq",
          "[.jobs[] | {attempt: .run_attempt, conclusion, name}]",
        ],
        "release run jobs",
        env
      )
    );

/** Pilots may start: the tag's one run has a successful prepare. Throws when GitHub is unreadable (retry later). */
const readIsPrepareSucceeded = (
  cwd: string,
  tag: { commit: string; version: string },
  env?: Env
): boolean => {
  const lookup = tagRunOf(readTagRunsIn(cwd, tag.version, env), tag);
  return (
    lookup.status === "found" &&
    isPrepareSucceeded(lookup, readRunJobsIn(cwd, lookup.run.id, env))
  );
};

interface ApprovalIo {
  approve: (runId: number, environmentIds: number[]) => void;
  log: (line: string) => void;
  now: () => number;
  onReady?: (reason: "completed" | "prepare") => void;
  readPendingDeployments: (runId: number) => PendingDeployment[];
  readRemoteTagDetails: (version: string) => RemoteTagDetails | undefined;
  readRunJobs?: (runId: number) => RunJob[];
  readSpeculative?: () => Promise<SpeculativeRelease | undefined>;
  readTagRuns: (version: string) => TagRun[];
  recordSpeculativeRunId?: (
    runId: number,
    expected: { candidate: string; rcTag: string; version: string }
  ) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
}

interface ApprovalLimits {
  pollMs: number;
  runWaitMs: number;
  tagWaitMs: number;
}

const waitForTag = async (
  io: ApprovalIo,
  version: string,
  limits: ApprovalLimits
): Promise<string> => {
  const deadline = io.now() + limits.tagWaitMs;
  for (;;) {
    const details = io.readRemoteTagDetails(version);
    if (details !== undefined) {
      return auditedTagCommitOf(version, details);
    }
    if (io.now() >= deadline) {
      throw new Error(`Tag ${version} did not reach origin in time`);
    }
    await io.sleep(limits.pollMs);
  }
};

/** Approves this release's pending release-tags deployments; refuses any other environment. */
const approvePending = (io: ApprovalIo, run: TagRun): number => {
  const pending = io.readPendingDeployments(run.id);
  const other = pending.find((d) => d.environmentName !== RELEASE_ENVIRONMENT);
  if (other !== undefined) {
    throw new ApprovalRefused(
      `Run ${run.id} waits on environment ${other.environmentName}, not ${RELEASE_ENVIRONMENT}; nothing approved`
    );
  }
  if (pending.some((d) => !d.canApprove)) {
    throw new ApprovalRefused(
      `This GitHub account cannot approve run ${run.id}`
    );
  }
  if (pending.length > 0) {
    io.approve(
      run.id,
      pending.map((d) => d.environmentId)
    );
  }
  return pending.length;
};

const notifyReady = (
  io: Pick<ApprovalIo, "log" | "onReady">,
  reason: "completed" | "prepare"
): void => {
  if (io.onReady === undefined) return;
  try {
    io.onReady(reason);
  } catch (error: unknown) {
    io.log(`Could not kick follow-up step (${reason}): ${String(error)}`);
  }
};

/**
 * The owner said "release": approve every release-tags deployment of the tag's own run until the run completes.
 * Throws on a refusal or a timeout; GitHub hiccups are retried until the deadline.
 */
const approveTagRun = async (
  io: ApprovalIo,
  version: string,
  limits: ApprovalLimits = {
    pollMs: POLL_MS,
    runWaitMs: RUN_WAIT_MS,
    tagWaitMs: TAG_WAIT_MS,
  }
): Promise<{ approved: number; conclusion: string; runId: number }> => {
  if (!MINOR_TAG_RE.test(version)) {
    throw new Error(`Expected a public release tag vX.Y.0, got ${version}`);
  }
  const commit = await waitForTag(io, version, limits);
  io.log(`Tag ${version} on ${commit} carries the safe audit.`);
  const deadline = io.now() + limits.runWaitMs;
  let approved = 0;
  let notifiedPrepare = false;
  for (;;) {
    try {
      const lookup = tagRunOf(io.readTagRuns(version), { commit, version });
      if (lookup.status === "refused") {
        throw new ApprovalRefused(`${lookup.reason}; nothing approved`);
      }
      if (lookup.status === "found") {
        const { run } = lookup;
        const count = approvePending(io, run);
        if (count > 0) {
          approved += count;
          io.log(
            `Approved ${count} ${RELEASE_ENVIRONMENT} job(s) of ${run.url ?? run.id}.`
          );
        }
        if (run.status === "completed") {
          notifyReady(io, "completed");
          return {
            approved,
            conclusion: run.conclusion ?? "unknown",
            runId: run.id,
          };
        }
        if (
          !notifiedPrepare &&
          io.onReady !== undefined &&
          io.readRunJobs !== undefined &&
          isPrepareSucceeded(lookup, io.readRunJobs(run.id))
        ) {
          notifiedPrepare = true;
          notifyReady(io, "prepare");
        }
      }
    } catch (error: unknown) {
      if (error instanceof ApprovalRefused) {
        throw error;
      }
      io.log(`GitHub unreadable, retrying: ${String(error)}`);
    }
    if (io.now() >= deadline) {
      throw new Error(
        `Release run for ${version} did not finish in time; ${approved} job(s) approved, the rest wait for approval on GitHub`
      );
    }
    await io.sleep(limits.pollMs);
  }
};

const auditReceiptHashOf = (args: {
  candidate: string;
  intendedVersion: string;
  notesSha256: string;
}): string =>
  sha256Hex(
    `${args.candidate}:${args.intendedVersion}:${args.notesSha256}:safe`
  );

type SpeculativeAuthState =
  | { reason: string; status: "refused" }
  | { spec: SpeculativeRelease; status: "authorized" }
  | { status: "pending" };

const classifySpeculativeRecord = (
  spec: SpeculativeRelease | undefined,
  args: { candidate: string; rcTag: string; version: string }
): SpeculativeAuthState => {
  if (
    spec === undefined ||
    spec.rcTag !== args.rcTag ||
    spec.candidate !== args.candidate ||
    spec.intendedVersion !== args.version
  ) {
    return {
      reason: `speculative.json does not authorize ${args.rcTag} for ${args.version} on ${args.candidate}; nothing approved`,
      status: "refused",
    };
  }
  if (spec.completedAt === undefined || spec.tokenHash !== undefined) {
    return { status: "pending" };
  }
  if (
    spec.notesSha256 === "" ||
    spec.auditReceiptHash !==
      auditReceiptHashOf({
        candidate: spec.candidate,
        intendedVersion: spec.intendedVersion,
        notesSha256: spec.notesSha256,
      })
  ) {
    return {
      reason: `speculative.json lacks valid completed audit evidence for ${args.rcTag}; nothing approved`,
      status: "refused",
    };
  }
  return { spec, status: "authorized" };
};

const assertSpeculativeAuthorized = async (
  io: Pick<ApprovalIo, "readSpeculative">,
  args: { candidate: string; rcTag: string; version: string }
): Promise<SpeculativeRelease> => {
  const state = classifySpeculativeRecord(await io.readSpeculative?.(), args);
  if (state.status !== "authorized") {
    throw new ApprovalRefused(
      state.status === "refused"
        ? state.reason
        : `speculative.json for ${args.rcTag} is not completed; nothing approved`
    );
  }
  return state.spec;
};

const waitForSpeculativeTag = async (
  io: ApprovalIo,
  args: { candidate: string; rcTag: string; version: string },
  limits: ApprovalLimits
): Promise<string> => {
  const deadline = io.now() + limits.tagWaitMs;
  for (;;) {
    const auth = classifySpeculativeRecord(await io.readSpeculative?.(), args);
    if (auth.status === "refused") {
      throw new ApprovalRefused(auth.reason);
    }
    if (auth.status === "authorized") {
      const details = io.readRemoteTagDetails(args.rcTag);
      if (details !== undefined) {
        return auditedSpeculativeTagOf(args, details);
      }
    }
    if (io.now() >= deadline) {
      throw new Error(
        `Speculative tag ${args.rcTag} did not complete audit and reach origin in time`
      );
    }
    await io.sleep(limits.pollMs);
  }
};

/** Revalidates speculative authorization immediately before approving pending release-tags deployments. */
const approveSpeculativePending = async (
  io: ApprovalIo,
  run: TagRun,
  args: { candidate: string; rcTag: string; version: string }
): Promise<number> => {
  const pending = io.readPendingDeployments(run.id);
  const other = pending.find((d) => d.environmentName !== RELEASE_ENVIRONMENT);
  if (other !== undefined) {
    throw new ApprovalRefused(
      `Run ${run.id} waits on environment ${other.environmentName}, not ${RELEASE_ENVIRONMENT}; nothing approved`
    );
  }
  if (pending.some((d) => !d.canApprove)) {
    throw new ApprovalRefused(
      `This GitHub account cannot approve run ${run.id}`
    );
  }
  if (pending.length > 0) {
    await assertSpeculativeAuthorized(io, args);
    io.approve(
      run.id,
      pending.map((d) => d.environmentId)
    );
  }
  return pending.length;
};

/**
 * Explicitly approves a speculative RC tag's `release-tags` jobs after verifying:
 * 1. `speculative.json` matches exact `{ rcTag, candidate, intendedVersion }` with completed audit evidence,
 * 2. Remote annotated `<rcTag>` carries the speculative header, commit, intended version, and safe audit,
 * 3. The single `push` run of `release.yml` for `<rcTag>` has exact `headSha === candidate`,
 * 4. `speculative.json` is revalidated immediately before every deployment approval and state update.
 */
const approveSpeculativeTagRun = async (
  io: ApprovalIo,
  args: { candidate: string; rcTag: string; version: string },
  limits: ApprovalLimits = {
    pollMs: POLL_MS,
    runWaitMs: RUN_WAIT_MS,
    tagWaitMs: TAG_WAIT_MS,
  }
): Promise<{ approved: number; conclusion: string; runId: number }> => {
  const parts = speculativeTagParts(args.rcTag);
  if (
    parts === undefined ||
    !MINOR_TAG_RE.test(args.version) ||
    !COMMIT_RE.test(args.candidate) ||
    parts.intendedVersion !== args.version ||
    parts.shortSha !== args.candidate.slice(0, 8)
  ) {
    throw new ApprovalRefused(
      `Invalid speculative approval arguments (${args.rcTag}, ${args.version}, ${args.candidate}); nothing approved`
    );
  }
  const initial = classifySpeculativeRecord(await io.readSpeculative?.(), args);
  if (initial.status === "refused") {
    throw new ApprovalRefused(initial.reason);
  }
  const commit = await waitForSpeculativeTag(io, args, limits);
  io.log(
    `Speculative tag ${args.rcTag} on ${commit} for ${args.version} carries the safe audit.`
  );
  const deadline = io.now() + limits.runWaitMs;
  let approved = 0;
  let recordedRunId = false;
  for (;;) {
    try {
      await assertSpeculativeAuthorized(io, args);
      const lookup = tagRunOf(io.readTagRuns(args.rcTag), {
        commit,
        version: args.rcTag,
      });
      if (lookup.status === "refused") {
        throw new ApprovalRefused(`${lookup.reason}; nothing approved`);
      }
      if (lookup.status === "found") {
        const { run } = lookup;
        if (!recordedRunId && io.recordSpeculativeRunId !== undefined) {
          await assertSpeculativeAuthorized(io, args);
          await io.recordSpeculativeRunId(run.id, args);
          recordedRunId = true;
        }
        const count = await approveSpeculativePending(io, run, args);
        if (count > 0) {
          approved += count;
          io.log(
            `Approved ${count} speculative ${RELEASE_ENVIRONMENT} job(s) of ${run.url ?? run.id}.`
          );
        }
        if (run.status === "completed") {
          return {
            approved,
            conclusion: run.conclusion ?? "unknown",
            runId: run.id,
          };
        }
      }
    } catch (error: unknown) {
      if (error instanceof ApprovalRefused) {
        throw error;
      }
      io.log(`GitHub unreadable, retrying: ${String(error)}`);
    }
    if (io.now() >= deadline) {
      throw new Error(
        `Speculative release run for ${args.rcTag} did not finish in time; ${approved} job(s) approved`
      );
    }
    await io.sleep(limits.pollMs);
  }
};

const kickStepDetached = (scriptPath: string): void => {
  const child = Bun.spawn(
    ["/bin/zsh", "-c", 'trap "" HUP; exec /bin/zsh "$1" step', "_", scriptPath],
    {
      stderr: "ignore",
      stdin: "ignore",
      stdout: "ignore",
    }
  );
  child.unref();
};

const realApprovalIo = (
  cwd: string,
  onReadyStep?: string,
  common?: string
): ApprovalIo => ({
  approve: (runId: number, environmentIds: number[]): void => {
    const res = execSyncResult(
      [
        "gh",
        "api",
        "--method",
        "POST",
        `repos/{owner}/{repo}/actions/runs/${runId}/pending_deployments`,
        "--input",
        "-",
      ],
      {
        cwd,
        stdin: JSON.stringify({
          comment: 'The owner said "release".',
          environment_ids: environmentIds,
          state: "approved",
        }),
        timeout: GH_TIMEOUT_MS,
      }
    );
    if (res.code !== 0) {
      throw new Error(`Approving run ${runId} failed: ${res.stderr.trim()}`);
    }
  },
  log: (line: string): void => {
    process.stdout.write(`${line}\n`);
  },
  now: (): number => clock().getTime(),
  ...(onReadyStep !== undefined && onReadyStep !== ""
    ? {
        onReady: () => {
          kickStepDetached(onReadyStep);
        },
      }
    : {}),
  readPendingDeployments: (runId: number): PendingDeployment[] =>
    z
      .array(PendingDeploymentSchema)
      .parse(
        ghJson(
          cwd,
          [
            `repos/{owner}/{repo}/actions/runs/${runId}/pending_deployments`,
            "--jq",
            "[.[] | {canApprove: .current_user_can_approve, environmentId: .environment.id, environmentName: .environment.name}]",
          ],
          "pending deployments"
        )
      ),
  readRemoteTagDetails: (version: string): RemoteTagDetails | undefined =>
    readRemoteTagDetailsIn(cwd, version),
  readRunJobs: (runId: number): RunJob[] => readRunJobsIn(cwd, runId),
  ...(common !== undefined
    ? {
        readSpeculative: (): Promise<SpeculativeRelease | undefined> =>
          readSpeculative(common),
        recordSpeculativeRunId: async (
          runId: number,
          expected: { candidate: string; rcTag: string; version: string }
        ): Promise<void> => {
          const current = await readSpeculative(common);
          const state = classifySpeculativeRecord(current, expected);
          if (state.status !== "authorized") {
            throw new ApprovalRefused(
              state.status === "refused"
                ? state.reason
                : `speculative.json for ${expected.rcTag} is not completed; nothing approved`
            );
          }
          if (state.spec.runId !== runId) {
            await writeSpeculative(common, { ...state.spec, runId });
          }
        },
      }
    : {}),
  readTagRuns: (version: string): TagRun[] => readTagRunsIn(cwd, version),
  sleep: (ms: number): Promise<void> => Bun.sleep(ms),
});

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: {
      candidate: { type: "string" },
      "on-ready-step": { type: "string" },
      version: { type: "string" },
    },
    usage:
      "usage: bun scripts/release/release-run.ts approve vX.Y.0 [--on-ready-step <promote.sh>] | approve-speculative <rcTag> --candidate <sha> --version <vX.Y.0>",
  });
  const [action, ref] = positionals;
  if (action === "approve" && ref !== undefined) {
    const result = await approveTagRun(
      realApprovalIo(".", values["on-ready-step"]),
      ref
    );
    process.stdout.write(
      `Release run ${result.runId} for ${ref} ended: ${result.conclusion}; ${result.approved} release-tags job(s) approved.\n`
    );
    if (result.conclusion !== "success") {
      process.exitCode = 1;
    }
  } else if (
    action === "approve-speculative" &&
    ref !== undefined &&
    values.candidate !== undefined &&
    values.version !== undefined
  ) {
    const common = gitOut(".", [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
    const result = await approveSpeculativeTagRun(
      realApprovalIo(".", undefined, common),
      {
        candidate: values.candidate,
        rcTag: ref,
        version: values.version,
      }
    );
    process.stdout.write(
      `Speculative run ${result.runId} for ${ref} ended: ${result.conclusion}; ${result.approved} release-tags job(s) approved.\n`
    );
    if (result.conclusion !== "success") {
      process.exitCode = 1;
    }
  } else {
    throw new Error(
      "usage: bun scripts/release/release-run.ts approve vX.Y.0 [--on-ready-step <promote.sh>] | approve-speculative <rcTag> --candidate <sha> --version <vX.Y.0>"
    );
  }
}

export type { ApprovalIo, PendingDeployment, RunJob, TagRun };
export {
  approveSpeculativeTagRun,
  approveTagRun,
  isPrepareSucceeded,
  PREPARE_JOB_NAME,
  readIsPrepareSucceeded,
  tagRunOf,
};
