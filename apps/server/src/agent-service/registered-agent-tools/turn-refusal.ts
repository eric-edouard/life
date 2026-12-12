import type {
  AgentRow,
  AssignmentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  MAIN_ASK,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { decisionAssignmentsOf } from "../../agent-service-reads/owner-request-assignment-reads";
import { clock } from "../../core/clock";
import type { Refused } from "../../core/refused";
import { notDone } from "../../core/refused";
import type { TurnRules } from "../../host/http/tools/shared-write";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { drivenTurnOf, refusedStepAt } from "../agent-turns/active-turns";
import { hasUnreadQuestion } from "../main-session/main-questions";
import type { AgentService } from "../store/agent-service-writes";
import { markTurnEventInputsApplied } from "../store/turn-writes";
import { isHoldingHisWords } from "../wakes/wake-rule";
import { agentToolCapabilitiesOf } from "./registered-agent-tool";

// What an agent's turn may call at the door (`agent-tool-mcp.ts` asks it before each tool): one rule over its turn's state,
// read-only, beside the acts themselves (`assignments/assignment-writes.ts`); which tools an agent has at all, its door lists by role
// (`doorRoles`). A refusal for his steered words applies them (`applyRefusal`), at the door alone.

/** The refusal that makes a worker read his words steered into its turn: applied by the door (`applyRefusal`). */
const steeredRefusal = () =>
  Object.assign(
    notDone(
      "he spoke while you worked. Read what came in and take it up before you finish or ask."
    ),
    { isSteered: true as const }
  );

/** A turn's refusal; `isSteered`, the one for his steered words (`steeredRefusal`). */
type TurnRefusal = Refused & { isSteered?: true };

/**
 * Why the door refuses a tool of rules `rules` (`args`) on assignment `s` of `a`, with `turn` its agent's open turn (none outside
 * one), in this order: the main session acts only on a turn of his words; a turn waits or finishes only once it read
 * his question to it (`hasUnreadQuestion`); and it finishes or asks a card (not a withdrawal or a keep) only once it read his words: none
 * unread since the turn began (`isHoldingHisWords`), no hand edit of one of its cards since, and none steered in that no
 * refusal applied, or applied in its run's current model step (its parallel calls). His own session on the Mac (no desk
 * turn) is never refused on his words. Null: it may go. Writes nothing.
 */
export function refusalOf(
  desk: AgentService,
  rules: TurnRules,
  args: { keep?: unknown; withdraw?: unknown },
  turn: TurnRow | null | undefined,
  a: AgentRow | null,
  s: AssignmentRow
): TurnRefusal | null {
  const { db } = desk;
  const offTurn = mainOffTurnRefusalOf(turn, a);
  if (offTurn) {
    return offTurn;
  }
  if (rules.waitsForQuestion && hasUnreadQuestion(db, s)) {
    return notDone(
      "he asked you a question through Ask Life: read it (`read_assignment_question`) and answer it (`answer_assignment_question`) first."
    );
  }
  return rules.isActOf?.(args) && turn?.assignment_id === s.id
    ? hisWordsRefusalOf(desk, turn, s)
    : null;
}

/** The main session acts only on a turn of his words (Ask Life): its tools, as any agent's, are those its door lists. */
const mainOffTurnRefusalOf = (
  turn: TurnRow | null | undefined,
  a: AgentRow | null
) =>
  agentToolCapabilitiesOf(a).actsOnHisTurnOnly && turn?.cause !== MAIN_ASK
    ? notDone("the main session acts only on a turn of his words.")
    : null;

/** An act of turn `turn` waits on his words: unread or hand-edited since it began, or steered in and not yet applied. */
function hisWordsRefusalOf(
  desk: AgentService,
  turn: TurnRow,
  s: AssignmentRow
): TurnRefusal | null {
  const { db } = desk;
  const edited = agentQuestionsNow().filter(
    (d) =>
      d.changed?.includes("edit:hand") &&
      (d.delivered?.at ?? d.at) > turn.started_at
  );
  const owners = decisionAssignmentsOf(db, edited);
  if (
    isHoldingHisWords(db, s, turn) ||
    edited.some((d) => owners.get(d.id) === s.id)
  ) {
    return notDone(
      "he said more since this turn began. End this turn with `set_assignment_wake_conditions`: his words wake your next one at once."
    );
  }
  const isSteered =
    refusedStepAt(drivenTurnOf(db, turn.id), clock().getTime()) !== null ||
    db
      .query(
        "select 1 from turn_input where turn_id = ? and source = 'event' and applied_at is null"
      )
      .get(turn.id) !== null;
  return isSteered ? steeredRefusal() : null;
}

/**
 * Applies his words steered into turn `turn` that the door just refused an act for (`steeredRefusal`): marked taken
 * in (`turn_input.applied_at`), and, on a run this process drives, its step kept, so every act of that same model step
 * is refused too; the next step's pass. A turn no run of this process drives (parked, or begun before a restart) keeps
 * no step: its next act passes.
 */
export function applyRefusal({ db }: AgentService, turn: number) {
  const nowMs = clock().getTime();
  markTurnEventInputsApplied(db, turn, new Date(nowMs).toISOString());
  const active = drivenTurnOf(db, turn);
  if (active && refusedStepAt(active, nowMs) === null) {
    active.stepRefusal = { at: nowMs, step: active.step?.() };
  }
}

/** Throws the door's refusal of a tool of rules `rules` (`args`) on `s`, if any (`refusalOf`), applying his steered words first. */
export function refuseAgentToolCall(
  desk: AgentService,
  rules: TurnRules,
  args: { keep?: unknown; withdraw?: unknown },
  turn: TurnRow | null | undefined,
  a: AgentRow | null,
  s: AssignmentRow
) {
  const why = refusalOf(desk, rules, args, turn, a, s);
  if (why?.isSteered && turn) {
    applyRefusal(desk, turn.id);
  }
  if (why) {
    throw why;
  }
}

/** Re-checks live door admission (active agent, open owned assignment, turn refusal) immediately before mutating. */
export function admitAssignmentCall(
  desk: AgentService,
  agentId: string,
  rules: TurnRules,
  assignmentId: string
): AssignmentRow {
  const a = agentOf(desk.db, agentId);
  if (a?.status !== "active") {
    throw notDone(`${agentId} is not active.`);
  }
  const cur = assignmentOf(desk.db, assignmentId);
  if (cur?.agent_id !== agentId || cur.closed_at !== null) {
    throw notDone("assignment is no longer yours.");
  }
  const turn = openTurn(desk.db, agentId);
  if (turn && turn.assignment_id !== cur.id) {
    throw notDone("this turn belongs to another assignment.");
  }
  refuseAgentToolCall(desk, rules, {}, turn, a, cur);
  return cur;
}
