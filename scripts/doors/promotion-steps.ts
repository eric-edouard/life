// Publication, approval, local checks, and hosted dispatch steps for promotion.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { ApprovalScope } from "./promotion-approval";
import {
  approvalBriefOf,
  approvalScopeOf,
  isApproved,
  tokenHashOf,
} from "./promotion-approval";
import {
  dropPickedRef,
  heldCaseFixesOf,
  pushCandidate,
} from "./promotion-candidate";
import type { Tips } from "./promotion-candidate-hunks";
import type { Io } from "./promotion-io";
import type { FailureKind } from "./promotion-repair";
import { deleteBranch, escalate, failCandidate } from "./promotion-repair";
import { latestRunOf, PROMOTION_GROUPS, startRunOn } from "./promotion-run";
import { withdrawSpare } from "./promotion-spare";
import type { PromotionState } from "./promotion-state";
import { evidenceDirOf, save, shortOf } from "./promotion-state";
import { readSwiftReceipt, SWIFT_WAIT_MS } from "./promotion-swift";
import { hasVersionTag, promotionThreadTitleOf } from "./promotion-version";

const MINUTE = 60_000;
const MAX_PUBLISH_RETRIES = 2;
const AWAITING_APPROVAL = "awaiting approval";
const APPROVAL_WAIT_MINUTES = 10;
const APPROVAL_WAIT_MS: number = APPROVAL_WAIT_MINUTES * MINUTE;
const MAX_APPROVAL_LAUNCHES = 3;

export const evidenceDir = (io: Io): string => evidenceDirOf(io.common);
export const pausedPath = (common: string): string =>
  join(common, "life-promotion-paused");
export const releasePausedPath = (common: string): string =>
  join(common, "life-release", "paused-promotion");
export const isPaused = async (
  common: string
): Promise<"manual" | "release" | false> => {
  if (!(await Bun.file(pausedPath(common)).exists())) {
    return false;
  }
  return (await Bun.file(releasePausedPath(common)).exists())
    ? "release"
    : "manual";
};
export const fetchBoth = (io: Io): Tips => {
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
export const fail = (
  io: Io,
  state: PromotionState,
  why: string,
  detail: string,
  kind: FailureKind = "check",
  heldCaseFixes: string[] = []
): Promise<PromotionState> =>
  failCandidate(io, state, why, detail, kind, heldCaseFixes);

export const PUBLICATION_RECORDS: Record<string, string> = {
  main: "life-publication.json",
  production: "life-publication-production.json",
};

const WriteRecordSchema = z.object({
  attempt: z.string().optional(),
  target: z.string().optional(),
});

/** The blocked write's identity: its branch and its record's attempt id, never the error text, which can vary. */
export const writeKeyOf = async (io: Io, target: string): Promise<string> => {
  const file = Bun.file(join(io.common, PUBLICATION_RECORDS[target] ?? ""));
  const raw: unknown = await file.json().catch((): object => ({}));
  const parsed = WriteRecordSchema.safeParse(raw);
  const record = parsed.success ? parsed.data : {};
  return `${target} ${record.attempt ?? record.target ?? "unreadable record"}`;
};

export const reconcileWrites = async (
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

export const finishPromotion = async (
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
export const publish = async (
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
export const repinAfterHotfix = async (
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
export const reconcilePublishing = (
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
export const runLocal = async (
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
export const resumePublishing = async (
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
export const requestApproval = async (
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

export const dispatchHostedRun = async (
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
export const approveOrDispatch = async (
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
