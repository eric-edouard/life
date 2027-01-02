// The promoter's persisted state: one JSON file in the Git common directory, replaced atomically. Shared by the
// promoter's steps and the repair coordinator's claim and report commands.
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { Io } from "./promotion-io";

const SHORT_SHA = 12;
const JSON_INDENT = 2;

type Phase =
  | "idle"
  | "approval"
  | "hosted"
  | "local"
  | "publishing"
  | "repairing"
  | "escalated";

/** One root cause a repair coordinator named, and what its attempts achieved. */
interface RepairCause {
  /** Rounds that worked on it. */
  attempts: number;
  /** Unsuccessful attempts: reported unfixed, a fix that never reached main, or reported fixed and then recurring. */
  failed: number;
  id: string;
  /** The main commits (reviewed landings) that addressed it. */
  landed?: string[];
  /** Optional repo-relative file paths to pick from `landed` when a main commit also touches post-batch files. */
  paths?: string[];
  /** Optional 1-indexed `--unified=0` hunk numbers per repo-relative file path when a file bundles post-batch edits. */
  hunks?: Record<string, number[]>;
  status: "fixed" | "unfixed";
  /** The workers (thread ids) the coordinator dispatched for it. */
  workers?: string[];
}

type RepairOutcome = "escalate" | "repaired" | "retry" | "unrepaired";

/** A coordinator's report for its round, recorded once: a repeated identical report changes nothing. */
interface RepairReport {
  by: string;
  digest: string;
  outcome: RepairOutcome;
}

interface LaunchTrack {
  launchedAt: number;
  /** Launches of the current attempt (lost, failed or silent launches retry, bounded). */
  launches: number;
}

/** The repair of one failed batch: persisted, so restarts and main's movement never duplicate or reset it. */
interface Repair extends LaunchTrack {
  /** The original failed candidate identifies this repair across rechecks and emergency folds. */
  batch: string;
  causes: RepairCause[];
  claimedAt?: number;
  /** The coordinator's thread, recorded by its own claim; a second claim for the same round is refused. */
  claimedBy?: string;
  /** Local, private evidence for the coordinator: failure summary, logs, changed files, autofix patch. */
  evidence: string;
  /** Set by the coordinator's report; the next step checks its fixes on main and rechecks or starts another round. */
  reported?: RepairReport;
  /** Coordinator rounds completed for this batch. */
  rounds: number;
}

/** The independent approval requested for a candidate that changes the verifier; only the token's hash is kept. */
interface Approval extends LaunchTrack {
  candidate: string;
  prior?: string;
  thread?: string;
  /** sha256 of the receipt (itself sha256 of the one-time token): neither the token nor its receipt is derivable. */
  tokenHash: string;
}

/** Hosted workflow run tracking for the active candidate. */
interface HostedRun {
  /** Infrastructure failures of the current candidate (never a repair attempt, never a model call). */
  infra?: number;
  localRetried?: boolean;
  /** The newest hosted run already on the branch before this dispatch: the dispatch's own run is newer. */
  priorRun?: number;
  /** Failed promotion pushes while production stayed at the base (infrastructure, bounded). */
  publishRetries?: number;
  /** Reruns of this run's never-started jobs. */
  reruns?: number;
  run?: number;
  /** The own Mac was asked for this candidate's Swift checks, which GitHub never started (promotion-swift.ts). */
  swift?: { candidate: string; requestedAt: number };
  /** When GitHub first failed to answer for the dispatched run or its jobs (bounded, then infrastructure). */
  unreadableSince?: number;
}

interface PromotionState extends HostedRun {
  approval?: Approval;
  /** Last consumed verifier receipt, independent of hosted success. */
  approved?: { base: string; candidate: string; tokenHash: string };
  /** The candidate whose failure already got a deterministic autofix: its lineage goes to a coordinator next. */
  autofixedFrom?: string;
  base?: string;
  branch?: string;
  candidate?: string;
  /** The promoter's evidence file for the candidate, once its hosted run and local checks passed. */
  evidence?: string;
  /** Exact candidate SHA that already consumed its single coordinator flake retry. */
  flakeRetriedFor?: string;
  /** The version production had when this candidate was picked. */
  fromVersion?: string;
  lastGreen?: string;
  lastPromoted?: { at: string; base: string; head: string; run: number };
  lastStart?: number;
  note?: string;
  phase: Phase;
  /**
   * A repaired batch's own snapshot: the main commit its picked candidate is built on (C, before its fixes). Each round
   * rebuilds the picks from it; `candidate` keeps the patched commit, persisted because commit-tree is not repeatable.
   */
  pinned?: string;
  /** Exact main snapshot awaiting version selection and approval after a repair. */
  recheck?: string;
  repair?: Repair;
  title?: string;
  /** When a publication write first stayed uncertain, and whether the owner was mailed about it. */
  uncertain?: { isMailed: boolean; key: string; since: number };
  /** An escalation mail the mail command has not accepted yet: retried on every step until it is. */
  unsentMail?: { subject: string; text: string };
  updatedAt?: string;
  /** The patch version this candidate promotes as, and its run's title ("Promote v0.9.1 · 12 changes"). */
  version?: string;
}

/**
 * The command an agent runs to answer this promoter: promote.sh (its lock), pointed at the code that issued the
 * request, so a bootstrap run from a reviewed checkout is answered by that same code, not production's older copy.
 */
const promoterCommandOf = (subcommand: string): string =>
  `LIFE_PROMOTION_ROOT=${join(import.meta.dir, "../..")} tools/promote.sh ${subcommand}`;

const shortOf = (sha: string | undefined): string | undefined =>
  sha?.slice(0, SHORT_SHA);
const statePathOf = (common: string): string =>
  join(common, "life-promotion.json");
const evidenceDirOf = (common: string): string =>
  join(common, "life-promotion");

const PhaseSchema = z.enum([
  "idle",
  "approval",
  "hosted",
  "local",
  "publishing",
  "repairing",
  "escalated",
]);

const RepairCauseSchema = z.object({
  attempts: z.number(),
  failed: z.number(),
  hunks: z.record(z.string(), z.array(z.number())).optional(),
  id: z.string(),
  landed: z.array(z.string()).optional(),
  paths: z.array(z.string()).optional(),
  status: z.enum(["fixed", "unfixed"]),
  workers: z.array(z.string()).optional(),
});

const PromotionStateSchema = z.object({
  approval: z
    .object({
      candidate: z.string(),
      launchedAt: z.number(),
      launches: z.number(),
      prior: z.string().optional(),
      thread: z.string().optional(),
      tokenHash: z.string(),
    })
    .optional(),
  approved: z
    .object({
      base: z.string(),
      candidate: z.string(),
      tokenHash: z.string(),
    })
    .optional(),
  autofixedFrom: z.string().optional(),
  base: z.string().optional(),
  branch: z.string().optional(),
  candidate: z.string().optional(),
  evidence: z.string().optional(),
  flakeRetriedFor: z.string().optional(),
  fromVersion: z.string().optional(),
  infra: z.number().optional(),
  lastGreen: z.string().optional(),
  lastPromoted: z
    .object({
      at: z.string(),
      base: z.string(),
      head: z.string(),
      run: z.number(),
    })
    .optional(),
  lastStart: z.number().optional(),
  localRetried: z.boolean().optional(),
  note: z.string().optional(),
  phase: PhaseSchema,
  pinned: z.string().optional(),
  priorRun: z.number().optional(),
  publishRetries: z.number().optional(),
  recheck: z.string().optional(),
  repair: z
    .object({
      batch: z.string(),
      causes: z.array(RepairCauseSchema),
      claimedAt: z.number().optional(),
      claimedBy: z.string().optional(),
      evidence: z.string(),
      launchedAt: z.number(),
      launches: z.number(),
      reported: z
        .object({
          by: z.string(),
          digest: z.string(),
          outcome: z.enum(["escalate", "repaired", "retry", "unrepaired"]),
        })
        .optional(),
      rounds: z.number(),
    })
    .optional(),
  reruns: z.number().optional(),
  run: z.number().optional(),
  swift: z
    .object({ candidate: z.string(), requestedAt: z.number() })
    .optional(),
  title: z.string().optional(),
  uncertain: z
    .object({ isMailed: z.boolean(), key: z.string(), since: z.number() })
    .optional(),
  unreadableSince: z.number().optional(),
  unsentMail: z.object({ subject: z.string(), text: z.string() }).optional(),
  updatedAt: z.string().optional(),
  version: z.string().optional(),
});

const readState = async (common: string): Promise<PromotionState> => {
  const file = Bun.file(statePathOf(common));
  if (!(await file.exists())) {
    return { phase: "idle" };
  }
  return PromotionStateSchema.parse(JSON.parse(await file.text()));
};

const writeState = async (
  common: string,
  state: PromotionState,
  now: number
): Promise<PromotionState> => {
  const next = { ...state, updatedAt: new Date(now).toISOString() };
  const path = statePathOf(common);
  await writeFile(
    `${path}.tmp`,
    `${JSON.stringify(next, undefined, JSON_INDENT)}\n`
  );
  // Rename is atomic: a crash leaves the old or the new state, never half of one.
  await rename(`${path}.tmp`, path);
  return next;
};

const save = (io: Io, state: PromotionState): Promise<PromotionState> =>
  writeState(io.common, state, io.now());

export type {
  Approval,
  Phase,
  PromotionState,
  Repair,
  RepairCause,
  RepairOutcome,
  RepairReport,
};
export {
  evidenceDirOf,
  promoterCommandOf,
  readState,
  SHORT_SHA,
  save,
  shortOf,
  statePathOf,
  writeState,
};
