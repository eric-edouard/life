import type { AgentRole } from "../../core/names";
import type { AgentStatus, OpenedBy } from "../../records/registered-agent";

// Which matters registered agents hold, and which worker profile takes a matter (#2443, docs/tasks.md): the rules,
// pure, for the hand-out (`handOutOf`), Start, and the new matter check alike. Keyed directly by `matterId` (with
// legacy step-ref fallback until D1 removes step-ref callers). The facts come from the desk's store (host's
// `heldByAgents`, `standingAgents`), which memory cannot read.

/** How the desk ends an agent whose matter looks over (no longer running) on a model's reading: it holds nothing after. */
export const MATTER_OVER_OUTCOME = "its matter looks over";

/** One matter assignment hold, as a fact: bound directly by `matterId` (legacy `step` kept optional for D1 callers). */
export interface AgentHold {
  /** The agent's id (`agt_…`). */
  agent: string;
  closedAt: string | null;
  /** The matter this hold binds directly (`assignment.matter_id`). */
  matterId?: string | null;
  openedBy: OpenedBy;
  outcome: string | null;
  status: AgentStatus;
  /** Legacy step-ref anchor (for unmigrated rows and D1 callers before cleanup). */
  step?: string | null;
  whyNotStarted: string | null;
}

/** Whether `h` holds a matter whose newest step is at `newest`: open; closed, until the matter has a step newer than its close, unless it was closed because its matter looked over, or he asked for it and it never began. */
const isHolding = (h: AgentHold, newest: string) =>
  h.closedAt === null ||
  (h.outcome !== MATTER_OVER_OUTCOME &&
    (h.whyNotStarted === null || h.openedBy === "desk") &&
    newest <= h.closedAt);

/**
 * The test of "an agent holds this matter", over `holds`: the first hold that holds it, or undefined. Keyed directly
 * by `matterId` (`v.id`), falling back to legacy step anchors only when no direct `matterId` hold matches. Pure.
 */
export function isHeldOf(holds: readonly AgentHold[]) {
  const byMatter = Map.groupBy(
    holds.filter((h): h is AgentHold & { matterId: string } =>
      Boolean(h.matterId)
    ),
    (h) => h.matterId
  );
  const byStep = Map.groupBy(
    holds.filter((h): h is AgentHold & { step: string } => Boolean(h.step)),
    (h) => h.step
  );
  return (v: {
    id?: string;
    steps: readonly { at: string; ref: string }[];
  }): AgentHold | undefined => {
    const newest = v.steps.at(-1)?.at ?? "";
    const direct = v.id
      ? (byMatter.get(v.id) ?? []).find((h) => isHolding(h, newest))
      : undefined;
    if (direct) {
      return direct;
    }
    return v.steps
      .flatMap((s) => byStep.get(s.ref) ?? [])
      .find((h) => isHolding(h, newest));
  };
}

/** An active registered agent runtime profile that can take matters (no project ownership, no Personal-agent requirement). */
export interface StandingAgent {
  /** Whether this runtime profile can run coding steps in a repo worktree (default true). */
  canCode?: boolean;
  id: string;
  name: string | null;
  /** Legacy column (ignored for ownership routing; null for new runtime profiles). */
  project: string | null;
  role: AgentRole | null;
  runtime?: string;
}

/** What a matter step needs when selecting a registered agent runtime profile. */
export interface WorkerNeed {
  /** True when the step requires coding in a repo worktree. */
  needsCoding?: boolean;
  /** The owner's explicit per-matter registered agent pick (`agt_…`), if any: always wins while active. */
  ownerPick?: string;
}

/** Whether `a` is a worker profile (never the standing `main` or `caretaker` system roles). */
const isWorkerProfile = (a: Pick<StandingAgent, "role">) =>
  a.role !== "main" && a.role !== "caretaker";

/**
 * Capability-based worker selection over active registered agents (`standing`, oldest first):
 * 1. Owner's per-matter pick (`ownerPick`), if active.
 * 2. Coding step (`needsCoding`): first coding-capable registered agent (`canCode !== false`).
 * 3. Default registered agent: first active worker profile (works with zero Personal agent, including reply-owed
 *    matters).
 * Pure.
 */
export const selectWorkerOf =
  (standing: readonly StandingAgent[]) =>
  (need: WorkerNeed = {}): StandingAgent | undefined => {
    const workers = standing.filter(isWorkerProfile);
    if (need.ownerPick) {
      const picked = workers.find((a) => a.id === need.ownerPick);
      if (picked) {
        return picked;
      }
    }
    if (need.needsCoding) {
      const coder = workers.find((a) => a.canCode !== false);
      if (coder) {
        return coder;
      }
    }
    return workers[0];
  };

/**
 * Which registered agent profile takes a matter (`selectWorkerOf`): when `project` is given (a project with a repo from
 * `agentForMatterOf`), selects a coding-capable agent; otherwise selects the default registered agent (no project
 * ownership, no Personal-agent fallback). Owner's explicit `ownerPick` always wins. Pure.
 */
export const agentForOf =
  (standing: readonly StandingAgent[]) =>
  (project: string | undefined, ownerPick?: string) =>
    selectWorkerOf(standing)({
      needsCoding: Boolean(project),
      ownerPick,
    });
