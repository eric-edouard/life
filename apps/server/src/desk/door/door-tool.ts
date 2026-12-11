import type { z } from "zod";
import type {
  AgentRow,
  AssignmentRow,
  openTurn,
} from "../../desk-reads/desk-read";
import type { CallerCapabilities } from "../../host/connector/tool-call";
import type { ToolAnswer, ToolDefinition } from "../../host/http/mcp-tool";
import type {
  DoorRole,
  TurnRules,
  WriteCaller,
} from "../../host/http/tools/shared-write";

// One tool of the desk's door (`door-mcp.ts` registers each): its definition, the roles whose door lists it, and its
// run, given the assignment its call acts on, that call's desk turn and its caller.

/**
 * A door tool: a `ToolDefinition` but its run, which takes the assignment the call is on (`s`), its desk turn (none
 * outside one) and its caller (`doorCallerOf`); `doorRoles`, the agents whose door lists it (`doorRoleOf`);
 * `turnRules`, what it is to its agent's turn (none: `ANY_TURN`).
 */
export interface DoorTool<S extends z.ZodObject>
  extends Omit<ToolDefinition<S>, "isHisOnly" | "run"> {
  doorRoles: readonly DoorRole[];
  run: (
    args: z.infer<S>,
    s: AssignmentRow,
    turn: ReturnType<typeof openTurn> | undefined,
    caller: WriteCaller
  ) => ToolAnswer | undefined | Promise<ToolAnswer | undefined>;
  turnRules?: TurnRules;
}

/** `def` as its family lists it, its `run` typed by its own `input`. */
export const doorTool = <S extends z.ZodObject>(
  def: DoorTool<S>
): DoorTool<z.ZodObject> => def;

/** Which door agent `a` gets: the main session's, the caretaker's, else a worker's (every other agent). */
export const doorRoleOf = (a: AgentRow | null): DoorRole =>
  a?.role === "main" || a?.role === "caretaker" ? a.role : "worker";

/** What each door role may do (`Caller.can`): the role policy, one row per role; a new role is one row. */
export const capabilitiesOfRole: Record<DoorRole, CallerCapabilities> = {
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

/** What door agent `a` may do (`capabilitiesOfRole`). */
export const doorCapabilitiesOf = (a: AgentRow | null): CallerCapabilities =>
  capabilitiesOfRole[doorRoleOf(a)];
