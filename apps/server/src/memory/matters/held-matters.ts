import type { AgentStatus } from "../../core/agent-lifecycle";
import type { AgentRole } from "../../core/agent-role";
import type { OpenedBy } from "../../records/registered-agent";

// Which matters registered agents hold, and which worker profile takes a matter (#2443, docs/tasks.md): the rules,
// pure, for automatic assignment (`nextMatterAssignmentsOf`), and Start alike. Keyed by `matterId` alone. The facts come from the agent service's store (host's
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
    return typeof v.id === "string" && v.id !== ""
      ? (byMatter.get(v.id) ?? []).find((h) => isHolding(h, newest))
      : undefined;
  };
}

/** An active registered agent that can take matters. */
export interface StandingAgent {
  id: string;
  name: string | null;
  /** Open assignment count, used only when the active-agent cap is reached. */
  openAssignments?: number;
  /** Project id this worker owns across matters (`agent.project`), if any. */
  project?: string | null;
  role: AgentRole | null;
  runtime?: string;
}

/** What a matter needs when selecting its worker. */
export interface WorkerNeed {
  /** The instances the matter's scope lets see its work (`scopeRecipientsOf`), if it limits them: only a worker on one takes it. */
  allowed?: readonly string[];
  /** True when the agent service has reached `MAX_ACTIVE`: fall back to the least-loaded allowed worker instead of spawning. */
  atCap?: boolean;
  /** The agent service's default runtime (`runtimeOf({})`), used when spawning a new worker with no scope selection. */
  defaultRuntime?: string;
  /** The most recent worker that already worked on this matter (`agt_…`), if any: reused while active and allowed by scope. */
  lastWorker?: string;
  /** The owner's explicit per-matter registered agent pick (`agt_…`), if any: always wins while active. */
  ownerPick?: string;
  /** Project ids tagged on the matter: if exactly one has an active owner allowed by scope, that owner takes it. */
  projects?: readonly string[];
  /** The instance his choice for the matter's scope names (`scopeSelectionOf`), if any. */
  runsOn?: string;
}

/** The result of choosing a worker for a matter. */
export type WorkerChoice =
  | { agent: StandingAgent; kind: "existing" }
  | { kind: "new"; runtime: string }
  | { kind: "none"; reason: "cap_reached" | "no_runtime" | "scope_refused" };

/** Whether `a` is a worker profile: it holds no standing role (`AgentRole`). */
const isWorkerProfile = (a: Pick<StandingAgent, "role">) => a.role === null;

/**
 * Unified worker selection over active registered agents (`standing`, oldest first):
 * 1. Owner's per-matter pick (`ownerPick`), if active.
 * 2. Matter's last worker (`lastWorker`), if active, allowed by its scope (`runsOn`, `allowed`) and not the owner of a project the matter left.
 * 3. Matter's project owner, if the matter is tagged with exactly one actively owned project and its scope allows that owner.
 * 4. Otherwise, a new worker on the scope's runtime (`runsOn ?? defaultRuntime`), subject to `allowed` and `atCap`.
 *    Whenever a new worker cannot be made (cap reached, no runtime chosen, or scope refuses that runtime),
 *    the scope-allowed worker of no project with the fewest open assignments takes it instead; only when none exists is the answer `none`.
 * Pure.
 */
export const selectWorkerOf =
  (standing: readonly StandingAgent[]) =>
  (need: WorkerNeed = {}): WorkerChoice => {
    const workers = standing.filter(isWorkerProfile);
    if (need.ownerPick !== undefined && need.ownerPick !== "") {
      const picked = workers.find((a) => a.id === need.ownerPick);
      if (picked) {
        return { agent: picked, kind: "existing" };
      }
    }
    const isScopeTaken = (a: StandingAgent) =>
      (need.runsOn === undefined || a.runtime === need.runsOn) &&
      (need.allowed === undefined || need.allowed.includes(a.runtime ?? ""));
    const taken = workers.filter(isScopeTaken);
    const projectSet = new Set(need.projects);
    if (need.lastWorker !== undefined && need.lastWorker !== "") {
      const prev = taken.find((a) => a.id === need.lastWorker);
      // A matter that moved to another project leaves its old project's owner.
      const isAnotherProjects =
        projectSet.size > 0 &&
        prev?.project !== undefined &&
        prev.project !== null &&
        !projectSet.has(prev.project);
      if (prev && !isAnotherProjects) {
        return { agent: prev, kind: "existing" };
      }
    }
    if (projectSet.size > 0) {
      const owners = workers.filter(
        (a) =>
          a.project !== undefined &&
          a.project !== null &&
          projectSet.has(a.project)
      );
      const single = owners.length === 1 ? owners[0] : undefined;
      if (single !== undefined && isScopeTaken(single)) {
        return { agent: single, kind: "existing" };
      }
    }
    const runtime = need.runsOn ?? need.defaultRuntime;
    const isScopeRefused =
      (need.allowed !== undefined && need.allowed.length === 0) ||
      (runtime !== undefined &&
        runtime !== "" &&
        need.allowed !== undefined &&
        !need.allowed.includes(runtime));
    if (
      !isScopeRefused &&
      need.atCap !== true &&
      runtime !== undefined &&
      runtime !== ""
    ) {
      return { kind: "new", runtime };
    }
    // A project's owner never takes another project's matter, however idle.
    let best: StandingAgent | undefined;
    for (const a of taken) {
      if (
        (a.project === undefined || a.project === null) &&
        (best === undefined ||
          (a.openAssignments ?? 0) < (best.openAssignments ?? 0))
      ) {
        best = a;
      }
    }
    if (best !== undefined) {
      return { agent: best, kind: "existing" };
    }
    return {
      kind: "none",
      reason: isScopeRefused
        ? "scope_refused"
        : need.atCap === true
          ? "cap_reached"
          : "no_runtime",
    };
  };
