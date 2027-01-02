// Reported repair causes, main-branch landing verification, and repair history logging.
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import { z } from "zod";

import { execSyncResult } from "../shared/script-cli";
import { isValidHunkPickPath, isValidPickPath } from "./promotion-candidate";
import { commandOf, loggerOf } from "./promotion-io";
import type {
  PromotionState,
  Repair,
  RepairCause,
  RepairOutcome,
} from "./promotion-state";
import {
  evidenceDirOf,
  readState,
  SHORT_SHA,
  shortOf,
  writeState,
} from "./promotion-state";

export const HEX_SHA = /^[0-9a-f]{4,40}$/iu;
export const REPAIR_CAUSE_PREFIX = "repair cause ";
export const MAX_WORKERS = 8;
export const LOG_LIMIT = 200_000;

export type CandidateRelation =
  | "after"
  | "at"
  | "before"
  | "diverged"
  | "unknown";

export interface LoggedLandedCommit {
  isAfterCandidate: boolean;
  relation: CandidateRelation;
  sha: string;
}

export interface RepairCauseLogEntry {
  batch: string;
  by: string;
  candidate: string;
  id: string;
  landed: LoggedLandedCommit[];
  outcome: RepairOutcome;
  round: number;
  status: RepairCause["status"];
  workers: string[];
}

export const MAX_REPAIR_ATTEMPTS = 2;
export const exhaustedOf = (repair: Repair): string[] =>
  repair.causes
    .filter((c: RepairCause): boolean => c.attempts >= MAX_REPAIR_ATTEMPTS)
    .map((c: RepairCause): string => c.id);

export const repairHistoryPathOf = (common: string, batch: string): string =>
  join(evidenceDirOf(common), `${batch}-repair`, "repair-history.md");

export const repairingStateOf = async (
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

const shaMatches = (a: string, b: string): boolean => {
  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  return long.toLowerCase().startsWith(short.toLowerCase());
};

export const REPORTED_CAUSES = z.array(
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

export const mergeLanded = (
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
export const mergeCauses = (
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

export const FETCH_TIMEOUT_MS = 20_000;
export const MAIN_REF = "refs/remotes/origin/main";

export const gitInCommon = (
  common: string,
  args: string[]
): { code: number; stderr: string; stdout: string } =>
  commandOf(["git", "--git-dir", common, ...args]);

export const commitShaOf = (
  common: string,
  ref: string
): string | undefined => {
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

export const isAncestorInCommon = (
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
export const landedCommitOf = (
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
export const fetchMainInCommon = (common: string): void => {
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

export const ensureReportedCommitsFetched = (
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
export const fixesNotOnMainOf = (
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
export const refuseFixesNotOnMain = (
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

export const appendLogLines = async (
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
export const appendRepairHistory = async (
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
export const logReportedCauses = (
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
export const reportRepair = async (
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
