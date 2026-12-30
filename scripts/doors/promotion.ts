// The promoter: moves production to an exact, verified main snapshot. Releases ship production. Run only from a clean
// checkout of production (tools/promote.sh keeps one), so verified code judges the candidate. One step advances one
// persisted step; a restart resumes from the record. Never restarts a running batch; later main arrivals wait.
//
// Steps: fold production's own commits (an emergency fix) into main; check that the range P..C holds only traced
// landings; require independent approval of any remaining verifier changes at C; run all four hosted groups
// on a temporary promote/* branch at C; run the remaining private checks locally on C; fast-forward production from P
// to C through scripts/doors/publication.py. After a repair, C is the batch's pinned snapshot plus only its fixes,
// picked from main (promotion-candidate.ts), so main's later work never enters it. A failure leaves production alone;
// promotion-repair.ts repairs the batch.
// A healthy batch makes no model call except a required independent approval.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { parseScriptArgs } from "../shared/script-cli";
import type { ApprovalScope } from "./promotion-approval";
import {
  approvalBriefOf,
  approvalScopeOf,
  approve,
  isApproved,
  tokenHashOf,
} from "./promotion-approval";
import {
  dropPickedRef,
  heldCaseFixesOf,
  pinCandidate,
  promotionRecheckOf,
  pushCandidate,
} from "./promotion-candidate";
import type { Io } from "./promotion-io";
import { commandOf, realIo } from "./promotion-io";
import type { FailureKind } from "./promotion-repair";
import {
  claimRepair,
  deleteBranch,
  escalate,
  failCandidate,
  failPickConflict,
  RUN_STILL_RUNNING,
  reportRepair,
  stepRepair,
} from "./promotion-repair";
import type { JobRecord, RunRecord } from "./promotion-run";
import {
  cancelRun,
  failedJobsOf,
  findRun,
  isNonSwiftProvenFor,
  isSwiftPrimaryPending,
  isSwiftQueuedFor,
  isSwiftStarved,
  isUnpassed,
  latestRunOf,
  PROMOTION_GROUPS,
  readJobs,
  readRun,
  MAC_PACKAGED_LABEL,
  settledByOutsideProof,
  STATIC_JOB_LABEL,
  startRunOn,
  SWIFT_JOB_LABEL,
  verifyRunOf,
  writeRunEvidence,
} from "./promotion-run";
import { followSpare, withdrawSpare } from "./promotion-spare";
import type { PromotionState } from "./promotion-state";
import { evidenceDirOf, readState, save, shortOf } from "./promotion-state";
import { readSwiftReceipt, SWIFT_WAIT_MS } from "./promotion-swift";
import { hasVersionTag, promotionThreadTitleOf } from "./promotion-version";

const MINUTE = 60_000;
const DEFAULT_INTERVAL_MINUTES = 10;
const INTERVAL_MS: number =
  Number(Bun.env.LIFE_PROMOTION_INTERVAL_MIN ?? DEFAULT_INTERVAL_MINUTES) *
  MINUTE;
const RUN_LOOKUP_MINUTES = 10;
const RUN_LOOKUP_MS: number = RUN_LOOKUP_MINUTES * MINUTE;
const UNCERTAIN_WRITE_MINUTES = 30;
const UNCERTAIN_WRITE_MS: number = UNCERTAIN_WRITE_MINUTES * MINUTE;
const MAX_PUBLISH_RETRIES = 2;
const MAX_RERUNS = 6;
const JSON_INDENT = 2;
const AWAITING_APPROVAL = "awaiting approval";
const APPROVAL_WAIT_MINUTES = 10;
const APPROVAL_WAIT_MS: number = APPROVAL_WAIT_MINUTES * MINUTE;
const MAX_APPROVAL_LAUNCHES = 3;
const SWIFT_QUEUE_GRACE_MINUTES = 2;
const SWIFT_QUEUE_GRACE_MS: number = SWIFT_QUEUE_GRACE_MINUTES * MINUTE;

interface Tips {
  main: string;
  production: string;
}

const evidenceDir = (io: Io): string => evidenceDirOf(io.common);
const pausedPath = (common: string): string =>
  join(common, "life-promotion-paused");
const releasePausedPath = (common: string): string =>
  join(common, "life-release", "paused-promotion");

const isPaused = async (
  common: string
): Promise<"manual" | "release" | false> => {
  if (!(await Bun.file(pausedPath(common)).exists())) {
    return false;
  }
  return (await Bun.file(releasePausedPath(common)).exists())
    ? "release"
    : "manual";
};

const fetchBoth = (io: Io): Tips => {
  io.git([
    "fetch",
    "--quiet",
    "origin",
    "+refs/heads/main:refs/remotes/origin/main",
    "+refs/heads/production:refs/remotes/origin/production",
  ]);
  return {
    main: io.git(["rev-parse", "refs/remotes/origin/main"]),
    production: io.git(["rev-parse", "refs/remotes/origin/production"]),
  };
};

const fail = (
  io: Io,
  state: PromotionState,
  why: string,
  detail: string,
  kind: FailureKind = "check",
  heldCaseFixes: string[] = []
): Promise<PromotionState> =>
  failCandidate(io, state, why, detail, kind, heldCaseFixes);

/** Reconciles an interrupted promotion or sync write once against the remote. */
const PUBLICATION_RECORDS: Record<string, string> = {
  main: "life-publication.json",
  production: "life-publication-production.json",
};

/** The blocked write's identity: its branch and its record's attempt id, never the error text, which can vary. */
const writeKeyOf = async (io: Io, target: string): Promise<string> => {
  const file = Bun.file(join(io.common, PUBLICATION_RECORDS[target] ?? ""));
  const record: { attempt?: string; target?: string } = await file
    .json()
    .catch((): object => ({}));
  return `${target} ${record.attempt ?? record.target ?? "unreadable record"}`;
};

const reconcileWrites = async (
  io: Io,
  targets: string[] = ["production", "main"]
): Promise<{ key: string; what: string } | undefined> => {
  const [target, ...rest] = targets;
  if (target === undefined) {
    return undefined;
  }
  const res = await io.publication(["reconcile", target]);
  return res.code === 0
    ? reconcileWrites(io, rest)
    : {
        key: await writeKeyOf(io, target),
        what: `${target}: ${res.out.trim()}`,
      };
};

const finishPromotion = async (
  io: Io,
  state: PromotionState
): Promise<PromotionState> => {
  const base = state.base ?? "";
  const head = state.candidate ?? "";
  await io.log(
    `promoted ${shortOf(base)}..${shortOf(head)} (run ${state.run})`
  );
  await hasVersionTag(io, head, state.version);
  dropPickedRef(io);
  return save(io, {
    lastGreen: head,
    lastPromoted: {
      at: new Date(io.now()).toISOString(),
      base,
      head,
      run: state.run ?? 0,
    },
    lastStart: state.lastStart,
    phase: "idle",
  });
};

/** Pushes production P→C through the publisher with the promoter's evidence; every remote outcome is reconciled. */
const publish = async (
  io: Io,
  state: PromotionState
): Promise<PromotionState> => {
  const candidate = state.candidate ?? "";
  const pushed = await io.publication([
    "promote",
    state.base ?? "",
    candidate,
    state.evidence ?? "",
  ]);
  await io.log(
    `promote ${shortOf(state.base)}..${shortOf(candidate)}: ${pushed.out.trim()}`
  );
  if (pushed.code === 0) {
    return finishPromotion(io, state);
  }
  const tips = fetchBoth(io);
  if (tips.production === state.candidate) {
    // The push landed but its response was lost: the next step reconciles the publisher's record first.
    return state;
  }
  return reconcilePublishing(io, state, tips, pushed.out.trim());
};

/** Rechecks must still contain the repaired snapshot after folding an emergency fix. */
const repinAfterHotfix = async (
  io: Io,
  state: PromotionState,
  production: string
): Promise<PromotionState> => {
  await io.log(
    `production moved to ${shortOf(production)} during ${state.phase}: re-pinning ${shortOf(state.candidate)} after the fold`
  );
  if (state.phase === "hosted") {
    deleteBranch(io, state.branch);
  }
  await withdrawSpare(io, state.candidate);
  const isRecheck =
    state.repair !== undefined || state.autofixedFrom !== undefined;
  return save(io, {
    ...state,
    approval: undefined,
    evidence: undefined,
    lastStart: isRecheck ? state.lastStart : undefined,
    note: "production moved; re-pin after the fold",
    phase: "idle",
    recheck: isRecheck ? state.candidate : undefined,
  });
};

/** Reconcile a lost write, retry an unchanged base, or fold a new production tip. */
const reconcilePublishing = (
  io: Io,
  state: PromotionState,
  tips: Tips,
  why: string
): Promise<PromotionState> => {
  if (tips.production === state.candidate) {
    return finishPromotion(io, state);
  }
  if (tips.production !== state.base) {
    return repinAfterHotfix(io, state, tips.production);
  }
  const retries = (state.publishRetries ?? 0) + 1;
  if (retries > MAX_PUBLISH_RETRIES) {
    return fail(io, state, "the promotion push kept failing", why, "infra");
  }
  return save(io, { ...state, note: why, publishRetries: retries });
};

/** Runs the private checks on the candidate locally, then fast-forwards production through the publisher. */
const runLocal = async (
  io: Io,
  current: PromotionState
): Promise<PromotionState> => {
  const candidate = current.candidate ?? "";
  const local = await io.localCheck(candidate, [...PROMOTION_GROUPS]);
  const logPath = join(evidenceDir(io), `${candidate}-local.log`);
  await mkdir(evidenceDir(io), { recursive: true });
  await writeFile(logPath, local.log);
  if (local.isInterrupted === true) {
    const why = "local private checks interrupted without findings";
    await io.log(`FAILED ${shortOf(candidate)} (infra): ${why}`);
    if (current.localRetried === true) {
      return escalate(io, current, `${why} twice: ${logPath}`);
    }
    return save(io, {
      ...current,
      localRetried: true,
      note: `${why}; retrying once`,
    });
  }
  if (!local.isPassed) {
    return fail(
      io,
      current,
      local.isInfra === true
        ? "could not prepare the candidate checkout"
        : "local private checks failed",
      logPath,
      local.isInfra === true ? "infra" : "check",
      heldCaseFixesOf(local.log)
    );
  }
  const evidencePath = join(evidenceDir(io), `${candidate}.json`);
  await writeFile(
    evidencePath,
    JSON.stringify({
      at: new Date(io.now()).toISOString(),
      base: current.base,
      branch: current.branch,
      candidate,
      local: logPath,
      run: current.run,
      verdict: "green",
    })
  );
  const publishing = await save(io, {
    ...current,
    evidence: evidencePath,
    phase: "publishing",
    publishRetries: 0,
  });
  if ((await isPaused(io.common)) === "release") {
    await io.log(
      `holding production push for ${shortOf(candidate)}: paused by active release`
    );
    return publishing;
  }
  return publish(io, publishing);
};

/** Resumes publishing after a restart or a lost response: the publisher reconciled its own write before this step. */
const resumePublishing = async (
  io: Io,
  state: PromotionState,
  tips: Tips
): Promise<PromotionState> => {
  if (tips.production === state.candidate) {
    return finishPromotion(io, state);
  }
  if (tips.production !== state.base || state.evidence === undefined) {
    return reconcilePublishing(io, state, tips, "resumed");
  }
  if ((await isPaused(io.common)) === "release") {
    await io.log(
      `holding production push for ${shortOf(state.candidate)}: paused by active release`
    );
    return state;
  }
  return publish(io, state);
};

/** Launches one independent approver for C with a fresh one-time token; one relaunch if it never answers. */
const requestApproval = async (
  io: Io,
  state: PromotionState,
  scope: ApprovalScope
): Promise<PromotionState> => {
  const { trust, prior } = scope;
  const base = state.base ?? "";
  const candidate = state.candidate ?? "";
  const current =
    state.approval?.candidate === candidate && state.approval.prior === prior
      ? state.approval
      : undefined;
  // A launch that failed outright (no thread) retries on the next step; a live approver gets its wait.
  if (
    current !== undefined &&
    current.thread?.startsWith("failed") !== true &&
    io.now() - current.launchedAt < APPROVAL_WAIT_MS
  ) {
    return state;
  }
  const launches = (current?.launches ?? 0) + 1;
  if (launches > MAX_APPROVAL_LAUNCHES) {
    return escalate(
      io,
      state,
      `no independent approval of ${trust.length} verifier files for ${shortOf(candidate)}`
    );
  }
  const token = crypto.randomUUID();
  const pending = await save(io, {
    ...state,
    approval: {
      prior,
      candidate,
      launchedAt: io.now(),
      launches,
      tokenHash: tokenHashOf(tokenHashOf(token)),
    },
    note: AWAITING_APPROVAL,
  });
  const thread = await io
    .agent(
      approvalBriefOf(io, { base, candidate, token, ...scope }),
      promotionThreadTitleOf(pending, "approve test changes"),
      "approve"
    )
    .catch((error: unknown): string => `failed: ${String(error)}`);
  await io.log(
    `awaiting approval of ${trust.length} verifier files for ${shortOf(candidate)} (${thread})`
  );
  return save(io, {
    ...pending,
    approval: {
      ...(pending.approval ?? {
        candidate,
        launchedAt: io.now(),
        launches,
        tokenHash: "",
      }),
      thread,
    },
  });
};

const dispatchHostedRun = async (
  io: Io,
  state: PromotionState
): Promise<PromotionState> => {
  const candidate = state.candidate ?? "";
  const latestRun = latestRunOf(io, state);
  if (latestRun === undefined) {
    return fail(
      io,
      state,
      "could not read the branch's earlier runs",
      state.branch ?? "",
      "infra"
    );
  }
  const priorRun = Math.max(latestRun, state.run ?? 0);
  const receipt = io.hasSwiftMac
    ? await readSwiftReceipt(io.common, candidate)
    : undefined;
  const isSwiftExhausted =
    receipt?.outcome === "unproven" ||
    (state.swift?.candidate === candidate &&
      receipt === undefined &&
      io.now() - state.swift.requestedAt >= SWIFT_WAIT_MS);
  const group =
    io.hasSwiftMac && !isSwiftExhausted ? "all-without-apple" : "all";
  const started = startRunOn(io, {
    branch: state.branch ?? "",
    candidate,
    group,
    push:
      state.pinned === undefined
        ? undefined
        : (): string => pushCandidate(io, candidate, state.branch ?? ""),
    title: state.title,
  });
  if (started !== "") {
    return fail(io, state, "could not start the hosted run", started, "infra");
  }
  await io.log(`dispatched ${state.branch} for ${shortOf(candidate)}`);
  return save(io, {
    ...state,
    lastStart: io.now(),
    note: undefined,
    phase: "hosted",
    priorRun,
    reruns: undefined,
    run: undefined,
    unreadableSince: undefined,
  });
};

/** Require a candidate-bound receipt for uncovered verifier changes before dispatch. */
const approveOrDispatch = async (
  io: Io,
  state: PromotionState
): Promise<PromotionState> => {
  const candidate = state.candidate ?? "";
  const scope = await approvalScopeOf(io, state);
  if (scope.trust.length === 0) {
    return dispatchHostedRun(io, state);
  }
  const { approval, base } = state;
  if (
    !approval ||
    approval.prior !== scope.prior ||
    !(await isApproved(io.common, candidate, approval))
  ) {
    return requestApproval(io, state, scope);
  }
  const approved = {
    base: base ?? "",
    candidate,
    tokenHash: approval.tokenHash,
  };
  return dispatchHostedRun(io, await save(io, { ...state, approved }));
};

const isBatchDue = (
  io: Io,
  state: PromotionState,
  tips: Tips,
  isNow: boolean
): boolean => {
  if (tips.main === state.lastGreen) {
    return false;
  }
  return (
    isNow ||
    state.lastStart === undefined ||
    state.lastStart === 0 ||
    io.now() - state.lastStart >= INTERVAL_MS
  );
};

/** Starts a batch from idle or failed: fold production into main first, then pin main when a batch is due. */
const startBatch = async (
  io: Io,
  state: PromotionState,
  tips: Tips,
  isNow: boolean
): Promise<PromotionState> => {
  // Keep histories connected before pinning a candidate: production's own commits fold into main first.
  if (!io.gitOk(["merge-base", "--is-ancestor", tips.production, tips.main])) {
    const sync = await io.publication(["sync", tips.production, tips.main]);
    await io.log(
      `fold production ${shortOf(tips.production)} into main: ${sync.out.trim()}`
    );
    return sync.code === 0
      ? state
      : save(io, {
          ...state,
          note: `fold needs a reviewed PR: ${sync.out.trim()}`,
        });
  }
  // Only a verified promotion gets a version: a hotfix pushed past the promoter stays untagged.
  // The next batch waits for this tag, so it never takes the version the promoted commit should have.
  if (
    state.lastPromoted?.head === tips.production &&
    !(await hasVersionTag(io, tips.production))
  ) {
    return state;
  }
  const { main, pickFailure, pinned } = promotionRecheckOf(io, state, tips);
  if (pickFailure !== undefined && pinned !== undefined) {
    return failPickConflict(io, state, pinned, pickFailure);
  }
  if (state.pinned !== undefined && state.recheck !== undefined) {
    await io.log(
      pinned === undefined
        ? `recheck of ${shortOf(state.pinned)} takes main's first snapshot holding production and its fixes (production moved)`
        : `recheck of ${shortOf(state.pinned)} plus its own fixes: ${shortOf(main)}`
    );
  }
  if (main === undefined) {
    return save(io, {
      ...state,
      autofixedFrom: undefined,
      pinned: undefined,
      recheck: undefined,
      note: "recheck left main",
    });
  }
  if (io.gitOk(["diff", "--quiet", tips.production, main, "--"])) {
    return save(io, {
      ...state,
      autofixedFrom: undefined,
      pinned: undefined,
      recheck: undefined,
      repair: undefined,
      lastGreen: main,
      note: "nothing to promote",
      phase: "idle",
    });
  }
  if (!(state.recheck !== undefined || isBatchDue(io, state, tips, isNow))) {
    return state;
  }
  return approveOrDispatch(
    io,
    await pinCandidate(io, { ...state, pinned }, { ...tips, main })
  );
};

/** GitHub not answering for a dispatched run or its jobs: wait a bounded time, then count it as infrastructure. */
const waitOnUnreadable = async (
  io: Io,
  state: PromotionState,
  run: number
): Promise<PromotionState> => {
  const since = state.unreadableSince ?? io.now();
  if (io.now() - since > RUN_LOOKUP_MS) {
    return fail(
      io,
      state,
      `run ${run} stayed unreadable`,
      `run ${run}`,
      "infra"
    );
  }
  await io.log(`run ${run}: unreadable, waiting`);
  return state.unreadableSince === undefined
    ? save(io, { ...state, unreadableSince: since })
    : state;
};

/**
 * Asks the owner's own Mac for the Swift checks GitHub never started (or kept queued past SWIFT_QUEUE_GRACE_MS after
 * Static passed), once per candidate; `tools/promote.sh` starts the worker. Waiting ends with its answer or after
 * SWIFT_WAIT_MS. Without that Mac, GitHub's reruns alone answer.
 */
const askOwnMacForSwift = async (
  io: Io,
  state: PromotionState,
  jobs: JobRecord[]
): Promise<{ isWaiting: boolean; state: PromotionState }> => {
  const candidate = state.candidate ?? "";
  const isStarved = isSwiftStarved(jobs);
  const isPrimary = !isStarved && isSwiftPrimaryPending(jobs);
  const isQueuedTooLong =
    !isStarved &&
    !isPrimary &&
    isSwiftQueuedFor(jobs, io.now(), SWIFT_QUEUE_GRACE_MS);
  if (
    !io.hasSwiftMac ||
    (!isStarved && !isPrimary && !isQueuedTooLong) ||
    (await readSwiftReceipt(io.common, candidate)) !== undefined
  ) {
    return { isWaiting: false, state };
  }
  if (state.swift?.candidate === candidate) {
    return {
      isWaiting: io.now() - state.swift.requestedAt < SWIFT_WAIT_MS,
      state,
    };
  }
  await io.log(
    isPrimary
      ? `Static passed for ${shortOf(candidate)}: asking the owner's Mac for Swift checks`
      : isStarved
        ? `GitHub gave ${shortOf(candidate)}'s Swift checks no Mac: asking the owner's own`
        : `GitHub kept ${shortOf(candidate)}'s Swift checks queued: asking the owner's own early`
  );
  return {
    isWaiting: true,
    state: await save(io, {
      ...state,
      swift: { candidate, requestedAt: io.now() },
    }),
  };
};

/** A run still running: its first job failed for the code starts repair at once (cancels immediately on static failure). */
const failEarlyOrWait = async (
  io: Io,
  state: PromotionState,
  hosted: { jobs: JobRecord[]; run: RunRecord; runUrl: string }
): Promise<PromotionState> => {
  const failedJobs = failedJobsOf(hosted.jobs);
  const failed = failedJobs
    .map((j: JobRecord): string => `job "${j.name}" ${j.conclusion}`)
    .join("; ");
  if (failed !== "") {
    const hasStaticFailure = failedJobs.some(
      (j: JobRecord): boolean => j.name === STATIC_JOB_LABEL
    );
    if (hasStaticFailure) {
      cancelRun(io, state.run);
    }
    await writeRunEvidence(io.common, state, {
      jobs: hosted.jobs,
      run: hosted.run,
      verdict: { early: failed },
    });
    return fail(
      io,
      state,
      hasStaticFailure ? failed : `${failed} (${RUN_STILL_RUNNING})`,
      hosted.runUrl,
      "check"
    );
  }
  await followSpare(io, state, hosted);
  const asked = await askOwnMacForSwift(io, state, hosted.jobs);
  return asked.state.unreadableSince === undefined
    ? asked.state
    : save(io, { ...asked.state, unreadableSince: undefined });
};

/** Follows the hosted run: waits, reruns never-started jobs on it, fails on any problem, else runs the local checks. */
const followHostedRun = async (
  io: Io,
  current: PromotionState
): Promise<PromotionState> => {
  const run = current.run ?? findRun(io, current);
  if (run === undefined || run === 0) {
    return io.now() - (current.lastStart ?? 0) > RUN_LOOKUP_MS
      ? fail(
          io,
          current,
          "the hosted run never appeared",
          `branch ${current.branch}`,
          "infra"
        )
      : current;
  }
  const state = await save(io, { ...current, run });
  const runData = readRun(io, run);
  const jobs = runData === undefined ? undefined : readJobs(io, run);
  if (
    runData === undefined ||
    (runData.status === "completed" && jobs === undefined)
  ) {
    return waitOnUnreadable(io, state, run);
  }
  const runUrl = `https://github.com/${io.repository}/actions/runs/${run}`;
  if (runData.status !== "completed" || jobs === undefined) {
    return failEarlyOrWait(io, state, {
      jobs: jobs ?? [],
      run: runData,
      runUrl,
    });
  }
  const spare = await followSpare(io, state, { jobs, run: runData });
  const settled = await settledByOutsideProof(io, io.common, {
    isFullRun: true,
    jobs,
    run: runData,
  });
  if (settled === undefined) {
    return waitOnUnreadable(io, state, run);
  }
  const verdict = verifyRunOf(settled.run, settled.jobs, {
    branch: state.branch ?? "",
    candidate: state.candidate ?? "",
    repository: io.repository,
  });
  await writeRunEvidence(io.common, state, {
    jobs,
    run: runData,
    swift: settled.receipt,
    verdict,
  });
  if (verdict.problems.length === 0) {
    deleteBranch(io, state.branch);
    if (spare !== "accepted") {
      await withdrawSpare(io, state.candidate);
    }
    return runLocal(io, await save(io, { ...state, phase: "local" }));
  }
  if (isNonSwiftProvenFor(runData, jobs, spare)) {
    const asked = await askOwnMacForSwift(io, state, jobs);
    const isSwiftAlive =
      asked.isWaiting || settled.receipt?.outcome === "passed";
    if ((asked.isWaiting || spare === "waiting") && isSwiftAlive) {
      return asked.state;
    }
    await withdrawSpare(io, state.candidate);
    await io.log(
      `own Mac did not prove ${shortOf(state.candidate ?? "")}'s Swift checks: falling back to GitHub`
    );
    return dispatchHostedRun(io, asked.state);
  }
  // Passed jobs are kept, so a starved Mac costs only its own job.
  if (verdict.isUnstarted) {
    // Waits while each starved job has an answer outside this run, or one still coming. Else GitHub is asked again at
    // once, while the own Mac's answer can still count for Swift.
    const asked = await askOwnMacForSwift(io, state, jobs);
    const isAnswered: Record<string, boolean> = {
      [MAC_PACKAGED_LABEL]: spare !== "none",
      [SWIFT_JOB_LABEL]:
        asked.isWaiting || settled.receipt?.outcome === "passed",
    };
    if (
      (asked.isWaiting || spare === "waiting") &&
      jobs
        .filter(isUnpassed)
        .every((j: JobRecord): boolean => isAnswered[j.name] === true)
    ) {
      return asked.state;
    }
    if (spare !== "accepted") {
      await withdrawSpare(io, state.candidate);
    }
    const reruns = (state.reruns ?? 0) + 1;
    if (reruns > MAX_RERUNS) {
      return escalate(
        io,
        state,
        `jobs never started after ${MAX_RERUNS} reruns of ${runUrl}: ${verdict.problems.join("; ")}`
      );
    }
    io.gh(["run", "rerun", String(run), "--failed"]);
    await io.log(
      `run ${run}: rerunning the jobs that never started (${reruns} of ${MAX_RERUNS})`
    );
    return save(io, { ...asked.state, reruns });
  }
  return fail(
    io,
    state,
    verdict.problems.join("; "),
    runUrl,
    verdict.isRunnerFault ? "infra" : "check"
  );
};

const stepOf = (
  io: Io,
  state: PromotionState,
  tips: Tips,
  isNow: boolean
): Promise<PromotionState> => {
  if (
    state.base !== tips.production &&
    ["approval", "hosted", "local"].includes(state.phase)
  ) {
    return repinAfterHotfix(io, state, tips.production);
  }
  switch (state.phase) {
    case "publishing":
      return resumePublishing(io, state, tips);
    case "idle":
      return startBatch(io, state, tips, isNow);
    case "repairing":
      return stepRepair(io, state, tips.main);
    case "approval":
      return approveOrDispatch(io, state);
    case "hosted":
      return followHostedRun(io, state);
    case "local":
      return runLocal(io, state);
    default:
      return Promise.resolve(state);
  }
};

/**
 * A publication write the promoter cannot settle (a landing in progress, or a failed one left for a person): wait,
 * and mail the owner once if it is still uncertain after UNCERTAIN_WRITE_MS. A person's reconcile resumes the loop.
 */
const waitOnUncertainWrite = async (
  io: Io,
  state: PromotionState,
  blocked: { key: string; what: string }
): Promise<PromotionState> => {
  const { key, what } = blocked;
  await io.log(`waiting on an uncertain write: ${what}`);
  // Each blocked write is its own (branch and attempt id, not the varying error): its own clock, its own mail.
  const uncertain =
    state.uncertain?.key === key
      ? state.uncertain
      : { isMailed: false, key, since: io.now() };
  if (uncertain.isMailed || io.now() - uncertain.since < UNCERTAIN_WRITE_MS) {
    return state.uncertain === uncertain
      ? state
      : save(io, { ...state, uncertain });
  }
  const isMailed = await io.mail(
    "Life publication needs attention",
    [
      `A publication write has stayed uncertain for ${UNCERTAIN_WRITE_MINUTES} minutes: ${what}.`,
      "Main admissions or promotion wait until an agent reconciles it by hand (docs/builders.md). Promotion resumes on its own after that.",
    ].join("\n")
  );
  // A failed mail is retried on the next step; only an accepted one marks the write as reported.
  return save(io, { ...state, uncertain: { ...uncertain, isMailed } });
};

/** One step of the promotion. Returns the new state. */
const stepPromotion = async (
  io: Io,
  options: { isNow?: boolean } = {}
): Promise<PromotionState> => {
  const state = await readState(io.common);
  if ((await isPaused(io.common)) === "manual") {
    await io.log("paused");
    return state;
  }
  if (state.phase === "escalated") {
    const unsent = state.unsentMail;
    return unsent !== undefined && (await io.mail(unsent.subject, unsent.text))
      ? save(io, { ...state, unsentMail: undefined })
      : state;
  }
  const unreconciled = await reconcileWrites(io);
  if (unreconciled !== undefined) {
    return waitOnUncertainWrite(io, state, unreconciled);
  }
  const settled =
    state.uncertain === undefined
      ? state
      : await save(io, { ...state, uncertain: undefined });
  const tips = fetchBoth(io);
  const next = await stepOf(io, settled, tips, options.isNow === true);
  // A formatter may have landed during this step. Refresh both refs before using its squash.
  if (
    settled.phase !== "idle" &&
    next.phase === "idle" &&
    next.recheck !== undefined
  ) {
    return await startBatch(io, next, fetchBoth(io), true);
  }
  if (settled.phase === "repairing" && next.phase === "approval") {
    return await stepOf(io, next, fetchBoth(io), true);
  }
  return next;
};

const readCommon = (): string =>
  commandOf([
    "git",
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]).stdout.trim();

const printStatus = async (): Promise<void> => {
  const common = readCommon();
  const isPaused = await Bun.file(pausedPath(common)).exists();
  process.stdout.write(
    `${JSON.stringify({ paused: isPaused, ...(await readState(common)) }, undefined, JSON_INDENT)}\n`
  );
};

const tickFromCleanCheckout = (isNow: boolean): Promise<PromotionState> => {
  const status = commandOf([
    "git",
    "status",
    "--porcelain",
    "--untracked-files=normal",
  ]).stdout.trim();
  if (status !== "") {
    throw new Error("The promoter runs only from a clean production checkout");
  }
  return stepPromotion(realIo(), { isNow });
};

const main = async (): Promise<void> => {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: { now: { type: "boolean" } },
    usage:
      "Usage: bun scripts/doors/promotion.ts step [--now] | status | approve <sha> <reviewer> <token> [note] | claim <batch> <thread> | report <batch> <thread> repaired|unrepaired|retry|escalate <causes json>",
  });
  const [command = "step", ...rest] = positionals;
  if (command === "approve") {
    const [candidate = "", reviewer = "", token = "", ...note] = rest;
    const confirmation = await approve(readCommon(), {
      candidate,
      note: note.join(" "),
      reviewer,
      token,
    });
    process.stdout.write(confirmation);
  } else if (command === "claim") {
    await claimRepair(readCommon(), rest[0] ?? "", rest[1] ?? "");
  } else if (command === "report") {
    await reportRepair(readCommon(), {
      batch: rest[0] ?? "",
      by: rest[1] ?? "",
      causes: rest[3] ?? "",
      outcome: rest[2] ?? "",
    });
  } else if (command === "status") {
    await printStatus();
  } else if (command === "step") {
    await tickFromCleanCheckout(values.now === true);
  } else {
    throw new Error(`Unknown command ${command}`);
  }
};

if (import.meta.main) {
  await main();
}

export {
  DEFAULT_INTERVAL_MINUTES,
  pausedPath,
  releasePausedPath,
  stepPromotion,
};
