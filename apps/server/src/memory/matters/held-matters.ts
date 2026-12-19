import type { AgentStatus } from "../../core/agent-lifecycle";
import type { AgentRole } from "../../core/agent-role";
import type { OpenedBy } from "../../records/registered-agent";

// Which matters registered agents hold, and which worker profile takes a matter (#2443, docs/tasks.md): the rules,
// pure, for automatic assignment (`nextMatterAssignmentsOf`), Start, and the new matter check alike. Keyed by `matterId` alone. The facts come from the agent service's store (host's
// `heldByAgents`, `standingAgents`), which memory cannot read.

/** How the agent service ends an agent whose matter looks over (no longer running) on a model's reading: it holds nothing after. */
export const MATTER_OVER_OUTCOME = "its matter looks over";

/** One matter assignment hold, as a fact: bound by `matterId`. */
export interface AgentHold {
  /** The agent's id (`agt_…`). */
  agent: string;
  closedAt: string | null;
  /** The matter this hold binds (`assignment.matter_id`). */
  matterId: string;
  openedBy: OpenedBy;
  outcome: string | null;
  status: AgentStatus;
  whyNotStarted: string | null;
}

/** Whether `h` holds a matter whose newest step is at `newest`: open; closed, until the matter has a step newer than its close, unless it was closed because its matter looked over, or he asked for it and it never began. */
const isHolding = (h: AgentHold, newest: string) =>
  h.closedAt === null ||
  (h.outcome !== MATTER_OVER_OUTCOME &&
    (h.whyNotStarted === null || h.openedBy === "agent_service") &&
    newest <= h.closedAt);

/** The test of "an agent holds this matter", over `holds`: the first hold of `v.id` that holds it, or undefined. Pure. */
export function isHeldOf(holds: readonly AgentHold[]) {
  const byMatter = Map.groupBy(holds, (h) => h.matterId);
  return (v: {
    id?: string;
    steps: readonly { at: string }[];
  }): AgentHold | undefined => {
    const newest = v.steps.at(-1)?.at ?? "";
    return v.id
      ? (byMatter.get(v.id) ?? []).find((h) => isHolding(h, newest))
      : undefined;
  };
}

/** An active registered agent runtime profile that can take matters. */
export interface StandingAgent {
  /** Whether this runtime profile can run coding steps in a repo worktree (default true). */
  canCode?: boolean;
  id: string;
  name: string | null;
  role: AgentRole | null;
  runtime?: string;
}

/** What a matter step needs when selecting a registered agent runtime profile. */
export interface WorkerNeed {
  /** The instances the matter's scope lets see its work (`scopeRecipientsOf`), if it limits them: only a worker on one takes it. */
  allowed?: readonly string[];
  /** The most recent active worker that already worked on this matter (`agt_…`), if any: preferred within the matching capability pool. */
  lastWorker?: string;
  /** True when the step requires coding in a repo worktree. */
  needsCoding?: boolean;
  /** The owner's explicit per-matter registered agent pick (`agt_…`), if any: always wins while active. */
  ownerPick?: string;
  /** The instance his choice for the matter's scope names (`scopeSelectionOf`), if any: only a worker on it takes the matter. */
  runsOn?: string;
}

/** Whether `a` is a worker profile: it holds no standing role (`AgentRole`). */
const isWorkerProfile = (a: Pick<StandingAgent, "role">) => a.role === null;

/**
 * Capability-based worker selection over active registered agents (`standing`, oldest first):
 * 1. Owner's per-matter pick (`ownerPick`), if active.
 * 2. Of the workers its scope takes (`runsOn`, `allowed`), the matching capability pool (`needsCoding`: `canCode !== false`;
 *    else all of them): `lastWorker` if active in that pool.
 * 3. First worker in that pool (fallback: the first its scope takes); none when its scope takes none.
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
    const taken = workers.filter(
      (a) =>
        (need.runsOn === undefined || a.runtime === need.runsOn) &&
        (need.allowed === undefined || need.allowed.includes(a.runtime ?? ""))
    );
    const pool = need.needsCoding
      ? taken.filter((a) => a.canCode !== false)
      : taken;
    if (need.lastWorker) {
      const prev = pool.find((a) => a.id === need.lastWorker);
      if (prev) {
        return prev;
      }
    }
    return pool[0] ?? taken[0];
  };
