import type {
  AgentRow,
  AssignmentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { requestAssignmentsOf } from "../../agent-service-reads/owner-request-assignment-reads";
import { hasSubjectChanged } from "../../agent-service-reads/requested-work";
import { MAIN_ASK } from "../../agent-service-reads/turn-event-reads";
import { clock } from "../../core/clock";
import type { Refused } from "../../core/refused";
import { notDone } from "../../core/refused";
import type { TurnRules } from "../../host/http/tools/shared-write";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { drivenTurnOf, refusedStepAt } from "../agent-turns/active-turns";
import { isHoldingNews } from "../assignments/held-news";
import { isHoldingHisWords } from "../contracts/wake-rule";
import { hasUnreadQuestion } from "../main-session/main-questions";
import type { AgentService } from "../store/agent-service-writes";
import { markTurnEventInputsApplied } from "../store/turn-writes";
import { agentToolCapabilitiesOf } from "./registered-agent-tool";

// What an agent's turn may call through the agent tool server (`agent-tool-mcp.ts` asks it before each tool): one rule over its turn's state,
// read-only, beside the acts themselves (`assignments/assignment-writes.ts`); which tools an agent has at all, its agent tool server lists by role
// (`allowedAgentRoles`). A refusal for his steered words applies them (`applyRefusal`), through the agent tool server alone.

/** The refusal that makes a worker read his words steered into its turn: applied by the agent tool server (`applyRefusal`). */
const steeredRefusal = () =>
  Object.assign(
    notDone(
      "he spoke while you worked. His follow-up is in the steered message above; read and address it, then retry in your next step (retrying succeeds once addressed)."
    ),
    { isSteered: true as const }
  );

/** A turn's refusal; `isSteered`, the one for his steered words (`steeredRefusal`). */
type TurnRefusal = Refused & { isSteered?: true };

/**
 * Why the agent tool server refuses a tool of rules `rules` (`args`) on assignment `s` of `a`, with `turn` its agent's open turn (none outside
 * one), in this order: the main session acts only on a turn of his words; a turn waits or finishes only once it read
 * his question to it (`hasUnreadQuestion`); and it finishes or asks a card (not a withdrawal or a keep) only once it read his words: none
 * unread since the turn began (`isHoldingHisWords`), no hand edit of one of its cards since, and none steered in that no
 * refusal applied, or applied in its run's current model step (its parallel calls); and it finishes only once its matter's
 * news was handed to a turn (`isHoldingNews`). Null: it may go. Writes nothing.
 */
export function refusalOf(
  agentService: AgentService,
  rules: TurnRules,
  args: { keep?: unknown; withdraw?: unknown },
  turn: TurnRow | null | undefined,
  a: AgentRow | null,
  s: AssignmentRow
): TurnRefusal | null {
  const { db } = agentService;
  if (turn && hasSubjectChanged(db, turn)) {
    return notDone("the assignment’s subject changed. End this turn.");
  }
  const offTurn = mainOffTurnRefusalOf(turn, a);
  if (offTurn) {
    return offTurn;
  }
  if (rules.waitsForQuestion && hasUnreadQuestion(db, s)) {
    return notDone(
      "he asked you a question through Ask Life: read it (`read_assignment_question`) and answer it (`answer_assignment_question`) first."
    );
  }
  if (turn?.assignment_id !== s.id) {
    return null;
  }
  const words =
    rules.isActOf?.(args) === true
      ? hisWordsRefusalOf(agentService, turn, s)
      : rules.waitsForSteeredWords === true
        ? steeredWordsRefusalOf(db, turn)
        : null;
  return (
    words ??
    (rules.waitsForNews && isHoldingNews(db, s)
      ? notDone(
          "more came on this matter, for your next turn. End this turn with `set_assignment_wake_conditions`: it wakes you at once."
        )
      : null)
  );
}

/** The main session acts only on a turn of his words (Ask Life): its tools, as any agent's, are those its agent tool server lists. */
const mainOffTurnRefusalOf = (
  turn: TurnRow | null | undefined,
  a: AgentRow | null
) =>
  agentToolCapabilitiesOf(a).actsOnHisTurnOnly && turn?.cause !== MAIN_ASK
    ? notDone("the main session acts only on a turn of his words.")
    : null;

/** His words steered into `turn` that have not yet been applied in an earlier model step. */
function steeredWordsRefusalOf(
  db: AgentService["db"],
  turn: TurnRow
): TurnRefusal | null {
  const isSteered =
    refusedStepAt(drivenTurnOf(db, turn.id), clock().getTime()) !== null ||
    db
      .query(
        "select 1 from turn_input where turn_id = ? and source = 'event' and applied_at is null"
      )
      .get(turn.id) !== null;
  return isSteered ? steeredRefusal() : null;
}

/** An act of turn `turn` waits on his words: unread or hand-edited since it began, or steered in and not yet applied. */
function hisWordsRefusalOf(
  agentService: AgentService,
  turn: TurnRow,
  s: AssignmentRow
): TurnRefusal | null {
  const { db } = agentService;
  const edited = agentQuestionsNow().filter(
    (d) => d.handEditedAt !== undefined && d.handEditedAt > turn.started_at
  );
  const owners = requestAssignmentsOf(db, edited);
  if (
    isHoldingHisWords(db, s, turn) ||
    edited.some((d) => owners.get(d.id) === s.id)
  ) {
    return notDone(
      "he said more since this turn began. End this turn with `set_assignment_wake_conditions`: his words wake your next one at once."
    );
  }
  return steeredWordsRefusalOf(db, turn);
}

/**
 * Applies his words steered into turn `turn` that the agent tool server just refused an act for (`steeredRefusal`): marked taken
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

/** Throws the agent tool server's refusal of a tool of rules `rules` (`args`) on `s`, if any (`refusalOf`), applying his steered words first. */
export function refuseAgentToolCall(
  agentService: AgentService,
  rules: TurnRules,
  args: { keep?: unknown; withdraw?: unknown },
  turn: TurnRow | null | undefined,
  a: AgentRow | null,
  s: AssignmentRow
) {
  const why = refusalOf(agentService, rules, args, turn, a, s);
  if (why?.isSteered && turn) {
    applyRefusal(agentService, turn.id);
  }
  if (why) {
    throw why;
  }
}

/** Re-checks live agent tool server admission (active agent, open owned assignment, turn refusal) immediately before mutating. */
export function admitAssignmentCall(
  agentService: AgentService,
  agentId: string,
  rules: TurnRules,
  assignmentId: string
): AssignmentRow {
  const a = agentOf(agentService.db, agentId);
  if (a?.status !== "active") {
    throw notDone(`${agentId} is not active.`);
  }
  const cur = assignmentOf(agentService.db, assignmentId);
  if (cur?.agent_id !== agentId || cur.closed_at !== null) {
    throw notDone("assignment is no longer yours.");
  }
  const turn = openTurn(agentService.db, agentId);
  if (turn && turn.assignment_id !== cur.id) {
    throw notDone("this turn belongs to another assignment.");
  }
  refuseAgentToolCall(agentService, rules, {}, turn, a, cur);
  return cur;
}
