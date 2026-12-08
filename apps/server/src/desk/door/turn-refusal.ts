import { clock } from "../../core/clock";
import {
  type AgentRow,
  type AssignmentRow,
  agentOf,
  assignmentOf,
  assignmentOfDecision,
  MAIN_ASK,
  openTurn,
  type TurnRow,
} from "../../desk-store/desk-read";
import { agentQuestionsNow } from "../../memory/decisions/agent-questions";
import { drivenTurnOf, refusedStepAt } from "../agent-turns/active-turns";
import type { Desk } from "../store/desk-writes";
import { isHoldingHisWords } from "./agent-wait";
import { hasUnreadQuestion } from "./main-questions";

// What an agent's turn may call at the door (`door-mcp.ts` asks it before each tool): one rule, read-only, beside the
// acts themselves (`agent-actions.ts`). A refusal for his steered words applies them (`applyRefusal`), at the door alone.

/** The refusal that makes a worker read his words steered into its turn: applied by the door (`applyRefusal`). */
export const STEERED_REFUSAL =
  "Not done: he spoke while you worked. Read what came in and take it up before you finish or ask.";

/**
 * Why the door refuses tool `name` (`args`) on assignment `s` of `a`, with `turn` its agent's open turn (none outside
 * one), in this order: the main session's acts are its own; a turn waits or finishes only once it read his question to
 * it (`hasUnreadQuestion`); and it finishes or asks a card (not a withdrawal or a keep) only once it read his words: none
 * unread since the turn began (`isHoldingHisWords`), no hand edit of one of its cards since, and none steered in that no
 * refusal applied, or applied in its run's current model step (its parallel calls). His own session on the Mac (no desk
 * turn) is never refused on his words. Null: it may go. Writes nothing.
 */
export function refusalOf(
  desk: Desk,
  name: string,
  args: { keep?: unknown; withdraw?: unknown },
  turn: TurnRow | null | undefined,
  a: AgentRow | null,
  s: AssignmentRow
) {
  const { db } = desk;
  const byRole = roleRefusalOf(name, turn, a);
  if (byRole) {
    return byRole;
  }
  if ((name === "set_wait" || name === "finish") && hasUnreadQuestion(db, s)) {
    return "Not done: he asked you a question through Ask Life: read it (`read_question`) and answer it (`answer_question`) first.";
  }
  const isAct =
    name === "finish" ||
    (name === "request_decision" && !(args.withdraw || args.keep));
  return isAct && turn?.assignment_id === s.id
    ? hisWordsRefusalOf(desk, turn, s)
    : null;
}

/** The main session's acts are its own (Ask Life, on a turn of his words); the caretaker's fixes beside them. */
function roleRefusalOf(
  name: string,
  turn: TurnRow | null | undefined,
  a: AgentRow | null
) {
  const cause = turn?.cause;
  if (cause === MAIN_ASK || a?.role === "main") {
    return cause === MAIN_ASK &&
      (MAIN_TOOLS.has(name) ||
        name === "request_decision" ||
        name === "open_matter")
      ? null
      : `Not done: the main session acts only on a turn of his words, through \`request_decision\`, \`open_matter\` and its tools (${[...MAIN_TOOLS].join(", ")}).`;
  }
  // The caretaker fixes Life's memory itself, on the words of the complaint it holds (his ruling of 22 Nov 2026).
  return MAIN_TOOLS.has(name) && !isCaretakerFix(name, a)
    ? `Not done: \`${name}\` is the main session's alone.`
    : null;
}

/** An act of turn `turn` waits on his words: unread or hand-edited since it began, or steered in and not yet applied. */
function hisWordsRefusalOf(desk: Desk, turn: TurnRow, s: AssignmentRow) {
  const { db } = desk;
  if (
    isHoldingHisWords(db, s, turn) ||
    agentQuestionsNow().some(
      (d) =>
        d.changed?.includes("edit:hand") &&
        (d.delivered?.at ?? d.at) > turn.started_at &&
        assignmentOfDecision(db, d) === s.id
    )
  ) {
    return "Not done: he said more since this turn began. End this turn with `set_wait`: his words wake your next one at once.";
  }
  const isSteered =
    refusedStepAt(drivenTurnOf(db, turn.id), clock().getTime()) !== null ||
    db
      .query(
        "select 1 from turn_input where turn_id = ? and source = 'event' and applied_at is null"
      )
      .get(turn.id) !== null;
  return isSteered ? STEERED_REFUSAL : null;
}

/**
 * Applies his words steered into turn `turn` that the door just refused an act for (`STEERED_REFUSAL`): marked taken
 * in (`turn_input.applied_at`), and, on a run this process drives, its step kept, so every act of that same model step
 * is refused too; the next step's pass. A turn no run of this process drives (parked, or begun before a restart) keeps
 * no step: its next act passes.
 */
export function applyRefusal({ db }: Desk, turn: number) {
  const nowMs = clock().getTime();
  db.run(
    "update turn_input set applied_at = ? where turn_id = ? and source = 'event' and applied_at is null",
    [new Date(nowMs).toISOString(), turn]
  );
  const active = drivenTurnOf(db, turn);
  if (active && refusedStepAt(active, nowMs) === null) {
    active.stepRefusal = { at: nowMs, step: active.step?.() };
  }
}

/** Throws the door's refusal of tool `name` (`args`) on `s`, if any (`refusalOf`), applying his steered words first. */
export function refuseAtDoor(
  desk: Desk,
  name: string,
  args: { keep?: unknown; withdraw?: unknown },
  turn: TurnRow | null | undefined,
  a: AgentRow | null,
  s: AssignmentRow
) {
  const why = refusalOf(desk, name, args, turn, a, s);
  if (why === STEERED_REFUSAL && turn) {
    applyRefusal(desk, turn.id);
  }
  if (why) {
    throw new Error(why);
  }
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
  refuseAtDoor(desk, name, {}, turn, a, cur);
  return cur;
}

/** Whether `name` is one of the caretaker's acts beside the ordinary door, on his complaint's words: `correct_memory`, and `hand_life_work` while offered. */
export const isCaretakerFix = (name: string, a: AgentRow | null) =>
  (name === "correct_memory" || name === "hand_life_work") &&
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
  "hand_life_work",
  "follow_life_work",
  "tell_agent",
  "tell_life",
]);
