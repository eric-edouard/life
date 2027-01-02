import { rolePolicyOf } from "../../agent-service-reads/agent-role-policy";
import type {
  AssignmentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  MAX_ACTIVE,
  openTurn,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import {
  assignmentSpendOf,
  spendStampOf,
} from "../../agent-service-reads/agent-service-turn-reads";
import { requestAssignmentsOf } from "../../agent-service-reads/owner-request-assignment-reads";
import {
  HIS_ASK_CAUSES,
  SPENDING_STOP,
} from "../../agent-service-reads/turn-event-reads";
import { BoundedCache } from "../../core/cached";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { notDone } from "../../core/refused";
import {
  budgetOf,
  monthBudgetOf,
  spendingStopOf,
} from "../../host/health/spending";
import { readMergedInto } from "../../memory/matters/matter-index-reads";
import { deliveryOf } from "../../memory/owner-requests/owner-request-delivery";
import { readSubmittedRequestsByIds } from "../../memory/owner-requests/submitted-requests";
import { briefText } from "../../models/prompt-parts";
import type { AgentService } from "../store/agent-service-writes";
import {
  markTurnStoppedSpending,
  upsertSpendingStopRequestLink,
} from "../store/turn-writes";

// Per-assignment spending-stop evaluation and wait binding (`spending_stop_request`): holds non-answer wakes only while
// a visible approval card for this exact assignment is open, and raises the stop only on his visible approval of that
// card's `approve_option` since the latest budget instruction.

/** A wake at the spending stop, with what the agent service tells the agent. */
export interface SpendingStop {
  line: string;
}

/** The spending card's options, by fixed id whatever their labels' language: his "keep going" raises the stop one step. */
const KEEP_GOING = "keep_going";
const STOP_HERE = "stop_here";

/** A stop belongs to the assignment and matter the running turn claimed. */
export const spendingStopTurnOf = (
  db: AgentService["db"],
  s: AssignmentRow
): TurnRow | undefined => {
  const turn = openTurn(db, s.agent_id);
  return turn &&
    turn.assignment_id === s.id &&
    (turn.cause === SPENDING_STOP || turn.stopped_spending !== null)
    ? turn
    : undefined;
};

/** Recheck the stop after card resolution, inside the card transaction. */
export function recordSpendingStopRequest(
  db: AgentService["db"],
  home: AssignmentRow,
  ask: { options?: readonly { id: string }[] },
  {
    expectedTurn,
    requestId,
  }: { expectedTurn: number | undefined; requestId: string }
): void {
  const turn = spendingStopTurnOf(db, home);
  if (turn?.id !== expectedTurn) {
    throw notDone("the spending stop changed while asking.");
  }
  if (turn === undefined || ask.options === undefined) {
    return;
  }
  if (!ask.options.some((o) => o.id === KEEP_GOING)) {
    throw new Error(
      `Not done: at the spending stop, the card's options are \`${KEEP_GOING}\` and \`${STOP_HERE}\`.`
    );
  }
  upsertSpendingStopRequestLink(db, {
    approveOption: KEEP_GOING,
    askedAt: clock().toISOString(),
    assignmentId: home.id,
    requestId,
    turnId: turn.id,
  });
}

type SpendScope = Pick<AssignmentRow, "id" | "matter_id">;

interface CachedAssignmentSpend {
  matter: string | null;
  stamp: string;
  through: number;
  totals: ReturnType<typeof assignmentSpendOf>;
}
// One aggregate per active assignment, owned by its agent service connection; historical turn rows are never cached.
const spentAssignments = new WeakMap<
  AgentService["db"],
  BoundedCache<string, CachedAssignmentSpend>
>();
const readAssignmentSpend = (
  db: AgentService["db"],
  { id, matter_id: matter }: SpendScope,
  o: { stamp: string; through?: number }
): ReturnType<typeof assignmentSpendOf> => {
  const cache =
    spentAssignments.get(db) ??
    new BoundedCache<string, CachedAssignmentSpend>(MAX_ACTIVE);
  spentAssignments.set(db, cache);
  const through = o.through ?? -1;
  const previous = cache.get(id);
  if (
    previous?.matter === matter &&
    previous.stamp === o.stamp &&
    previous.through === through
  ) {
    return previous.totals;
  }
  const totals = assignmentSpendOf(db, id, through, matter);
  cache.set(id, { matter, stamp: o.stamp, through, totals });
  return totals;
};

/**
 * What assignment `id` cost on this matter (billed, else its models' list price), whether it currently awaits his answer on a visible
 * `spending_stop_request` owned by `id` (never a sent-back, withdrawn, lapsed, or missing card), and `stoppedAtUsd`:
 * what it had spent through the stopped turn of the latest visible card he approved with its `approve_option` on or
 * after `since` (0 with none; a new budget instruction starts afresh).
 */
function spentOf(db: AgentService["db"], scope: SpendScope, since?: string) {
  const { bound, stamp } = spendStampOf(db, scope.id, scope.matter_id);
  if (bound.length === 0) {
    return {
      isWaitingApproval: false,
      ...readAssignmentSpend(db, scope, { stamp }),
    };
  }
  const now = clock();
  const byId = new Map(
    readSubmittedRequestsByIds(
      bound.map((row) => row.requestId),
      now
    ).map((d) => [d.id, d])
  );
  const boundCards = bound.flatMap((row) => {
    const d = byId.get(row.requestId);
    return d ? [d] : [];
  });
  const owners = requestAssignmentsOf(db, boundCards);
  let isWaitingApproval = false;
  let approvedTurn = -1;
  for (const row of bound) {
    const d = byId.get(row.requestId);
    if (
      !d ||
      owners.get(d.id) !== scope.id ||
      (since !== undefined && Date.parse(row.askedAt) < Date.parse(since))
    ) {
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
      (since === undefined || Date.parse(d.answer.at) >= Date.parse(since)) &&
      d.answer.options.includes(row.approveOption)
    ) {
      approvedTurn = Math.max(approvedTurn, row.turnId);
    }
  }
  return {
    isWaitingApproval,
    ...readAssignmentSpend(db, scope, { stamp, through: approvedTurn }),
  };
}

/**
 * Where assignment `s` stands against its spending stop (`spendingStopOf`), for a wake that is not his answer: `waits`
 * only while a visible spending-approval card of `s` is open awaiting his answer; a stop to ask at when what its turns
 * were billed, and `turnUsd` (a running turn's so far, `spendingStopInTurn`), reached the stop: one step past what it
 * had spent at the stop he last approved (`spentOf`), so a turn that overshot its stop still gets a whole step; null
 * otherwise.
 */
function spendingStopNow(
  db: AgentService["db"],
  s: SpendScope,
  monthly: number | undefined,
  turnUsd = 0
): SpendingStop | "waits" | null {
  // An assignment on a matter since folded works on the matter it went into.
  const matter = readMergedInto()(s.matter_id ?? undefined);
  const instruction = budgetOf(matter);
  const spent = spentOf(db, s, instruction?.at);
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
  return spendingStopMessageOf(usd, stop, step);
}

/** The stop card instructions for the actual spend, threshold and next allowance. */
export const spendingStopMessageOf = (
  usd: number,
  stop: number,
  step: number
): SpendingStop => ({
  line: briefText("spending-stop.v2", [], {
    keepGoing: KEEP_GOING,
    next: (usd + step).toFixed(2),
    stop: stop.toFixed(2),
    stopHere: STOP_HERE,
    usd: usd.toFixed(2),
  }),
});

/** A turn about to be claimed, as the spending gate reads it: its cause, and whether his answer to a card wakes it. */
export interface GatedTurn {
  cause: string;
  isHisAnswer: boolean;
}

/**
 * The spending stop before a turn starts, one table: his own words (his asks, `HIS_ASK_CAUSES`; his answer to a card)
 * are `exempt`; any other turn `waits` while its stop card is open, is a stop to ask
 * at (`SpendingStop`: the turn runs as `SPENDING_STOP`) once its work reached its stop, else null: it runs as it is.
 * Read at the claim, not the tick: a cap or month's amount changed meanwhile counts.
 */
export const spendingGateOf = (
  db: AgentService["db"],
  s: AssignmentRow,
  turn: GatedTurn
): SpendingStop | "exempt" | "waits" | null =>
  turn.isHisAnswer || HIS_ASK_CAUSES.includes(turn.cause)
    ? "exempt"
    : spendingStopNow(db, s, monthBudgetOf()?.monthly);

/**
 * The spending stop inside agent `agent`'s running turn (pi's extension asks after each tool call: `/spending`), `usd`
 * what the turn was billed so far: the stop's line, which ends the turn (the extension then runs only the registered agent tools,
 * for its notes and its card), when its assignment reached its stop, or the waiting line while its stop card is open;
 * null otherwise, and for his own words (his asks,
 * `HIS_ASK_CAUSES`, and his answer to the main session), no turn, or a
 * turn already stopped for spending. The turn keeps its cause and records `stopped_spending = 1` so its
 * `submit_request_for_owner` call binds its card in `spending_stop_request`.
 */
export function spendingStopInTurn(
  { db }: AgentService,
  agent: string,
  usd: number,
  boundTurnId?: number
) {
  const t =
    boundTurnId === undefined
      ? openTurn(db, agent)
      : (() => {
          const row = turnOf(db, boundTurnId);
          return row && row.ended_at === null && row.agent_id === agent
            ? row
            : null;
        })();
  const role = agentOf(db, agent)?.role;
  if (
    !t ||
    t.stopped_spending !== null ||
    HIS_ASK_CAUSES.includes(t.cause) ||
    (t.cause === "answer" && role === "main") ||
    // Reserved non-main roles cannot submit a spending-stop card.
    rolePolicyOf(role)?.bypassSpendingStop === true
  ) {
    return null;
  }
  const stop = spendingStopNow(
    db,
    { id: t.assignment_id, matter_id: t.matter_id },
    monthBudgetOf()?.monthly,
    usd
  );
  if (stop === "waits") {
    // Until he answers the open spending request, only registered agent tools may run.
    // A wake for another answer binds no new request (no `stopped_spending`).
    return spendingStopWaitingMessage();
  }
  if (!stop) {
    return null;
  }
  markTurnStoppedSpending(db, t.id);
  log("agent-service.turn", {
    agent,
    turn: t.id,
    what: "spending_stop.in_turn",
  });
  return stop.line;
}

export const spendingStopWaitingMessage = () =>
  briefText("spending-stop-waiting.v2");
