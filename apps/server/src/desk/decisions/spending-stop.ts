import { BoundedCache } from "../../core/cached";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { decisionAssignmentsOf } from "../../desk-reads/decision-owner-reads";
import type { AssignmentRow } from "../../desk-reads/desk-read";
import {
  agentOf,
  assignmentOf,
  COMPACTION,
  HIS_ASK_CAUSES,
  MAX_ACTIVE,
  openTurn,
  SPENDING_STOP,
} from "../../desk-reads/desk-read";
import {
  assignmentTurnsOf,
  spendStampOf,
} from "../../desk-reads/desk-turn-reads";
import {
  budgetOf,
  monthBudgetOf,
  spendingStopOf,
} from "../../host/outputs/spending";
import { readAgentQuestionsByIds } from "../../memory/decisions/agent-questions";
import { deliveryOf } from "../../memory/decisions/decision-delivery";
import { readMergedInto } from "../../memory/matters/matter-index-reads";
import type { TurnSpent } from "../../memory/runs/spends";
import { spendOfTurn } from "../../memory/runs/spends";
import { briefText } from "../../models/prompt-parts";
import type { Desk } from "../store/desk-writes";
import {
  markTurnStoppedSpending,
  upsertSpendingStopDecision,
} from "../store/turn-writes";

// Per-assignment spending-stop evaluation and wait binding (`spending_stop_decision`): holds non-answer wakes only while
// a visible approval card for this exact assignment is open, and raises the stop only on his visible approval of that
// card's `approve_option` since the latest budget instruction.

/** A wake at the spending stop, with what the desk tells the agent. */
export interface SpendingStop {
  line: string;
}

/** The spending card's options, by fixed id whatever their labels' language: his "keep going" raises the stop one step. */
const KEEP_GOING = "keep_going";
const STOP_HERE = "stop_here";

/**
 * Binds decision `decision` in `spending_stop_decision`, its approve option `KEEP_GOING`, when `agentId`'s open turn on
 * `assignmentId` is at a spending stop (`SPENDING_STOP` or `stopped_spending`); refuses (throws) such a card whose
 * options lack it. Called inside `askDecision`'s card transaction so `spending_stop_decision` has one module owner.
 */
export function recordSpendingStopDecision(
  db: Desk["db"],
  decision: string,
  home: { agent_id: string; id: string },
  ask: { options?: readonly { id: string }[] }
) {
  const turn = openTurn(db, home.agent_id);
  if (
    !(
      turn &&
      turn.assignment_id === home.id &&
      (turn.cause === SPENDING_STOP || turn.stopped_spending !== null) &&
      Array.isArray(ask.options)
    )
  ) {
    return;
  }
  if (!ask.options.some((o) => o.id === KEEP_GOING)) {
    throw new Error(
      `Not done: at the spending stop, the card's options are \`${KEEP_GOING}\` and \`${STOP_HERE}\`.`
    );
  }
  upsertSpendingStopDecision(db, {
    approveOption: KEEP_GOING,
    askedAt: clock().toISOString(),
    assignmentId: home.id,
    decisionId: decision,
    turnId: turn.id,
  });
}

/** What turn `t` cost: what its provider billed (pi on OpenRouter, its searches too), else its model's list price (a plan's runtime: Claude, Codex). */
const turnUsdOf = (t: TurnSpent) =>
  (t.cost_usd ?? spendOfTurn(t).equivalentUsd ?? 0) + (t.search_usd ?? 0);

/** Each assignment's counted turns' cost, kept while their stamp (`spendStampOf`) is unchanged: a repeated read with no new turn runs one query. One per active agent's assignment at most. */
const spentTurns = new BoundedCache<
  string,
  { stamp: string; turns: { id: number; usd: number }[] }
>(MAX_ACTIVE);

/**
 * What assignment `id` cost across its turns (billed, else its models' list price), whether it currently awaits his answer on a visible
 * `spending_stop_decision` owned by `id` (never a sent-back, withdrawn, lapsed, or missing card), and `stoppedAtUsd`:
 * what it had spent through the stopped turn of the latest visible card he approved with its `approve_option` on or
 * after `since` (0 with none; a new budget instruction starts afresh).
 */
function spentOf(db: Desk["db"], id: string, since = "") {
  const { bound, stamp } = spendStampOf(db, id);
  const kept = spentTurns.get(id);
  const turns =
    kept?.stamp === stamp
      ? kept.turns
      : assignmentTurnsOf(db, id).map((t) => ({ id: t.id, usd: turnUsdOf(t) }));
  if (kept?.stamp !== stamp) {
    spentTurns.set(id, { stamp, turns });
  }
  const usd = turns.reduce((n, t) => n + t.usd, 0);
  if (bound.length === 0) {
    return { isWaitingApproval: false, stoppedAtUsd: 0, usd };
  }
  const now = clock();
  const byId = new Map(
    readAgentQuestionsByIds(
      bound.map((row) => row.decisionId),
      now
    ).map((d) => [d.id, d])
  );
  const boundCards = bound.flatMap((row) => {
    const d = byId.get(row.decisionId);
    return d ? [d] : [];
  });
  const owners = decisionAssignmentsOf(db, boundCards);
  let isWaitingApproval = false;
  let approvedTurn = -1;
  for (const row of bound) {
    const d = byId.get(row.decisionId);
    if (!d || owners.get(d.id) !== id) {
      continue;
    }
    const delivery = deliveryOf(d, now).state;
    if (delivery === "sent_back") {
      continue;
    }
    if (d.state === "open") {
      isWaitingApproval = true;
    } else if (
      d.state === "answered" &&
      d.answer &&
      d.answer.at >= since &&
      d.answer.options.includes(row.approveOption)
    ) {
      approvedTurn = Math.max(approvedTurn, row.turnId);
    }
  }
  const stoppedAtUsd = turns
    .filter((t) => t.id <= approvedTurn)
    .reduce((n, t) => n + t.usd, 0);
  return { isWaitingApproval, stoppedAtUsd, usd };
}

/**
 * Where assignment `s` stands against its spending stop (`spendingStopOf`), for a wake that is not his answer: `waits`
 * only while a visible spending-approval card of `s` is open awaiting his answer; a stop to ask at when what its turns
 * were billed, and `turnUsd` (a running turn's so far, `spendingStopInTurn`), reached the stop: one step past what it
 * had spent at the stop he last approved (`spentOf`), so a turn that overshot its stop still gets a whole step; null
 * otherwise.
 */
function spendingStopNow(
  db: Desk["db"],
  s: AssignmentRow,
  monthly: number | undefined,
  turnUsd = 0
): SpendingStop | "waits" | null {
  // An assignment on a matter since folded works on the matter it went into.
  const matter = readMergedInto()(s.matter_id ?? undefined);
  const instruction = budgetOf(matter);
  const spent = spentOf(db, s.id, instruction?.at);
  const usd = spent.usd + turnUsd;
  if (spent.isWaitingApproval) {
    return "waits";
  }
  const budget = instruction?.text;
  const step = spendingStopOf(monthly, false, budget);
  if (step === undefined || usd < spent.stoppedAtUsd + step) {
    return null;
  }
  const stop = spent.stoppedAtUsd + step;
  return {
    line: briefText("spending-stop.v1", [], {
      keepGoing: KEEP_GOING,
      next: (usd + step).toFixed(2),
      stop: stop.toFixed(2),
      stopHere: STOP_HERE,
      usd: usd.toFixed(2),
    }),
  };
}

/** A turn about to be claimed, as the spending gate reads it: its cause, and whether his answer to a card wakes it. */
export interface GatedTurn {
  cause: string;
  isHisAnswer: boolean;
}

/**
 * The spending stop before a turn starts, one table: his own words (his asks, `HIS_ASK_CAUSES`; his answer to a card)
 * and Life's compaction of a session are `exempt`; any other turn `waits` while its stop card is open, is a stop to ask
 * at (`SpendingStop`: the turn runs as `SPENDING_STOP`) once its work reached its stop, else null: it runs as it is.
 * Read at the claim, not the tick: a cap or month's amount changed meanwhile counts.
 */
export const spendingGateOf = (
  db: Desk["db"],
  s: AssignmentRow,
  turn: GatedTurn
): SpendingStop | "exempt" | "waits" | null =>
  turn.isHisAnswer ||
  turn.cause === COMPACTION ||
  HIS_ASK_CAUSES.includes(turn.cause)
    ? "exempt"
    : spendingStopNow(db, s, monthBudgetOf()?.monthly);

/**
 * The spending stop inside agent `agent`'s running turn (pi's extension asks after each tool call: `/spending`), `usd`
 * what the turn was billed so far: the stop's line, which ends the turn (the extension then runs only the door's tools,
 * for its notes and its card), when its assignment reached its stop, or the waiting line while its stop card is open;
 * null otherwise, and for his own words (his asks,
 * `HIS_ASK_CAUSES`, and his answer to the main session: its background turns stop like any agent's), no turn, or a
 * turn already stopped for spending. The turn keeps its cause and records `stopped_spending = 1` so its
 * `request_decision` call binds its card in `spending_stop_decision`.
 */
export function spendingStopInTurn({ db }: Desk, agent: string, usd: number) {
  const t = openTurn(db, agent);
  const s = t && assignmentOf(db, t.assignment_id);
  if (
    !(t && s) ||
    t.stopped_spending !== null ||
    HIS_ASK_CAUSES.includes(t.cause) ||
    (t.cause === "answer" && agentOf(db, agent)?.role === "main")
  ) {
    return null;
  }
  const stop = spendingStopNow(db, s, monthBudgetOf()?.monthly, usd);
  if (stop === "waits") {
    // His stop card is still open: a turn woken meanwhile (his answer to another card) does no work here but the
    // door's until he answers it, and binds no card (no `stopped_spending`).
    return briefText("spending-stop-waiting.v1");
  }
  if (!stop) {
    return null;
  }
  markTurnStoppedSpending(db, t.id);
  log("desk.turn", { agent, turn: t.id, what: "spending_stop.in_turn" });
  return stop.line;
}
