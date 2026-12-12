import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  currentAssignmentOf,
  openAssignmentsOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { notDone, Refused } from "../../core/refused";
import { buildServer } from "../../host/http/mcp";
import { lifeServerOf, saysOf, tool } from "../../host/http/mcp-tool";
import type { DoorRole, SharedWrite } from "../../host/http/tools/shared-write";
import { ANY_TURN, inputAt } from "../../host/http/tools/shared-write";
import { SHARED_WRITES } from "../../host/http/tools/shared-writes";
import { pendingDecisionsOf } from "../owner-requests/owner-request-asks";
import { isReadingAtDoor } from "../runtimes/connector-reads";
import type { AgentService } from "../store/agent-service-writes";
import { agentToolCallerOf } from "./agent-tool-caller";
import { mainSessionToolsOf } from "./main-session-tools";
import { outsideWorkToolsOf } from "./outside-work-tools";
import type { RegisteredAgentTool } from "./registered-agent-tool";
import { agentToolRoleOf } from "./registered-agent-tool";
import { refuseAgentToolCall } from "./turn-refusal";
import { workToolsOf } from "./work-tools";

// The door's MCP tool surface (`agent-tool-server.ts` serves it on `/mcp/<agt_…>`): an agent's own work (`work-tools.ts`), the
// main session's (`main-session-tools.ts`), outside work (`outside-work-tools.ts`), and the writes the connector shares
// (`SHARED_WRITES`), each shown as its role line then the connector's line, its tool page served beside the door
// (`readsServerOf`), or then its whole text to an agent with no reads there (`sharedAtDoor`). Each agent's door lists
// only the tools of its role (`doorRoles`, `agentToolRoleOf`); each tool's run gets its caller (`agentToolCallerOf`).

/** His words, as the door finds them in his ask: the main session's `said`. */
const HIS_WORDS = "on his words (`said`, his own words of this ask, verbatim)";

/**
 * A shared write's first line at the door, by the roles whose door lists it (`doorRoles`): who may call it, on whose
 * words; none for one a worker may call too (`submit_request_for_owner`).
 */
function roleLineOf(roles: readonly DoorRole[]) {
  if (roles.includes("worker") || !roles.includes("main")) {
    return "";
  }
  return roles.includes("caretaker")
    ? `The main session, ${HIS_WORDS}, or the caretaker, on his complaint's (\`said\`, the words of a complaint it is fixing, verbatim): `
    : `The main session only, ${HIS_WORDS}: `;
}

/**
 * The connector's reads agent `id` gets beside its door (`/reads/<agt_…>`): `buildServer("reads")`, with the tool
 * pages of the shared writes its role holds, which its door points to (`sharedAtDoor`).
 */
export function readsServerOf(desk: AgentService, id: string) {
  const server = buildServer("reads");
  const role = agentToolRoleOf(agentOf(desk.db, id));
  for (const w of SHARED_WRITES) {
    if (!w.doorRoles.includes(role) || w.isOffered?.() === false) {
      continue;
    }
    const [, page] = saysOf(w.says);
    if (page) {
      server.pages.set(w.name, page);
    }
  }
  return server;
}

const NO_TURN =
  "No desk turn of yours is running: he wrote in your session himself (the Life plugin serves your door there, its tools named `mcp__life__<tool>`). Your tools act on the assignment you name with `assignment`, or on your one open assignment.";

/** One open assignment as a line: its id, its matter, its wait and its open card. */
const assignmentLineOf = (desk: AgentService, s: AssignmentRow) =>
  `- \`${s.id}\`: ${s.matter_id ? `matter ${s.matter_id}` : "your own"}; waits until ${s.wait_until ?? "nothing"} (${s.wait_reason ?? "no reason"}); open cards: ${
    pendingDecisionsOf(desk.db, s)
      .map((d) => d.id)
      .join(", ") || "none"
  }`;

/**
 * The assignment a call acts on: its desk turn's (a name that is not it refused); outside one (he wrote in the agent's
 * session himself), the open one it names (`assignment`), else its one open assignment, else, with none open, its
 * newest; several open and none named is refused with their list.
 */
function assignmentOfCall(desk: AgentService, id: string, named?: string) {
  const turn = openTurn(desk.db, id);
  if (turn) {
    const s = assignmentOf(desk.db, turn.assignment_id);
    if (!s || (named && named !== s.id)) {
      throw notDone(`this desk turn is on ${turn.assignment_id}.`);
    }
    return { s, turn };
  }
  const open = openAssignmentsOf(desk.db, id);
  let s: AssignmentRow | null | undefined;
  if (named) {
    s = open.find((x) => x.id === named);
  } else if (open.length <= 1) {
    s = open[0] ?? currentAssignmentOf(desk.db, id);
  }
  if (!s) {
    const why = named
      ? `${named} is not one of your open assignments`
      : "You hold several: name one";
    throw new Refused(
      "not_done",
      `${NO_TURN} ${why}:\n${open.map((x) => assignmentLineOf(desk, x)).join("\n")}`
    );
  }
  return { s, turn: undefined };
}

/** A desk act's answer, or its refusal (`{ error }`) thrown as the door's: its words unchanged. */
const refusedOrAnswerOf = <T>(r: T): T => {
  if (typeof r === "object" && r !== null && "error" in r) {
    const why = r.error;
    throw new Refused(
      "not_done",
      typeof why === "string" ? why : JSON.stringify(why)
    );
  }
  return r;
};

const ASSIGNMENT = z
  .string()
  .optional()
  .describe(
    "Only outside a desk turn (he wrote in your session himself): which of your open assignments this is on; with one open, leave it out."
  );
const DOOR_INPUTS = new Map<string, z.ZodObject>();

/**
 * Door tool `name`'s input with `assignment`, made on its first server and reused (`compiledToolOf` then compiles it
 * once): the door's definitions are made per request, but a name's input never changes (ponytail: keyed by name, as
 * each door tool's input is fixed by its definition; a per-agent input would need its own key).
 */
const doorInputOf = (name: string, input: z.ZodObject): z.ZodObject => {
  const known =
    DOOR_INPUTS.get(name) ?? input.extend({ assignment: ASSIGNMENT });
  DOOR_INPUTS.set(name, known);
  return known;
};

/**
 * Agent `id`'s door: the tools of its role (`agentToolRoleOf`), registered as the connector's are (`tool()`), each refused
 * unless the agent is active (`read_agent_turn_context` aside), and each acting on the assignment its call is on
 * (`assignmentOfCall`): its desk turn's, or, outside one, the one named.
 */
export function registeredAgentToolServer(desk: AgentService, id: string) {
  const server = lifeServerOf(
    "door",
    new McpServer({ name: "desk", version: "1" })
  );
  const role = agentToolRoleOf(agentOf(desk.db, id));
  const door = ({
    doorRoles,
    run,
    turnRules = ANY_TURN,
    ...def
  }: RegisteredAgentTool<z.ZodObject>) =>
    doorRoles.includes(role) &&
    tool(server, {
      ...def,
      input: doorInputOf(def.name, def.input),
      run: async ({ assignment, ...args }, call) => {
        const a = agentOf(desk.db, id);
        if (!turnRules.whileInactive && a?.status !== "active") {
          throw notDone(`${id} is not active.`);
        }
        const at = assignmentOfCall(
          desk,
          id,
          typeof assignment === "string" ? assignment : undefined
        );
        refuseAgentToolCall(desk, turnRules, args, at.turn, a, at.s);
        const r = await run(
          args,
          at.s,
          at.turn,
          agentToolCallerOf(desk, a, at.s, at.turn, call)
        );
        const done = refusedOrAnswerOf(r) ?? "Done.";
        return turnRules.notesOffTurn && !at.turn
          ? `${NO_TURN}\n\n${done}`
          : done;
      },
    });
  const hasReads = isReadingAtDoor(role === "main");
  /**
   * A write the connector shares (`SharedWrite`), a `write` as every tool here but a read: its role line, then the
   * connector's line and its tool page (opened from the reads beside the door, `readsServerOf`), or, to an agent
   * with no reads there, its whole text.
   */
  const sharedAtDoor = (w: SharedWrite<z.ZodObject>) => {
    const roleLine = roleLineOf(w.doorRoles);
    const [line, page] = saysOf(w.says);
    return door({
      access: "write",
      doorRoles: w.doorRoles,
      input: inputAt(w.input, w.door),
      isOffered: w.isOffered,
      name: w.name,
      run: (args, _s, _turn, caller) => w.run(args, caller),
      says:
        hasReads && page
          ? [`${roleLine}${line}`, page]
          : `${roleLine}${page ?? line}`,
      turnRules: w.turnRules,
    });
  };
  for (const t of [
    ...workToolsOf(desk, id),
    ...mainSessionToolsOf(desk),
    ...outsideWorkToolsOf(desk, id),
  ]) {
    door(t);
  }
  for (const w of SHARED_WRITES) {
    sharedAtDoor(w);
  }
  return server;
}
