import type { z } from "zod";

import {
  rolePolicyOf,
  supportsIsolatedRole,
} from "../../agent-service-reads/agent-role-policy";
import type {
  AgentRow,
  AssignmentRow,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import type { AgentPower } from "../../core/agent-role";
import type { CallerCapabilities } from "../../host/connector/tool-call";
import type { ToolAnswer, ToolDefinition } from "../../host/http/mcp-tool";
import type {
  AgentToolRole,
  TurnRules,
  WriteCaller,
} from "../../host/http/tools/shared-write";

// One tool of the agent tool server (`agent-tool-mcp.ts` registers each): its definition, the roles whose agent tool server lists it, and its
// run, given the assignment its call acts on, that call's agent service turn and its caller.

/** No turn rule: the main session's turn check alone. */
export const ANY_TURN: TurnRules = {};
/** Parks the turn (`set_assignment_wake_conditions`). */
export const PARKS_TURN: TurnRules = {
  waitsForQuestion: true,
  waitsForSteeredWords: true,
};
/** Ends the work, an act on his words (`finish_assignment`). */
export const ENDS_WORK: TurnRules = {
  isActOf: () => true,
  waitsForNews: true,
  waitsForQuestion: true,
};
/** Gives the result of his ask, an act on his words (`report_work_result`): a correction of his is read first. */
export const REPORTS_RESULT: TurnRules = {
  isActOf: () => true,
  waitsForQuestion: true,
};
/** The agent's packet: read even while inactive (`read_agent_turn_context`). */
export const READS_PACKET: TurnRules = {
  whileInactive: true,
};

/**
 * A registered agent tool: a `ToolDefinition` but its run, which takes the assignment the call is on (`s`), its agent service turn
 * and its caller (`agentToolCallerOf`); `allowedAgentRoles`, the agents whose agent tool server lists it (`agentToolRoleOf`);
 * `turnRules`, what it is to its agent's turn (none: `ANY_TURN`).
 */
export interface RegisteredAgentTool<S extends z.ZodObject> extends Omit<
  ToolDefinition<S>,
  "isHisOnly" | "run"
> {
  allowedAgentRoles: readonly AgentToolRole[];
  run: (
    args: z.infer<S>,
    s: AssignmentRow,
    turn: ReturnType<typeof openTurn> | undefined,
    caller: WriteCaller
  ) => ToolAnswer | undefined | Promise<ToolAnswer | undefined>;
  turnRules?: TurnRules;
}

/** `def` as its family lists it, its `run` typed by its own `input`. */
export const registeredAgentTool = <S extends z.ZodObject>(
  def: RegisteredAgentTool<S>
): RegisteredAgentTool<z.ZodObject> => def;

/**
 * Which agent tool server agent `a` gets: its standing role's, a reader's on a turn of read-only power (`power`, its turn
 * credential's), else a worker's.
 */
export const agentToolRoleOf = (
  a: AgentRow | null,
  power?: AgentPower
): AgentToolRole => {
  if (a?.role) {
    return a.role;
  }
  return power === "reads" ? "reader" : "worker";
};

export const agentReadsScopeOf = (a: AgentRow | null) =>
  rolePolicyOf(a?.role)?.readsScope;

/** Whether agent `a` may use its reads door alone, and only on a thread opened with lookup: the side chat. */
export const isReadsDoorOnly = (a: AgentRow | null): boolean =>
  agentReadsScopeOf(a) === "lookups_only";

/** Whether agent `a` may use isolated tools, and whether it receives read-only agent context tools. */
export const isolatedToolRoleOf = (
  a: AgentRow | null
): { hasAgentContextTools: boolean } | undefined => {
  if (a === null || a.status !== "active" || !supportsIsolatedRole(a.role)) {
    return undefined;
  }
  return { hasAgentContextTools: a.role === null };
};

/** What each agent tool server role may do (`Caller.can`): the role policy, one row per role; a new role is one row. */
export const capabilitiesOfRole: Record<AgentToolRole, CallerCapabilities> = {
  plugin_chat: {
    actsOnHisTurnOnly: false,
    isHisRead: false,
    requiresSaid: false,
    word: "agent",
    writesQuietLine: false,
  },
  host_update: {
    actsOnHisTurnOnly: false,
    isHisRead: false,
    requiresSaid: false,
    word: "agent",
    writesQuietLine: false,
  },
  main: {
    actsOnHisTurnOnly: true,
    isHisRead: false,
    requiresSaid: true,
    word: "his",
    writesQuietLine: true,
  },
  peers: {
    actsOnHisTurnOnly: false,
    isHisRead: false,
    requiresSaid: false,
    word: "agent",
    writesQuietLine: false,
  },
  reader: {
    actsOnHisTurnOnly: false,
    isHisRead: false,
    requiresSaid: false,
    word: "agent",
    writesQuietLine: true,
  },
  reminders: {
    actsOnHisTurnOnly: false,
    isHisRead: false,
    requiresSaid: false,
    word: "agent",
    writesQuietLine: false,
  },
  worker: {
    actsOnHisTurnOnly: false,
    isHisRead: false,
    requiresSaid: false,
    word: "agent",
    writesQuietLine: true,
  },
};

/** What agent tool server agent `a` may do (`capabilitiesOfRole`). */
export const agentToolCapabilitiesOf = (
  a: AgentRow | null
): CallerCapabilities => capabilitiesOfRole[agentToolRoleOf(a)];
