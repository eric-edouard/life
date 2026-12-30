// Batched repair of a failed promotion. A healthy batch never reaches this file. A failed batch keeps its pinned
// candidate: the promoter first lands the formatters' own fixes through main without a model and rechecks; then it
// collects the evidence locally and
// launches ONE coordinator for the batch (role "coordinate"; the private launcher picks its model, outside Life). The
// coordinator claims the batch (a duplicate is refused), groups the failures by root cause, lands focused fixes through
// main's review door and reports. The next step rechecks the batch's own snapshot plus only its fixes, picked onto it
// (promotion-candidate.ts), so main's later landings never enter the batch; a failed pick or an emergency fix falls back
// to the earliest main snapshot holding the fixes. Main keeps admitting work the whole time and its movement never
// counts as a repair. Infrastructure failures retry the same candidate on their own
// budget, without a model. Two unsuccessful attempts escalate with the evidence and stop the loop.
import { appendFile, mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import { z } from "zod";

import { execSyncResult } from "../shared/script-cli";
import type { PickFailure } from "./promotion-candidate";
import {
  firstFixedSnapshot,
  heldCasesRecheckOf,
  isValidHunkPickPath,
  isValidPickPath,
} from "./promotion-candidate";
import type { Io } from "./promotion-io";
import { commandOf, loggerOf } from "./promotion-io";
import type { JobRecord } from "./promotion-run";
import {
  cancelRun,
  failedJobsOf,
  PROMOTION_GROUPS,
  readJobs,
} from "./promotion-run";
import { withdrawSpare } from "./promotion-spare";
import type {
  PromotionState,
  Repair,
  RepairCause,
  RepairOutcome,
  RepairReport,
} from "./promotion-state";
import {
  evidenceDirOf,
  promoterCommandOf,
  readState,
  SHORT_SHA,
  save,
  shortOf,
  writeState,
} from "./promotion-state";
import { promotionThreadTitleOf } from "./promotion-version";

const MINUTE = 60_000;
/** Unsuccessful attempts on one cause before the loop stops and mails. */
const MAX_REPAIR_ATTEMPTS = 2;
/** Coordinator rounds for one batch, whatever the causes: a safety cap (main's later work never enters a batch). */
const MAX_ROUNDS = 8;
/** A claimed coordinator that has not reported within this window is presumed lost and relaunched. */
const REPORT_HOURS = 6;
const REPORT_MS: number = REPORT_HOURS * 60 * MINUTE;
/** Infrastructure retries of one candidate before it mails instead. */
const MAX_INFRA_RETRIES = 2;
/** Coordinator launches per attempt: a launch that never claims within CLAIM_MINUTES is retried. */
const MAX_LAUNCHES = 3;
const CLAIM_MINUTES = 10;
const CLAIM_MS: number = CLAIM_MINUTES * MINUTE;
const MAX_WORKERS = 8;
const LOG_LIMIT = 200_000;
/** Marks a failure found while the hosted run still runs: its coordinator watches the rest. */
const RUN_STILL_RUNNING = "run still running";
const HEX_SHA = /^[0-9a-f]{4,40}$/iu;
const REPAIR_CAUSE_PREFIX = "repair cause ";

type FailureKind = "check" | "infra";
type CandidateRelation = "after" | "at" | "before" | "diverged" | "unknown";

interface LoggedLandedCommit {
  isAfterCandidate: boolean;
  relation: CandidateRelation;
  sha: string;
}

interface RepairCauseLogEntry {
  batch: string;
  by: string;
  candidate: string;
  id: string;
  landed: LoggedLandedCommit[];
  outcome: RepairOutcome;
  round: number;
  status: "fixed" | "unfixed";
  workers: string[];
}

const deleteBranch = (io: Io, branch?: string): void => {
  if (branch?.startsWith("promote/") === true) {
    io.gh([
      "api",
      "-X",
      "DELETE",
      `repos/${io.repository}/git/refs/heads/${branch}`,
    ]);
  }
};

const escalate = async (
  io: Io,
  state: PromotionState,
  why: string
): Promise<PromotionState> => {
  await io.log(`ESCALATED ${shortOf(state.candidate)}: ${why}`);
  const mail = {
    subject: "Life promotion needs attention",
    text: [
      `Main snapshot ${state.candidate} could not be promoted to production (${state.base}).`,
      `Why: ${why}`,
      `Evidence (on the Mac): ${state.repair?.evidence ?? "none collected"}`,
      `Causes: ${JSON.stringify(state.repair?.causes ?? [])}`,
      "Automatic repair is stopped. Production and releases are unchanged and main keeps admitting work.",
      "An agent resumes it with tools/promote.sh resume promotion once main is fixed.",
    ].join("\n"),
  };
  const isMailed = await io.mail(mail.subject, mail.text);
  // An escalation the owner never heard of is no escalation: an unaccepted mail is retried on every step.
  return save(io, {
    ...state,
    note: why,
    phase: "escalated",
    unsentMail: isMailed ? undefined : mail,
  });
};

/** Writes the failure, the failed job logs, the changed files and an autofix patch under the evidence directory. */
const collectEvidence = async (
  io: Io,
  state: PromotionState,
  why: string,
  detail: string,
  patch: string
): Promise<string> => {
  const candidate = state.candidate ?? "";
  const dir = join(evidenceDirOf(io.common), `${candidate}-repair`);
  await mkdir(dir, { recursive: true });
  const changed = io.git([
    "diff",
    "--name-only",
    "--no-renames",
    state.base ?? "",
    candidate,
  ]);
  // Each failed job's own log: the run may still be running, so its whole-run failed log may not exist yet.
  const failed =
    state.run === undefined ? [] : failedJobsOf(readJobs(io, state.run) ?? []);
  const logs = failed
    .map((j: JobRecord): string => {
      const res = io.gh([
        "api",
        `repos/${io.repository}/actions/jobs/${j.id}/logs`,
      ]);
      // A job's log can 404 for a moment after it completes: say so, with how to read it later.
      const log =
        res.code === 0
          ? res.stdout.slice(-LOG_LIMIT)
          : `log not yet available (${res.stderr.trim()}); read it with gh run view --job ${j.id} --log`;
      return `=== ${j.name}\n${log}`;
    })
    .join("\n");
  await Promise.all([
    writeFile(
      join(dir, "failure.md"),
      `# ${shortOf(candidate)} (production ${shortOf(state.base)})\n\nWhy: ${why}\nDetail: ${detail}\n`
    ),
    writeFile(join(dir, "changed-files.txt"), `${changed}\n`),
    writeFile(join(dir, "failed-jobs.log"), logs),
    ...(patch === "" ? [] : [writeFile(join(dir, "autofix.patch"), patch)]),
  ]);
  await io.log(
    `evidence for ${shortOf(candidate)} in ${dir}${patch === "" ? "" : " (autofix patch ready)"}`
  );
  return dir;
};

/** Causes that already used their attempts: one more recurrence escalates, so no coordinator repairs them again. */
const exhaustedOf = (repair: Repair): string[] =>
  repair.causes
    .filter((c: RepairCause): boolean => c.attempts >= MAX_REPAIR_ATTEMPTS)
    .map((c: RepairCause): string => c.id);

const repairHistoryPathOf = (common: string, batch: string): string =>
  join(evidenceDirOf(common), `${batch}-repair`, "repair-history.md");

const coordinatorBriefOf = (
  state: PromotionState,
  repair: Repair,
  repository: string,
  common: string
): string =>
  [
    `Coordinate the repair of Life promotion batch ${repair.batch} (round ${repair.rounds + 1} of at most ${MAX_ROUNDS}).`,
    `Latest failed candidate: ${state.candidate} (production ${state.base}). Why: ${state.note ?? "see evidence"}.`,
    `Private evidence on this Mac (never publish it): ${repair.evidence}. failure.md, failed-jobs.log, changed-files.txt, and autofix.patch when the formatters changed something but could not land it.`,
    `Batch repair history across rounds (read earlier rounds before starting): ${repairHistoryPathOf(common, repair.batch)}.`,
    `Earlier causes (a cause failing ${MAX_REPAIR_ATTEMPTS} times stops the loop): ${JSON.stringify(repair.causes)}.`,
    "Attribute each current failure: reuse an earlier cause's id only when it is the same root cause recurring.",
    ...exhaustedOf(repair).map(
      (id: string): string =>
        `Cause ${id} already had ${MAX_REPAIR_ATTEMPTS} fixes. If it recurs, do not repair it: report it unfixed at once and the promoter escalates to the owner.`
    ),
    "",
    `First run: ${promoterCommandOf("claim")} ${repair.batch} <your thread id>. If it refuses, another coordinator owns this batch: stop.`,
    ...(state.run === undefined
      ? []
      : [
          `Hosted run: https://github.com/${repository}/actions/runs/${state.run}.${state.note?.includes(RUN_STILL_RUNNING) === true ? " It is still running: repair started on its first failed job. Check it for other failures while you work and repair them in this same batch, but do not wait on slow remaining jobs once all known failures are fixed: report repaired so the next round starts and cancels the doomed run." : ""}`,
        ]),
    `Goal: every failure of this batch fixed, fast and cheap. The formatters already ran and landed what they could. Reproduce each failure on the batch's pinned snapshot ${state.pinned ?? state.candidate} (focused tests and gates, never the full suite), not on current main: main keeps moving and its newer breakage is not this batch's. How you triage, group, and order the work is yours.`,
    'The recheck is that snapshot plus only this batch\'s fixes, each picked onto it in main\'s order. So land each fix on main as a self-contained commit that also applies to the pinned snapshot: it must not rely on a helper or change main gained after it. The batch stays frozen on the pinned snapshot: a fix that cannot be picked fails back into repair with pick-conflict.md naming the rejected commit and cause id(s) instead of importing newer main. Unscoped follow-up fixes reported under an existing fixed cause id keep its earlier landed commits automatically; after a pick conflict (status: "unfixed"), with paths/hunks scoping, or with `"replace":true`, report the complete remaining fix list under the same cause id(s) so unrelated successful fixes stay intact. When a main commit already fixes a pinned file alongside unrelated post-batch files, include `"paths":["<repo-relative file>"]` on that cause so only those files are picked; when it also bundles unrelated post-batch edits inside the same text file, include `"hunks":{"<repo-relative file>":[<1-indexed --unified=0 hunk numbers>]}`.',
    `Capabilities: hosted CI is yours and your workers' (push the branch, then gh workflow run portable.yml --ref <branch> -f group=<${PROMOTION_GROUPS.join("|")}>; read it with gh run view). The Mac is shared with the owner's live services: locally run at most single test files; repo-wide gates, Swift builds and suites go to hosted CI. Tell every worker so.`,
    `Limits: at most ${MAX_WORKERS} concurrent workers, each in its own worktree from origin/main. No two workers edit the same file at once (a scope map of cause → owned files is the easy way; a shared baseline or fixture has one owner).`,
    "Before starting a worker on a cause, check main and open PRs (gh pr list --search) for a fix already landed or in flight, and reuse it. A cause you can fix in a line or two, fix yourself (still its own PR); workers are for the rest.",
    "Route each worker through model-router with live availability by tier (mechanical, debugging/strict-mechanical, complex/prompts), never the project default and no paid fallback.",
    "Never weaken a test or gate, raise a ceiling, add a suppression, drop a regression case or change intended behavior to get green. A behaviour change the gates flag that only the owner can approve: report it as needing him.",
    "Track unrelated failures separately. Only report fixes needed by this batch, including fixes already landed by others. Ask the owner only for his own decisions (loosening a gate, spend, irreversible acts), as one ask with your recommended default, and keep working.",
    "Landing: land fixes through tools/merge-pr.sh with focused proof; main keeps moving. You may group tightly coupled fixes in one PR when their files or verification overlap, as long as strict and non-strict paths stay in separate PRs and you report the landed SHA under each cause it fixes. Mechanical fixes outside strict paths need no review (the worker writes its own Focused review, citing bun run lint:changed clear on its branch for a TypeScript or Swift change; the recheck proves it). Tell every worker to reproduce the exact failed lint/test command where supported before landing, and paste that passing output in its Proof (for a repo-wide gate or Swift build: its file-scoped run plus the hosted run link, listed as pending); a bare clean proves nothing. A PR that changes app code needs `iPhone:`, `Mac app:` and `Android:` lines in its body. A lint fix prunes only the entries of its own files in lint-suppressions.json in the same commit (if several workers touch that file, its owner in the scope map lands the prune). You check any fix touching tests or behaviour for an expectation bent to fit a bug.",
    "tools/merge-pr.sh enforces and waits on the fast ~90s Static checks (Linux) merge gate for non-direct PRs; never wait on slow suites (Voice, Server, Swift, Windows) before landing—list any slow hosted runs as pending. Run it as soon as the PR is open and never watch the PR instead (watch_pull_request waits for every hosted run, slow ones included). Tell every worker so.",
    "Before landing, each fix adds no type or lint error in the files it touches: bun check --no-script --no-pretty (the whole repo in about a second) and bun lint on those files. Errors elsewhere on main are not yours to fix. Tell every worker so.",
    "Strict paths (.work-on-code.json) and prompts also get a strict review by a separate reviewer, never you or the worker (route via model-router --task review-strict with live availability). Its PR names that reviewer on one Reviewer: line; the door refuses a strict PR whose reviewer is the builder or the coordinator. One reviewer may cover several fixes in one pass, reviewing each PR's own diff; name it on each PR.",
    "Confirm each original failure is fixed. Report every main squash SHA that fixes a cause of this batch, including one another builder landed. If investigation proves the failure is a transient flake/infra blip with no code defect, report outcome `retry` (allowed at most once per exact candidate SHA, and never for an exhausted cause) to run a fresh full 4-group proof on the exact candidate without counting a cause failure. If a cause cannot be repaired cleanly on the frozen pinned snapshot (for example, already fixed on main inside a multi-hunk feature commit that cannot be picked without conflicts or post-batch dependencies, or requiring an owner decision), report outcome `escalate` with that cause marked `unfixed` to notify the owner immediately without burning another round. Do not dispatch full CI yourself: the promoter runs ONE combined recheck after your report.",
    `Then report once: ${promoterCommandOf("report")} ${repair.batch} <your thread id> repaired|unrepaired|retry|escalate '[{"id":"<cause>","status":"fixed|unfixed","landed":["<main sha>"],"workers":["<thread id>"]}]'.`,
    "   A fix counts only when its landed commits are on main; the report is refused when one is not (take each sha from git rev-parse, then report again). A production-only hotfix does not fix a main cause.",
  ].join("\n");

/** Launches the batch's coordinator once per call; the state is saved first, so a crash never launches twice unseen. */
const launchCoordinator = async (
  io: Io,
  state: PromotionState,
  repair: Repair
): Promise<PromotionState> => {
  const pending = await save(io, {
    ...state,
    phase: "repairing",
    repair: {
      ...repair,
      claimedBy: undefined,
      launchedAt: io.now(),
      launches: repair.launches + 1,
      reported: undefined,
    },
  });
  const ref = await io
    .agent(
      coordinatorBriefOf(
        pending,
        pending.repair ?? repair,
        io.repository,
        io.common
      ),
      promotionThreadTitleOf(pending, `repair round ${repair.rounds + 1}`),
      "coordinate"
    )
    .catch((error: unknown): string => `failed: ${String(error)}`);
  await io.log(
    `repair coordinator for ${shortOf(repair.batch)} (launch ${repair.launches + 1}): ${ref}`
  );
  return pending;
};

/** Escalates when a cause failed twice or the batch ran out of rounds; otherwise launches the next round. */
const nextRound = (
  io: Io,
  state: PromotionState,
  repair: Repair,
  why: string
): Promise<PromotionState> => {
  const spent = repair.causes.filter(
    (c: RepairCause): boolean => c.failed >= MAX_REPAIR_ATTEMPTS
  );
  if (spent.length > 0 || repair.rounds >= MAX_ROUNDS) {
    return escalate(
      io,
      { ...state, repair },
      [
        why,
        ...spent.map(
          (c: RepairCause): string => `${c.id} failed ${c.failed} attempts`
        ),
        ...(repair.rounds >= MAX_ROUNDS ? [`${repair.rounds} rounds`] : []),
      ].join("; ")
    );
  }
  return launchCoordinator(io, state, { ...repair, launches: 0 });
};

const shaMatches = (a: string, b: string): boolean => {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  return left.startsWith(right) || right.startsWith(left);
};

const isDirectory = async (path: string): Promise<boolean> => {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Handles a pick conflict on a frozen batch: keeps `pinned` intact, preserves existing evidence (creating a repair
 * directory when `repair.evidence` was a file path from an automatic cases pick), writes `pick-conflict.md` naming the
 * rejected SHA and cause ID(s), marks those cause(s) unfixed with +1 failure, and starts the next round (or escalates).
 */
const failPickConflict = async (
  io: Io,
  state: PromotionState,
  pinned: string,
  failure: PickFailure
): Promise<PromotionState> => {
  if (failure.kind === "infra") {
    const infra = (state.infra ?? 0) + 1;
    const why = `git error while rebuilding picked candidate for ${shortOf(pinned)} (${shortOf(failure.sha)})`;
    await io.log(`FAILED ${shortOf(pinned)} (infra): ${why}`);
    if (infra > MAX_INFRA_RETRIES) {
      return escalate(
        io,
        { ...state, infra, pinned },
        `infrastructure failed ${infra} times: ${why} (${failure.detail})`
      );
    }
    // Preserve `repair`, `pinned`, and `recheck` so the next step retries the pick without consuming a repair attempt.
    return save(io, {
      ...state,
      infra,
      note: why,
      phase: "idle",
      pinned,
    });
  }
  const { repair } = state;
  if (repair === undefined) {
    return escalate(
      io,
      { ...state, pinned, recheck: undefined },
      `pick conflict on ${shortOf(pinned)} without active repair: ${failure.detail}`
    );
  }
  const matchedIds: string[] = [];
  const causes = repair.causes.map((cause: RepairCause): RepairCause => {
    const holdsRejected = (cause.landed ?? []).some((sha: string): boolean =>
      shaMatches(sha, failure.sha)
    );
    if (!holdsRejected) {
      return cause;
    }
    matchedIds.push(cause.id);
    return { ...cause, failed: cause.failed + 1, status: "unfixed" };
  });
  let evidenceDir = repair.evidence;
  if (!(await isDirectory(evidenceDir))) {
    evidenceDir = join(evidenceDirOf(io.common), `${repair.batch}-repair`);
    await mkdir(evidenceDir, { recursive: true });
    const failureFile = join(evidenceDir, "failure.md");
    if (!(await Bun.file(failureFile).exists())) {
      await writeFile(
        failureFile,
        `# ${shortOf(pinned)} (production ${shortOf(state.base)})\n\nOriginal evidence log: ${repair.evidence}\n`
      );
    }
  }
  const causeList =
    matchedIds.length > 0 ? matchedIds.join(", ") : "none matched";
  await writeFile(
    join(evidenceDir, "pick-conflict.md"),
    [
      `# Pick conflict on pinned snapshot ${pinned}`,
      "",
      `Rejected commit: ${failure.sha}`,
      `Cause id(s) holding rejected commit: ${causeList}`,
      "",
      "## How to supersede",
      'Land an adapted fix on main that applies cleanly to the pinned snapshot above (without relying on changes main gained after it), or — when the rejected main commit already fixes the needed file(s) alongside unrelated post-batch files — scope that cause with `"paths": ["<repo-relative file>"]` (or `"hunks": {"<repo-relative file>": [<1-indexed --unified=0 hunk numbers>]}` when the same text file also holds post-batch edits).',
      "Report the replacement under the exact same cause id(s) with that cause's complete remaining fix list so `mergeCauses` replaces the rejected commit while unrelated successful fixes stay intact.",
      "",
      "## Git output",
      failure.detail,
      "",
    ].join("\n")
  );
  const why = `pick conflict on ${shortOf(failure.sha)} for pinned ${shortOf(pinned)} (causes: ${causeList})`;
  await io.log(`FAILED ${shortOf(pinned)} (pick): ${why}`);
  return nextRound(
    io,
    { ...state, note: why, pinned, recheck: undefined },
    { ...repair, causes, evidence: evidenceDir },
    why
  );
};

/** A failed candidate: infrastructure retries the same snapshot; a check failure starts or continues its repair. */
const failCandidate = async (
  io: Io,
  state: PromotionState,
  why: string,
  detail: string,
  kind: FailureKind,
  heldCaseFixes: string[] = []
): Promise<PromotionState> => {
  deleteBranch(io, state.branch);
  await withdrawSpare(io, state.candidate);
  await io.log(`FAILED ${shortOf(state.candidate)} (${kind}): ${why}`);
  if (kind === "infra") {
    const infra = (state.infra ?? 0) + 1;
    if (infra > MAX_INFRA_RETRIES) {
      return escalate(
        io,
        { ...state, infra },
        `infrastructure failed ${infra} times: ${why} (${detail})`
      );
    }
    // Retry the same pinned snapshot from the approval step (a granted approval stays bound to it).
    return save(io, {
      ...state,
      infra,
      note: why,
      phase: "approval",
      run: undefined,
    });
  }
  const failed = { ...state, infra: 0, note: why };
  // Cases main already holds need no model: their commits are picked like a round's fixes.
  const held = heldCasesRecheckOf(io, failed, heldCaseFixes, detail);
  if (held !== undefined) {
    if (why.includes(RUN_STILL_RUNNING)) {
      cancelRun(io, state.run);
    }
    await io.log(
      `cases main already holds (${heldCaseFixes.map(shortOf).join(", ")}): rechecking ${shortOf(state.candidate)} without a coordinator`
    );
    return save(io, held);
  }
  // Deterministic fixes first, once per batch lineage, without a model: a landed autofix gets an immediate recheck.
  const fix =
    state.autofixedFrom === undefined
      ? await io.autofix(state.base ?? "", state.candidate ?? "")
      : { landed: "", patch: "" };
  if (fix.landed !== "") {
    if (why.includes(RUN_STILL_RUNNING)) {
      cancelRun(io, state.run);
    }
    await io.log(
      `autofix landed ${shortOf(fix.landed)} for ${shortOf(state.candidate)}: rechecking`
    );
    return save(io, {
      ...failed,
      autofixedFrom: state.candidate,
      recheck: fix.landed,
      run: undefined,
      note: "autofix landed; combined recheck due",
      phase: "idle",
    });
  }
  const evidence = await collectEvidence(io, failed, why, detail, fix.patch);
  if (state.repair === undefined) {
    return launchCoordinator(io, failed, {
      batch: state.candidate ?? "",
      causes: [],
      evidence,
      launchedAt: 0,
      launches: 0,
      rounds: 0,
    });
  }
  // A combined recheck failed. Which cause failed is the next coordinator's to attribute: a recurring cause it reports
  // again counts against that cause; new work's failure is a new cause.
  return nextRound(
    io,
    failed,
    { ...state.repair, evidence },
    `recheck of ${shortOf(state.candidate)} failed`
  );
};

/** A reported fix counts only when its landed commits are on main; otherwise that cause failed this round. */
const checkLandedFixes = (
  io: Io,
  causes: RepairCause[],
  mainTip: string
): RepairCause[] =>
  causes.map((c: RepairCause): RepairCause => {
    const isOnMain =
      (c.landed ?? []).length > 0 &&
      (c.landed ?? []).every(
        (sha: string): boolean =>
          HEX_SHA.test(sha) &&
          io.gitOk(["merge-base", "--is-ancestor", sha, mainTip])
      );
    return c.status === "fixed" && !isOnMain
      ? { ...c, failed: c.failed + 1, status: "unfixed" }
      : c;
  });

/** Ends a reported round: checks its fixes against main, then rechecks main once or starts the next round. */
const endRound = async (
  io: Io,
  state: PromotionState,
  repair: Repair & { reported: RepairReport },
  mainTip: string
): Promise<PromotionState> => {
  if (repair.reported.outcome === "retry") {
    const ended: Repair = {
      ...repair,
      claimedAt: undefined,
      claimedBy: undefined,
      reported: undefined,
      rounds: repair.rounds + 1,
    };
    if (ended.rounds >= MAX_ROUNDS) {
      return nextRound(io, state, ended, "flake retry hit round limit");
    }
    const nextState = await save(io, {
      ...state,
      flakeRetriedFor: state.candidate,
      note: "flake retry; full proof due",
      phase: "approval",
      recheck: undefined,
      repair: ended,
      run: undefined,
    });
    await io.log(
      `flake retry ${JSON.stringify({
        batch: repair.batch,
        by: repair.reported.by,
        candidate: state.candidate,
        round: ended.rounds,
      })}`
    );
    if (state.note?.includes(RUN_STILL_RUNNING) === true) {
      cancelRun(io, state.run);
    }
    return nextState;
  }
  const causes = checkLandedFixes(io, repair.causes, mainTip);
  const ended: Repair = {
    ...repair,
    causes,
    claimedAt: undefined,
    claimedBy: undefined,
    reported: undefined,
    rounds: repair.rounds + 1,
  };
  if (repair.reported.outcome === "escalate") {
    if (state.note?.includes(RUN_STILL_RUNNING) === true) {
      cancelRun(io, state.run);
    }
    const unfixed = causes
      .filter((c: RepairCause): boolean => c.status === "unfixed")
      .map((c: RepairCause): string => c.id);
    return escalate(
      io,
      { ...state, repair: ended },
      `coordinator escalated unrepairable failure on pinned snapshot (${unfixed.join(", ") || "no unfixed cause"})`
    );
  }
  const hasMissingFix = causes.some(
    (cause: RepairCause, index: number): boolean =>
      cause.status === "unfixed" && repair.causes[index]?.status === "fixed"
  );
  // The batch's own snapshot: the picks of every round are rebuilt on it (a fallback round re-pins to main).
  const pinned = state.pinned ?? state.candidate;
  const recheck = firstFixedSnapshot(io, causes, pinned, mainTip);
  if (
    repair.reported.outcome === "repaired" &&
    !hasMissingFix &&
    recheck !== undefined
  ) {
    if (state.note?.includes(RUN_STILL_RUNNING) === true) {
      cancelRun(io, state.run);
    }
    if (
      causes.some((c: RepairCause): boolean => c.failed >= MAX_REPAIR_ATTEMPTS)
    ) {
      return nextRound(io, state, ended, "a cause failed twice");
    }
    return save(io, {
      ...state,
      pinned,
      recheck,
      run: undefined,
      note: "combined recheck due",
      phase: "idle",
      repair: ended,
    });
  }
  if (hasMissingFix) {
    return nextRound(io, state, ended, "a required fix is missing from main");
  }
  return nextRound(
    io,
    state,
    ended,
    repair.reported.outcome === "repaired"
      ? "reported repaired but no fix reached main"
      : "the coordinator could not repair it"
  );
};

/** One step while repairing. Main's movement is ignored here: only the coordinator's report ends a round. */
const stepRepair = (
  io: Io,
  state: PromotionState,
  mainTip: string
): Promise<PromotionState> => {
  const { repair } = state;
  if (repair === undefined) {
    return save(io, { ...state, phase: "idle" });
  }
  if (repair.reported !== undefined) {
    return endRound(
      io,
      state,
      { ...repair, reported: repair.reported },
      mainTip
    );
  }
  const isUnclaimed =
    repair.claimedBy === undefined && io.now() - repair.launchedAt >= CLAIM_MS;
  const isSilent =
    repair.claimedBy !== undefined &&
    io.now() - (repair.claimedAt ?? repair.launchedAt) >= REPORT_MS;
  if (isUnclaimed || isSilent) {
    return repair.launches >= MAX_LAUNCHES
      ? escalate(
          io,
          state,
          `no coordinator ${isSilent ? "reported" : "claimed"} batch ${shortOf(repair.batch)} after ${repair.launches} launches`
        )
      : launchCoordinator(io, state, repair);
  }
  return Promise.resolve(state);
};

const repairingStateOf = async (
  common: string,
  batch: string
): Promise<PromotionState & { repair: Repair }> => {
  const state = await readState(common);
  if (state.phase !== "repairing" || state.repair?.batch !== batch) {
    throw new Error(
      `No repair is open for batch ${batch.slice(0, SHORT_SHA)} (phase ${state.phase})`
    );
  }
  return { ...state, repair: state.repair };
};

/** A coordinator claims its batch; a second coordinator (a duplicate or lost launch) is refused and stops. */
const claimRepair = async (
  common: string,
  batch: string,
  claimant: string,
  now: number = clock().getTime()
): Promise<void> => {
  const state = await repairingStateOf(common, batch);
  if (claimant === "") {
    throw new Error("Usage: claim <batch sha> <thread id>");
  }
  if (
    state.repair.claimedBy !== undefined &&
    state.repair.claimedBy !== claimant
  ) {
    throw new Error(
      `Batch ${batch.slice(0, SHORT_SHA)} is already claimed by ${state.repair.claimedBy}: stop`
    );
  }
  if (state.repair.claimedBy === claimant) {
    return;
  }
  await writeState(
    common,
    {
      ...state,
      repair: { ...state.repair, claimedAt: now, claimedBy: claimant },
    },
    now
  );
};

const REPORTED_CAUSES = z.array(
  z
    .object({
      hunks: z
        .record(
          z.string().refine(isValidHunkPickPath, "invalid hunk pick path"),
          z
            .array(
              z
                .number()
                .int()
                .positive()
                .refine(Number.isSafeInteger, "unsafe hunk index")
            )
            .min(1)
        )
        .refine(
          (map: Record<string, number[]>): boolean =>
            Object.keys(map).length > 0,
          "hunks must not be empty"
        )
        .optional(),
      id: z.string().min(1),
      landed: z.array(z.string()).optional(),
      paths: z
        .array(z.string().refine(isValidPickPath, "invalid repo-relative path"))
        .min(1)
        .optional(),
      replace: z.boolean().optional(),
      status: z.enum(["fixed", "unfixed"]),
      workers: z.array(z.string()).optional(),
    })
    .refine((cause): boolean => {
      if (cause.paths === undefined || cause.hunks === undefined) {
        return true;
      }
      const pathSet = new Set(cause.paths);
      return Object.keys(cause.hunks).every(
        (p: string): boolean => !pathSet.has(p)
      );
    }, "paths and hunks must be disjoint on the same cause")
);

const mergeLanded = (
  prior: string[] | undefined,
  reported: string[] | undefined
): string[] | undefined => {
  if (prior === undefined || prior.length === 0) {
    return reported;
  }
  if (reported === undefined || reported.length === 0) {
    return prior;
  }
  const merged = [...prior];
  for (const sha of reported) {
    if (
      !merged.some((existing: string): boolean => shaMatches(existing, sha))
    ) {
      merged.push(sha);
    }
  }
  return merged;
};

/**
 * Merges a round's reported causes: a cause reported again after being fixed recurred, so that fix failed.
 * Unscoped follow-up fixes under an existing fixed cause keep prior landed commits unless `replace: true` is set;
 * pick-conflict replacements (`prior.status === "unfixed"`) and scoped (`paths`/`hunks`) reports also replace `landed`.
 */
const mergeCauses = (
  known: RepairCause[],
  reported: z.infer<typeof REPORTED_CAUSES>
): RepairCause[] => {
  const causes = [...known];
  for (const cause of reported) {
    const { replace, ...stored } = cause;
    const at = causes.findIndex((c: RepairCause): boolean => c.id === cause.id);
    const prior = at === -1 ? undefined : causes[at];
    const failed =
      (prior?.failed ?? 0) +
      (prior?.status === "fixed" ? 1 : 0) +
      (cause.status === "unfixed" ? 1 : 0);
    const shouldPreserveLanded =
      replace !== true &&
      prior?.status === "fixed" &&
      cause.status === "fixed" &&
      prior.paths === undefined &&
      prior.hunks === undefined &&
      cause.paths === undefined &&
      cause.hunks === undefined;
    const landed = shouldPreserveLanded
      ? mergeLanded(prior.landed, cause.landed)
      : cause.landed;
    const next: RepairCause = {
      ...stored,
      attempts: (prior?.attempts ?? 0) + 1,
      failed,
      ...(landed === undefined ? {} : { landed }),
    };
    if (at === -1) {
      causes.push(next);
    } else {
      causes[at] = next;
    }
  }
  return causes;
};

const FETCH_TIMEOUT_MS = 20_000;
const MAIN_REF = "refs/remotes/origin/main";

const gitInCommon = (
  common: string,
  args: string[]
): { code: number; stderr: string; stdout: string } =>
  commandOf(["git", "--git-dir", common, ...args]);

const commitShaOf = (common: string, ref: string): string | undefined => {
  if (!HEX_SHA.test(ref)) {
    return undefined;
  }
  const res = gitInCommon(common, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${ref}^{commit}`,
  ]);
  return res.code === 0 ? res.stdout.trim() : undefined;
};

const isAncestorInCommon = (
  common: string,
  ancestor: string,
  descendant: string
): boolean =>
  gitInCommon(common, ["merge-base", "--is-ancestor", ancestor, descendant])
    .code === 0;

/**
 * Classifies a landed commit against the failed candidate using Git ancestry (immune to clock skew and same-second
 * commits). Only strict descendants of the candidate landed after it was cut.
 */
const landedCommitOf = (
  common: string,
  candidateCommit: string | undefined,
  sha: string
): LoggedLandedCommit => {
  const landedCommit = commitShaOf(common, sha);
  if (candidateCommit === undefined || landedCommit === undefined) {
    return { isAfterCandidate: false, relation: "unknown", sha };
  }
  if (landedCommit === candidateCommit) {
    return { isAfterCandidate: false, relation: "at", sha };
  }
  if (isAncestorInCommon(common, candidateCommit, landedCommit)) {
    return { isAfterCandidate: true, relation: "after", sha };
  }
  if (isAncestorInCommon(common, landedCommit, candidateCommit)) {
    return { isAfterCandidate: false, relation: "before", sha };
  }
  return { isAfterCandidate: false, relation: "diverged", sha };
};

/** Bounded: a stalled or offline fetch must never hold the promoter's lock; the caller judges what it then sees. */
const fetchMainInCommon = (common: string): void => {
  execSyncResult(
    [
      "git",
      "--git-dir",
      common,
      "fetch",
      "--quiet",
      "origin",
      "+refs/heads/main:refs/remotes/origin/main",
    ],
    { timeout: FETCH_TIMEOUT_MS }
  );
};

const ensureReportedCommitsFetched = (
  common: string,
  candidate: string,
  causes: z.infer<typeof REPORTED_CAUSES>
): void => {
  const refs = [
    candidate,
    ...causes.flatMap((cause): string[] => cause.landed ?? []),
  ];
  const hasMissing = refs.some(
    (ref: string): boolean =>
      HEX_SHA.test(ref) && commitShaOf(common, ref) === undefined
  );
  if (hasMissing) {
    // A fix just squashed onto origin/main may not be in common's object store yet (the sha then logs as `unknown`).
    fetchMainInCommon(common);
  }
};

/** Each fixed cause's landed commits that main does not hold, as `cause: sha`: what `endRound` would count failed. */
const fixesNotOnMainOf = (
  common: string,
  causes: z.infer<typeof REPORTED_CAUSES>
): string[] =>
  causes.flatMap((cause): string[] => {
    if (cause.status !== "fixed") {
      return [];
    }
    const landed = cause.landed ?? [];
    if (landed.length === 0) {
      return [`${cause.id}: no landed commit`];
    }
    return landed
      .filter(
        (sha: string): boolean =>
          commitShaOf(common, sha) === undefined ||
          !isAncestorInCommon(common, sha, MAIN_REF)
      )
      .map((sha: string): string => `${cause.id}: ${sha}`);
  });

/**
 * Refuses a report whose fixed cause names a commit main does not hold (a mistyped sha, a fix not landed yet), before
 * anything is written: the coordinator corrects it at once instead of the round ending with that cause counted failed.
 */
const refuseFixesNotOnMain = (
  common: string,
  causes: z.infer<typeof REPORTED_CAUSES>
): void => {
  if (fixesNotOnMainOf(common, causes).length === 0) {
    return;
  }
  fetchMainInCommon(common);
  const missing = fixesNotOnMainOf(common, causes);
  if (missing.length > 0) {
    throw new Error(
      `Not on main, so not a fix: ${missing.join(", ")}. Report each landed commit's sha from git rev-parse, or the cause as unfixed`
    );
  }
};

const appendLogLines = async (
  log: (line: string) => Promise<void>,
  lines: string[]
): Promise<void> => {
  const [first, ...rest] = lines;
  if (first === undefined) {
    return;
  }
  await log(first);
  await appendLogLines(log, rest);
};

/** Appends a concise round summary to the batch's repair-history.md so later rounds inherit prior reasoning. */
const appendRepairHistory = async (
  common: string,
  state: PromotionState & { repair: Repair },
  report: {
    causes: z.infer<typeof REPORTED_CAUSES>;
    outcome: RepairOutcome;
  }
): Promise<void> => {
  await mkdir(join(evidenceDirOf(common), `${state.repair.batch}-repair`), {
    recursive: true,
  });
  const causes = report.causes
    .map((cause): string => {
      const shas = (cause.landed ?? []).map(shortOf).join(",");
      return `${cause.id}(${cause.status}${shas === "" ? "" : `:${shas}`})`;
    })
    .join(", ");
  await appendFile(
    repairHistoryPathOf(common, state.repair.batch),
    `- Round ${state.repair.rounds + 1} · candidate ${shortOf(state.candidate ?? state.repair.batch)} · ${report.outcome} · ${causes || "no causes"}\n`
  );
};

/** Appends one append-only promotion log line per reported cause, kept after promotion clears state.repair. */
const logReportedCauses = (
  common: string,
  state: PromotionState & { repair: Repair },
  report: {
    by: string;
    causes: z.infer<typeof REPORTED_CAUSES>;
    outcome: RepairOutcome;
  }
): Promise<void> => {
  const candidate = state.candidate ?? state.repair.batch;
  ensureReportedCommitsFetched(common, candidate, report.causes);
  const candidateCommit = commitShaOf(common, candidate);
  const lines = report.causes.map((cause): string => {
    const entry: RepairCauseLogEntry = {
      batch: state.repair.batch,
      by: report.by,
      candidate,
      id: cause.id,
      landed: (cause.landed ?? []).map((sha: string): LoggedLandedCommit =>
        landedCommitOf(common, candidateCommit, sha)
      ),
      outcome: report.outcome,
      round: state.repair.rounds + 1,
      status: cause.status,
      workers: cause.workers ?? [],
    };
    return `${REPAIR_CAUSE_PREFIX}${JSON.stringify(entry)}`;
  });
  return appendLogLines(loggerOf(common), lines);
};

/** The claimed coordinator reports its round once; an identical repeat (a lost response) is a no-op. */
const reportRepair = async (
  common: string,
  report: { batch: string; by: string; causes: string; outcome: string }
): Promise<void> => {
  const state = await repairingStateOf(common, report.batch);
  if (
    state.repair.claimedBy === undefined ||
    state.repair.claimedBy !== report.by
  ) {
    throw new Error(
      `Only the coordinator that claimed batch ${report.batch.slice(0, SHORT_SHA)} reports it`
    );
  }
  if (
    report.outcome !== "repaired" &&
    report.outcome !== "unrepaired" &&
    report.outcome !== "retry" &&
    report.outcome !== "escalate"
  ) {
    throw new Error(
      "Usage: report <batch sha> <thread id> repaired|unrepaired|retry|escalate '<causes json>'"
    );
  }
  const parsed = REPORTED_CAUSES.safeParse(JSON.parse(report.causes));
  if (!parsed.success) {
    throw new Error(
      'Causes must be [{"id","status":"fixed|unfixed","landed"?,"workers"?}]'
    );
  }
  const ids = parsed.data.map((cause): string => cause.id);
  const duplicates = [
    ...new Set(ids.filter((id, index): boolean => ids.indexOf(id) !== index)),
  ];
  if (duplicates.length > 0) {
    throw new Error(
      `Duplicate cause id(s) in report: ${duplicates.join(", ")}`
    );
  }
  if (
    report.outcome === "escalate" &&
    !parsed.data.some((cause): boolean => cause.status === "unfixed")
  ) {
    throw new Error(
      "Escalation requires at least one unfixed cause explaining what cannot be repaired on the pinned snapshot"
    );
  }
  const digest = sha256Hex(`${report.outcome}\n${JSON.stringify(parsed.data)}`);
  if (state.repair.reported !== undefined) {
    if (state.repair.reported.digest === digest) {
      return;
    }
    throw new Error("This round is already reported");
  }
  if (report.outcome === "retry") {
    if (state.candidate === undefined) {
      throw new Error("Cannot retry without an active candidate");
    }
    if (state.flakeRetriedFor === state.candidate) {
      throw new Error(
        `Flake retry already used for candidate ${shortOf(state.candidate)}`
      );
    }
    const exhausted = exhaustedOf(state.repair);
    const blocked = parsed.data
      .map((cause): string => cause.id)
      .filter((id: string): boolean => exhausted.includes(id));
    if (blocked.length > 0) {
      throw new Error(`Cannot retry exhausted cause(s): ${blocked.join(", ")}`);
    }
  } else {
    refuseFixesNotOnMain(common, parsed.data);
  }
  await writeState(
    common,
    {
      ...state,
      repair: {
        ...state.repair,
        causes:
          report.outcome === "retry"
            ? state.repair.causes
            : mergeCauses(state.repair.causes, parsed.data),
        reported: { by: report.by, digest, outcome: report.outcome },
      },
    },
    clock().getTime()
  );
  // Best-effort: the report is already written; a logging failure never fails or blocks it.
  try {
    await logReportedCauses(common, state, {
      by: report.by,
      causes: parsed.data,
      outcome: report.outcome,
    });
  } catch (error) {
    process.stderr.write(`repair cause log skipped: ${String(error)}\n`);
  }
  try {
    await appendRepairHistory(common, state, {
      causes: parsed.data,
      outcome: report.outcome,
    });
  } catch (error) {
    process.stderr.write(`repair history skipped: ${String(error)}\n`);
  }
};

export type { FailureKind };
export {
  claimRepair,
  deleteBranch,
  escalate,
  failCandidate,
  failPickConflict,
  REPAIR_CAUSE_PREFIX,
  RUN_STILL_RUNNING,
  reportRepair,
  stepRepair,
};
