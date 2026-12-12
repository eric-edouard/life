import type { z } from "zod";
import type {
  AgentRow,
  AssignmentRow,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import type { CallerCapabilities } from "../../host/connector/tool-call";
import type { ToolAnswer, ToolDefinition } from "../../host/http/mcp-tool";
import type {
  AgentToolRole,
  TurnRules,
  WriteCaller,
} from "../../host/http/tools/shared-write";

// One tool of the agent tool server (`agent-tool-mcp.ts` registers each): its definition, the roles whose agent tool server lists it, and its
// run, given the assignment its call acts on, that call's agent service turn and its caller.

/**
 * A registered agent tool: a `ToolDefinition` but its run, which takes the assignment the call is on (`s`), its agent service turn (none
 * outside one) and its caller (`agentToolCallerOf`); `allowedAgentRoles`, the agents whose agent tool server lists it (`agentToolRoleOf`);
 * `turnRules`, what it is to its agent's turn (none: `ANY_TURN`).
 */
export interface RegisteredAgentTool<S extends z.ZodObject>
  extends Omit<ToolDefinition<S>, "isHisOnly" | "run"> {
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

/** Which agent tool server agent `a` gets: the main session's, the caretaker's, else a worker's (every other agent). */
export const agentToolRoleOf = (a: AgentRow | null): AgentToolRole =>
  a?.role === "main" || a?.role === "caretaker" ? a.role : "worker";

/** What each agent tool server role may do (`Caller.can`): the role policy, one row per role; a new role is one row. */
export const capabilitiesOfRole: Record<AgentToolRole, CallerCapabilities> = {
  caretaker: {
    actsOnHisTurnOnly: false,
    isHisRead: false,
    requiresSaid: false,
    word: "complaint",
    writesQuietLine: false,
  },
  main: {
    actsOnHisTurnOnly: true,
    isHisRead: false,
    requiresSaid: true,
    word: "his",
    writesQuietLine: true,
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
