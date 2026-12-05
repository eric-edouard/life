import {
  type AgentRow,
  type AssignmentRow,
  agentOf,
  assignmentOf,
  MAIN_ASK,
  openTurn,
} from "../host/desk-read";
import { hasUnreadQuestion } from "./agent-questions";
import type { Desk } from "./desk-store";

// What an agent's turn may call at the door (`door-mcp.ts` asks it before each tool): one rule, beside the acts
// themselves (`agent-actions.ts`).

/**
 * Why the door refuses tool `name` on a desk turn of cause `cause` (none outside one) of `a` on `s`: the main session's
 * acts are its own; and a turn waits or finishes only once it read his question
 * to it (`hasUnreadQuestion`). Null: it may go.
 */
export function turnRefusalOf(
  desk: Desk,
  name: string,
  cause: string | undefined,
  a: AgentRow | null,
  s: AssignmentRow
) {
  // The main session (Ask Life): on a turn of his words, a card (`request_decision`), its reads of the desk and its acts,
  // each act of his words (`said`); nothing else of the door, and no other agent has them.
  if (cause === MAIN_ASK || a?.role === "main") {
    return cause === MAIN_ASK &&
      (MAIN_TOOLS.has(name) || name === "request_decision")
      ? null
      : `Not done: the main session acts only on a turn of his words, through \`request_decision\` and its tools (${[...MAIN_TOOLS].join(", ")}).`;
  }
  // The caretaker fixes Life's memory itself, on the words of the complaint it holds (his ruling of 22 Nov 2026).
  if (MAIN_TOOLS.has(name) && !isCaretakerFix(name, a)) {
    return `Not done: \`${name}\` is the main session's alone.`;
  }
  const isEnd = name === "set_wait" || name === "finish";
  return isEnd && hasUnreadQuestion(desk.db, s)
    ? "Not done: he asked you a question through Ask Life: read it (`read_question`) and answer it (`answer_question`) first."
    : null;
}

/** Re-checks live door admission (active agent, open owned assignment, turn refusal) immediately before mutating. */
export function admitAssignmentCall(
  desk: Desk,
  agentId: string,
  name: string,
  assignmentId: string
): AssignmentRow {
  const a = agentOf(desk.db, agentId);
  if (a?.status !== "active") {
    throw new Error(`Not done: ${agentId} is not active.`);
  }
  const cur = assignmentOf(desk.db, assignmentId);
  if (cur?.agent_id !== agentId || cur.closed_at !== null) {
    throw new Error("Not done: assignment is no longer yours.");
  }
  const turn = openTurn(desk.db, agentId);
  if (turn && turn.assignment_id !== cur.id) {
    throw new Error("Not done: this turn belongs to another assignment.");
  }
  const refused = turnRefusalOf(desk, name, turn?.cause, a, cur);
  if (refused) {
    throw new Error(refused);
  }
  return cur;
}

/** Whether `name` is one of the caretaker's acts beside the ordinary door, on his complaint's words: `correct_memory`, and `send_life_work` while offered. */
export const isCaretakerFix = (name: string, a: AgentRow | null) =>
  (name === "correct_memory" || name === "send_life_work") &&
  a?.role === "caretaker";

/** The door's tools only the main session has, on a turn of his words: its reads of the desk and its acts. */
const MAIN_TOOLS = new Set([
  "change_appointment",
  "change_design",
  "change_directory_entry",
  "change_registered_agent",
  "change_setting",
  "change_todo_item",
  "complain",
  "correct_memory",
  "delete_from_memory",
  "read_assignment",
  "record_instruction",
  "send_life_work",
  "tell_agent",
  "tell_life",
]);
