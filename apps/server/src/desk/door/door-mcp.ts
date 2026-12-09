import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  type AssignmentRow,
  agentOf,
  assignmentOf,
  currentAssignmentOf,
  openAssignmentsOf,
  openTurn,
} from "../../desk-store/desk-read";
import { buildServer } from "../../host/http/mcp";
import { lifeServerOf, saysOf, tool } from "../../host/http/mcp-tool";
import { CHANGE_REGISTERED_AGENT } from "../../host/http/tools/agent-tools";
import { CHANGE_APPOINTMENT } from "../../host/http/tools/appointment-tools";
import { REQUEST_DECISION } from "../../host/http/tools/decision-tools";
import { CHANGE_DESIGN } from "../../host/http/tools/design-tools";
import {
  CHANGE_DIRECTORY_ENTRY,
  CORRECT_MEMORY,
  DELETE_FROM_MEMORY,
  TELL_LIFE,
} from "../../host/http/tools/his-word-tools";
import { RECORD_INSTRUCTION } from "../../host/http/tools/instruction-tools";
import {
  OPEN_MAC_STEP,
  REVOKE_PAIRED_APP,
} from "../../host/http/tools/mac-and-app-tools";
import { CHANGE_CHAT_MARKS } from "../../host/http/tools/messaging-tools";
import { CHANGE_SETTING } from "../../host/http/tools/setting-tools";
import { inputAt, type SharedWrite } from "../../host/http/tools/shared-write";
import { CHANGE_TODO_ITEM } from "../../host/http/tools/todo-list-tools";
import { pendingDecisionsOf } from "../decisions/decision-asks";
import { isReadingAtDoor } from "../runtimes/connector-reads";
import type { Desk } from "../store/desk-writes";
import { doorCallerOf } from "./door-caller";
import { type DoorTool, doorRoleOf } from "./door-tool";
import { mainSessionToolsOf } from "./main-session-tools";
import { outsideWorkToolsOf } from "./outside-work-tools";
import { refuseAtDoor } from "./turn-refusal";
import { workToolsOf } from "./work-tools";

// The door's MCP tool surface (`desk-door.ts` serves it on `/mcp/<agt_…>`): an agent's own work (`work-tools.ts`), the
// main session's (`main-session-tools.ts`), outside work (`outside-work-tools.ts`), and the writes the connector shares
// (`SHARED_AT_DOOR`), each shown as its role line then the connector's line, its tool page served beside the door
// (`readsServerOf`), or then its whole text to an agent with no reads there (`sharedAtDoor`). Each agent's door lists
// only the tools of its role (`doorRoles`, `doorRoleOf`); each tool's run gets its caller (`doorCallerOf`).

/** His words, as the door finds them in his ask: the main session's `said`. */
const HIS_WORDS = "on his words (`said`, his own words of this ask, verbatim)";

/**
 * A shared write's first line at the door, by the roles whose door lists it (`doorRoles`, sorted): who may call it, on
 * whose words; none for one every agent may call (`request_decision`).
 */
const ROLE_LINES: Record<string, string> = {
  "caretaker,main": `The main session, ${HIS_WORDS}, or the caretaker, on his complaint's (\`said\`, the words of a complaint it is fixing, verbatim): `,
  main: `The main session only, ${HIS_WORDS}: `,
};

/** The writes the connector shares at the door (`SharedWrite`), in the order a door lists them. */
export const SHARED_AT_DOOR = [
  REQUEST_DECISION,
  CHANGE_REGISTERED_AGENT,
  CORRECT_MEMORY,
  DELETE_FROM_MEMORY,
  CHANGE_TODO_ITEM,
  CHANGE_APPOINTMENT,
  TELL_LIFE,
  CHANGE_SETTING,
  CHANGE_DIRECTORY_ENTRY,
  RECORD_INSTRUCTION,
  CHANGE_CHAT_MARKS,
  CHANGE_DESIGN,
  OPEN_MAC_STEP,
  REVOKE_PAIRED_APP,
];

/**
 * The connector's reads agent `id` gets beside its door (`/reads/<agt_…>`): `buildServer("reads")`, with the tool
 * pages of the shared writes its role holds, which its door points to (`sharedAtDoor`).
 */
export function readsServerOf(desk: Desk, id: string) {
  const server = buildServer("reads");
  const role = doorRoleOf(agentOf(desk.db, id));
  for (const w of SHARED_AT_DOOR) {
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
const assignmentLineOf = (desk: Desk, s: AssignmentRow) =>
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
function assignmentOfCall(desk: Desk, id: string, named?: string) {
  const turn = openTurn(desk.db, id);
  if (turn) {
    const s = assignmentOf(desk.db, turn.assignment_id);
    if (!s || (named && named !== s.id)) {
      throw new Error(`Not done: this desk turn is on ${turn.assignment_id}.`);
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
    throw new Error(
      `${NO_TURN} ${why}:\n${open.map((x) => assignmentLineOf(desk, x)).join("\n")}`
    );
  }
  return { s, turn: undefined };
}

/**
 * Agent `id`'s door: the tools of its role (`doorRoleOf`), registered as the connector's are (`tool()`), each refused
 * unless the agent is active (`read_packet` aside), and each acting on the assignment its call is on
 * (`assignmentOfCall`): its desk turn's, or, outside one, the one named.
 */
export function doorServer(desk: Desk, id: string) {
  const server = lifeServerOf(
    "door",
    new McpServer({ name: "desk", version: "1" })
  );
  const role = doorRoleOf(agentOf(desk.db, id));
  const door = ({ doorRoles, run, ...def }: DoorTool<z.ZodObject>) =>
    doorRoles.includes(role) &&
    tool(server, {
      ...def,
      input: def.input.extend({
        assignment: z
          .string()
          .optional()
          .describe(
            "Only outside a desk turn (he wrote in your session himself): which of your open assignments this is on; with one open, leave it out."
          ),
      }),
      run: async ({ assignment, ...args }, call) => {
        const a = agentOf(desk.db, id);
        if (def.name !== "read_packet" && a?.status !== "active") {
          throw new Error(`Not done: ${id} is not active.`);
        }
        const at = assignmentOfCall(desk, id, assignment as string | undefined);
        refuseAtDoor(desk, def.name, args, at.turn, a, at.s);
        const r = await run(
          args,
          at.s,
          at.turn,
          doorCallerOf(desk, a, at.s, at.turn, call)
        );
        if (typeof r === "object" && r !== null && "error" in r) {
          throw new Error(String(r.error));
        }
        const done =
          (r as string | Record<string, unknown> | undefined) ?? "Done.";
        return def.name === "read_packet" && !at.turn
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
    const roleLine = ROLE_LINES[[...w.doorRoles].sort().join()] ?? "";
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
    });
  };
  for (const t of [
    ...workToolsOf(desk, id),
    ...mainSessionToolsOf(desk),
    ...outsideWorkToolsOf(desk, id),
  ]) {
    door(t);
  }
  for (const w of SHARED_AT_DOOR) {
    sharedAtDoor(w);
  }
  return server;
}
