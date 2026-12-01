import {
  type AgentRow,
  type AssignmentRow,
  agentOf,
  assignmentOf,
  openTurn,
} from "../host/desk-read";
import { MOVE_NOTES } from "../host/move-read";
import { hasUnreadQuestion } from "./agent-questions";
import type { Desk } from "./desk-store";
import { MAIN_ASK } from "./main-session";

// What an agent's turn may call at the door (`desk-door.ts` asks it before each tool): one rule, beside the acts
// themselves (`agent-actions.ts`).

/**
 * Why the door refuses tool `name` on a desk turn of cause `cause` (none outside one) of `a` on `s`: a move's notes turn only writes its notes
 * (`agent-moves.ts`); the main session's acts are its own; and a turn waits or finishes only once it read his question
 * to it (`hasUnreadQuestion`). Null: it may go.
 */
export function turnRefusalOf(
  desk: Desk,
  name: string,
  cause: string | undefined,
  a: AgentRow | null,
  s: AssignmentRow
) {
  if (
    cause === MOVE_NOTES &&
    name !== "write_notes" &&
    name !== "read_packet"
  ) {
    return "Not done: this turn only writes your notes before the move (`write_notes`), then stops.";
  }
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

/** Whether `name` is the caretaker's one act beside the ordinary door: `correct_memory`, on his complaint's words. */
export const isCaretakerFix = (name: string, a: AgentRow | null) =>
  name === "correct_memory" && a?.role === "caretaker";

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
  "tell_agent",
  "tell_life",
]);
