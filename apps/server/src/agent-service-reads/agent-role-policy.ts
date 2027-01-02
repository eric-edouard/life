import { AgentRole } from "../core/agent-role";

/**
 * Exhaustive policy for every standing `AgentRole`: one source of truth shared by reads, store writes,
 * turns, moves, spending stop, session building and tool servers. Adding an `AgentRole` requires one row here.
 */
export interface AgentRolePolicy {
  /** Whether the spending stop never interrupts this role's turns (it cannot submit a spending-stop card). */
  bypassSpendingStop: boolean;
  /** Fixed read-only turn power, regardless of who opened its assignment; omitted when power follows assignment/grant. */
  fixedPower?: "reads";
  /** Whether `change_registered_agent` may steer this role. */
  isSteerable: boolean;
  /** Role-specific nudge text when a turn ends without settling; undefined uses the standard worker nudge. */
  nudgeText?: string;
  /** Whether `endWhenIdle` leaves this standing role active after its last assignment closes. */
  outlivesLastAssignment: boolean;
  /** Which `/reads` tool set this role receives beside its agent tool server. */
  readsScope: "full" | "lookups_only" | "narrow";
  /** How `sessionAgentFor` builds this role's system rules. */
  rulesMode: "agent_rules" | "brief" | "reminder_prompt";
  /** Which standing-instructions reading (`readInForce`) this role receives. */
  standingInstructions: "agent" | "main" | "none";
  /** Whether this role may run in Isolated access mode. */
  supportsIsolated: boolean;
}

export const AGENT_ROLE_POLICIES: Record<AgentRole, AgentRolePolicy> = {
  host_update: {
    bypassSpendingStop: true,
    fixedPower: "reads",
    isSteerable: false,
    outlivesLastAssignment: true,
    readsScope: "narrow",
    rulesMode: "brief",
    standingInstructions: "main",
    supportsIsolated: false,
  },
  main: {
    bypassSpendingStop: false,
    isSteerable: true,
    outlivesLastAssignment: false,
    readsScope: "full",
    rulesMode: "agent_rules",
    standingInstructions: "main",
    supportsIsolated: true,
  },
  peers: {
    bypassSpendingStop: false,
    fixedPower: "reads",
    isSteerable: false,
    nudgeText:
      "Call `reply_to_peer` once to answer this peer ask (or pass `askOwner: true` to ask the owner).",
    outlivesLastAssignment: false,
    readsScope: "narrow",
    rulesMode: "agent_rules",
    standingInstructions: "agent",
    supportsIsolated: false,
  },
  plugin_chat: {
    bypassSpendingStop: true,
    fixedPower: "reads",
    isSteerable: false,
    outlivesLastAssignment: true,
    readsScope: "lookups_only",
    rulesMode: "brief",
    standingInstructions: "none",
    supportsIsolated: false,
  },
  reminders: {
    bypassSpendingStop: true,
    fixedPower: "reads",
    isSteerable: false,
    nudgeText:
      "Before you stop, call `settle_reminder`: `tell`, `quiet` or `wait`.",
    outlivesLastAssignment: true,
    readsScope: "narrow",
    rulesMode: "reminder_prompt",
    standingInstructions: "agent",
    supportsIsolated: false,
  },
};

export const rolePolicyOf = (
  role: AgentRole | null | undefined
): AgentRolePolicy | undefined =>
  role === null || role === undefined ? undefined : AGENT_ROLE_POLICIES[role];

/** Standing roles that outlive their last assignment (`endWhenIdle` leaves them active). */
export const OUTLIVES_LAST_ASSIGNMENT_ROLES: readonly AgentRole[] =
  AgentRole.options.filter(
    (role) => AGENT_ROLE_POLICIES[role].outlivesLastAssignment
  );

/** Whether `role` (or `null` for an ordinary worker) may run in Isolated access mode. */
export const supportsIsolatedRole = (
  role: AgentRole | null | undefined
): boolean =>
  role === null ||
  role === undefined ||
  AGENT_ROLE_POLICIES[role].supportsIsolated;
