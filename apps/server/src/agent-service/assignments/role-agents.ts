import { runtimeOf } from "../../agent-service-reads/agent-selection-read";
import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  MAX_ACTIVE,
  openAssignmentsOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import {
  agentInRole,
  isFull,
  newestWorkerOn,
  ownAssignmentOf,
} from "../../agent-service-reads/assignment-reads";
import type { AgentRole } from "../../core/agent-role";
import { clock } from "../../core/clock";
import { newId } from "../../core/hash";
import { briefText } from "../../models/prompt-parts";
import type { PrePromptRefusal } from "../../wire/main-session-wire";
import {
  NO_AGENT_CHOICE,
  startBlockOf,
  startRefusalOf,
} from "../runtimes/runtime-for";
import type { AgentService } from "../store/agent-service-writes";
import {
  runAgentServiceTransaction,
  writing,
} from "../store/agent-service-writes";
import {
  addAssignment,
  insertAgent,
  setAgentRuntime,
} from "../store/agent-session-writes";
import { closeOpenAssignment } from "../store/assignment-store-writes";
import { openAssignment, register } from "./assignment-writes";

// The agent service's standing role (the main session): the one place its agent is found, or registered by the
// agent service itself from its start (`standUp`); one at most, never a second while one is active or stopped.

/** A worker's brief when the agent service registers one itself (`prompts/worker-brief.v2.md`): his words come in its events. */
export const readWorkerBrief = () => briefText("worker-brief.v2");

/** The agent of `role` that holds its work now: active or stopped; none once it ended. */
export function standingAgentOf(db: AgentService["db"], role: AgentRole) {
  const a = agentInRole(db, role);
  return a?.status === "active" || a?.status === "stopped" ? a : undefined;
}

/** Updates a standing `role` agent's runtime to follow `explicitRuntime` (or its default choice) when idle. */
export function followStandingRuntime(
  db: AgentService["db"],
  role: AgentRole,
  explicitRuntime?: string
): void {
  const standing = standingAgentOf(db, role);
  const runtime = explicitRuntime ?? runtimeOf({ role });
  if (
    standing !== undefined &&
    runtime !== undefined &&
    runtime !== "" &&
    standing.runtime !== runtime &&
    openTurn(db, standing.id) === null
  ) {
    writing(db, () => setAgentRuntime(db, standing.id, runtime));
  }
}

/**
 * Ensures a standing agent for `role` exists (creating it on `runtime` or its default choice) and optionally follows
 * that runtime when idle. Returns the standing row, or undefined when no runtime is available.
 */
export function ensureStandingAgent(
  db: AgentService["db"],
  role: AgentRole,
  {
    brief,
    followRuntime = false,
    runtime: explicitRuntime,
  }: {
    brief: string | (() => string);
    followRuntime?: boolean;
    runtime?: string;
  }
): AgentRow | undefined {
  const runtime = explicitRuntime ?? runtimeOf({ role });
  const standing = standingAgentOf(db, role);
  if (standing) {
    if (followRuntime) {
      followStandingRuntime(db, role, runtime);
      return standingAgentOf(db, role);
    }
    return standing;
  }
  if (runtime === undefined || runtime === "") {
    return undefined;
  }
  const text = typeof brief === "function" ? brief() : brief;
  writing(db, () => insertAgent(db, { brief: text, role, runtime }));
  return standingAgentOf(db, role);
}

/** Closes any orphaned open assignments left by an earlier crash on `agentId` when no turn is running. */
export function closeStaleRoleAssignments(
  db: AgentService["db"],
  agentId: string,
  outcome: string
): void {
  if (openTurn(db, agentId) !== null) {
    return;
  }
  const rows = openAssignmentsOf(db, agentId);
  if (rows.length === 0) {
    return;
  }
  writing(db, () => {
    for (const row of rows) {
      closeOpenAssignment(db, row.id, { outcome });
    }
  });
}

/**
 * Closes any stale open assignments on reserved role agent `agentId` (when idle) and opens a fresh ephemeral
 * `agent_service` assignment (`matter: null`) for a single reserved-role turn.
 */
export function openEphemeralRoleAssignment(
  db: AgentService["db"],
  agentId: string,
  { staleOutcome, waitReason }: { staleOutcome: string; waitReason: string }
): string {
  const id = newId("asg");
  writing(db, () => {
    closeStaleRoleAssignments(db, agentId, staleOutcome);
    addAssignment(db, {
      agentId,
      id,
      matter: null,
      openedAt: clock().toISOString(),
      openedBy: "agent_service",
      waitReason,
    });
  });
  return id;
}

/**
 * Registers `role`'s agent on `brief` when none stands, each tick (his word of 22 Nov 2026): with no assignment, so it runs
 * no turn until his words come (`roleAssignmentOf` opens one then). None while no agent choice is set, while its last
 * agent's first turn never began (what comes next for it tries again: `roleStartBlockOf`), or on a full agent service.
 */
export function standUp(
  agentService: AgentService,
  role: AgentRole,
  brief: string
) {
  const { db } = agentService;
  const runtime = runtimeOf({ role });
  db.transaction(() => {
    if (
      typeof runtime === "string" &&
      runtime !== "" &&
      !(
        standingAgentOf(db, role) ||
        (agentInRole(db, role)?.why_not_started ?? "") !== "" ||
        isFull(db)
      )
    ) {
      insertAgent(db, { brief, role, runtime });
    }
  })();
}

/**
 * Why no agent of `role` (or a new worker when `"worker"`) may be registered now, asked outside a transaction
 * (it asks the runtime): the last one's first turn never began (`why_not_started`) and nothing new came since it ended
 * (`newestAt`, read only then: the newest of what waits, or his newest word); or its selection can't run
 * (`startBlockOf`). None when a standing role already has an agent (nothing to register).
 */
export async function roleStartBlockOf(
  agentService: AgentService,
  role: AgentRole | "worker",
  newestAt: () => string
) {
  if (
    role !== "worker" &&
    standingAgentOf(agentService.db, role) !== undefined
  ) {
    return undefined;
  }
  const last =
    role === "worker"
      ? newestWorkerOn(agentService.db, readWorkerBrief())
      : agentInRole(agentService.db, role);
  const what = role === "worker" ? "the worker" : `the ${role} agent`;
  return (
    notStartedOf(last, newestAt, what) ??
    (await startBlockOf(agentService, role === "worker" ? {} : { role }))
  );
}

/** Why `what` (`last`, the newest of its kind) is not registered again: its first turn never began and nothing new came since it ended (`newestAt`). */
function notStartedOf(
  last: (AgentRow & Pick<AssignmentRow, "why_not_started">) | null,
  newestAt: () => string,
  what: string
) {
  return last?.status === "ended" &&
    (last.why_not_started ?? "") !== "" &&
    newestAt() <= (last.ended_at ?? "")
    ? `${what} did not start (${last.why_not_started}); what comes next tries again`
    : undefined;
}

function registerRoleAgent(
  agentService: AgentService,
  role: AgentRole | "worker",
  brief: string | undefined,
  runtime: string
): string {
  return register(
    agentService,
    role === "worker"
      ? { brief: brief ?? readWorkerBrief(), runtime }
      : { brief: brief ?? "", role, runtime }
  );
}

/**
 * Where work for `role` (or a new worker when `"worker"`) goes now (in the caller's transaction): for a standing role,
 * its agent's own open assignment, one opened for an active agent that holds
 * none, or a new agent registered on `brief`; for `"worker"`, always a new worker (never an older worker's pool).
 * `blocked` (from `roleStartBlockOf`) or a full agent service stops registration; a stopped role agent holds work back.
 */
export function roleAssignmentOf(
  agentService: AgentService,
  role: AgentRole | "worker",
  brief: string | undefined,
  blocked: string | undefined
): { assignment: string } | { why: string } {
  const { db } = agentService;
  const a = role === "worker" ? undefined : standingAgentOf(db, role);
  if (a && a.status === "stopped") {
    return { why: `the ${role} agent ${a.id} is stopped` };
  }
  const runtime = runtimeOf(role === "worker" ? {} : { role });
  if (!a) {
    if (typeof blocked === "string" && blocked !== "") {
      return { why: blocked };
    }
    if (typeof runtime !== "string" || runtime === "") {
      return { why: NO_AGENT_CHOICE };
    }
    if (isFull(db)) {
      return {
        why: `the agent service keeps ${MAX_ACTIVE} agents active at most`,
      };
    }
    const id = registerRoleAgent(agentService, role, brief, runtime);
    return {
      assignment:
        ownAssignmentOf(db, id) ??
        openAssignment(agentService, id, { openedBy: "owner" }),
    };
  }
  return {
    assignment:
      ownAssignmentOf(db, a.id) ??
      openAssignment(agentService, a.id, { openedBy: "owner" }),
  };
}

/** The agent of `role` and its own assignment, for his words now: registered on `brief` when none stands, else why there is none. Checks the runtime at most once and carries any classified refusal through. */
export async function standingPlaceOf(
  agentService: AgentService,
  role: AgentRole,
  brief: string
): Promise<
  | { a: AgentRow; isChecked?: true; s: AssignmentRow }
  | { isHis?: true; refusal?: PrePromptRefusal; why: string }
> {
  const { db } = agentService;
  const hadStanding = standingAgentOf(db, role) !== undefined;
  const notStarted = hadStanding
    ? undefined
    : notStartedOf(
        agentInRole(db, role),
        () => clock().toISOString(),
        `the ${role} agent`
      );
  const startRefusal =
    hadStanding || notStarted !== undefined
      ? undefined
      : await startRefusalOf(agentService, { role });
  const blocked = notStarted ?? startRefusal?.detail;
  const place = runAgentServiceTransaction(db, () =>
    roleAssignmentOf(agentService, role, brief, blocked)
  );
  if ("why" in place) {
    // His to fix (no choice set, or his pick's own block: signed out, removed): `isHis`, carrying the classified
    // refusal from the one check above. A first turn that never began (`notStartedOf`) is Life's own reason.
    if (place.why === NO_AGENT_CHOICE) {
      return { isHis: true, why: place.why };
    }
    if (startRefusal !== undefined && place.why === startRefusal.detail) {
      return {
        isHis: true,
        ...("refusal" in startRefusal ? { refusal: startRefusal.refusal } : {}),
        why: startRefusal.detail,
      };
    }
    return place;
  }
  const s = assignmentOf(db, place.assignment);
  if (s !== null) {
    const a = agentOf(db, s.agent_id);
    if (a !== null) {
      return hadStanding ? { a, s } : { a, isChecked: true, s };
    }
  }
  return { why: `the ${role} session is not registered` };
}
