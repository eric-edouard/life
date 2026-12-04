import { clock } from "../core/clock";
import { log } from "../core/log";
import {
  type AssignmentRow,
  agentOf,
  assignmentOf,
  assignmentOfCard,
  HIS_ASK_CAUSES,
  openTurn,
  SPENDING_STOP,
} from "../host/desk-read";
import { assignmentTurnsOf } from "../host/desk-turn-reads";
import { budgetOf, monthBudgetOf, spendingStopOf } from "../host/spending";
import { deliveryOf } from "../memory/decision-delivery";
import { decisionsNow } from "../memory/decisions";
import { readMatterNow } from "../memory/matter-folds";
import { readMatterBook } from "../memory/matters";
import { spendOfTurn, type TurnSpent } from "../memory/spends";
import { readPeople } from "../memory/who";
import { dayNow } from "../memory/zones";
import type { Desk } from "./desk-store";

// Per-assignment spending-stop evaluation and wait binding (`spending_stop_card`): holds non-answer wakes only while
// a visible approval card for this exact assignment is open, and raises the stop only on his visible approval of that
// card's `approve_option` since the latest budget instruction.

/** A wake at the spending stop, with what the desk tells the agent. */
export interface SpendingStop {
  line: string;
}

const SPENDING_STOP_DECLINE = /\b(stop|cancel|drop|no|don't|abort|halt)\b/i;

/**
 * Picks the "keep going" (spending-approval) option id of a spending-stop card: prefers `recommended` when it is not a
 * stop/drop/ends option, else the first non-stop option; null if none clearly authorizes continuing.
 */
function spendingApproveOptionOf(
  options: readonly {
    ends?: string;
    icon?: string;
    id: string;
    label: string;
  }[],
  recommended?: string
): string | null {
  const isStop = (o: {
    ends?: string;
    icon?: string;
    id: string;
    label: string;
  }) =>
    Boolean(o.ends) ||
    o.icon === "no" ||
    o.icon === "drop" ||
    SPENDING_STOP_DECLINE.test(o.label) ||
    SPENDING_STOP_DECLINE.test(o.id);
  const nonStop = options.filter((o) => !isStop(o));
  if (nonStop.length === 0) {
    return null;
  }
  const rec = recommended
    ? nonStop.find((o) => o.id === recommended)
    : undefined;
  return (rec ?? nonStop[0])?.id ?? null;
}

/**
 * Binds decision `decision` in `spending_stop_card` when `agentId`'s open turn on `assignmentId` is at a spending stop
 * (`SPENDING_STOP` or `stopped_spending`). Called inside `askDecision`'s card transaction so `spending_stop_card` has
 * one module owner.
 */
export function recordSpendingStopCard(
  db: Desk["db"],
  decision: string,
  home: { agent_id: string; id: string },
  ask: {
    options?: readonly {
      ends?: string;
      icon?: string;
      id: string;
      label: string;
    }[];
    recommended?: string;
  }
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
  const approveOption = spendingApproveOptionOf(ask.options, ask.recommended);
  if (approveOption) {
    db.run(
      "insert or replace into spending_stop_card (decision_id, assignment_id, turn_id, approve_option, asked_at) values (?, ?, ?, ?, ?)",
      [decision, home.id, turn.id, approveOption, clock().toISOString()]
    );
  }
}

/** What turn `t` cost: what its provider billed (pi on OpenRouter, its searches too), else its model's list price (a plan's runtime: Claude, Codex). */
const turnUsdOf = (t: TurnSpent) =>
  (t.cost_usd ?? spendOfTurn(t).equivalentUsd ?? 0) + (t.search_usd ?? 0);

/**
 * What assignment `id` cost across its turns (billed, else its models' list price), whether it currently awaits his answer on a visible
 * `spending_stop_card` owned by `id` (never a sent-back, withdrawn, lapsed, or missing card), and how many visible
 * `spending_stop_card`s of `id` he approved with their `approve_option` on or after `since` (a new budget instruction
 * starts its own count).
 */
function spentOf(db: Desk["db"], id: string, since = "") {
  const usd = assignmentTurnsOf(db, id).reduce((n, t) => n + turnUsdOf(t), 0);
  const bound = db
    .query<{ approve_option: string; decision_id: string }, [string]>(
      "select decision_id, approve_option from spending_stop_card where assignment_id = ?"
    )
    .all(id);
  if (bound.length === 0) {
    return { approvedStops: 0, isWaitingApproval: false, usd };
  }
  const now = clock();
  const byId = new Map(decisionsNow(now).map((d) => [d.id, d]));
  let isWaitingApproval = false;
  let approvedStops = 0;
  for (const row of bound) {
    const d = byId.get(row.decision_id);
    if (!d || assignmentOfCard(db, d) !== id) {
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
      d.answer.options.includes(row.approve_option)
    ) {
      approvedStops += 1;
    }
  }
  return { approvedStops, isWaitingApproval, usd };
}

/**
 * Where assignment `s` stands against its spending stop (`spendingStopOf`), for a wake that is not his answer: `waits`
 * only while a visible spending-approval card of `s` is open awaiting his answer; a stop to ask at when what its turns
 * were billed, and `turnUsd` (a running turn's so far, `spendingStopInTurn`), reached the stop again (each visible
 * approval of its `approve_option` gives it one more step); null otherwise.
 */
export async function spendingStopNow(
  db: Desk["db"],
  s: AssignmentRow,
  monthly: number | undefined,
  turnUsd = 0
): Promise<SpendingStop | "waits" | null> {
  // An assignment on a matter since folded works on the matter it went into.
  const matter = readMatterNow()(s.matter_id ?? undefined);
  const instruction = budgetOf(
    matter,
    s.matter_id ? undefined : (agentOf(db, s.agent_id)?.project ?? undefined)
  );
  const spent = spentOf(db, s.id, instruction?.at);
  const usd = spent.usd + turnUsd;
  if (spent.isWaitingApproval) {
    return "waits";
  }
  const budget = instruction?.text;
  const base = spendingStopOf(monthly, false, budget);
  if (base === undefined || usd < base * (spent.approvedStops + 1)) {
    return null;
  }
  // Read only at the stop: whether he marked its matter important, which triples it.
  const isImportant =
    !budget &&
    matter !== undefined &&
    (await readMatterBook(await readPeople(), dayNow())).some(
      (v) => v.id === matter && v.important
    );
  const step = spendingStopOf(monthly, isImportant, budget) ?? base;
  const stop = step * (spent.approvedStops + 1);
  return usd < stop
    ? null
    : {
        line: `This work has used ${usd.toFixed(2)} dollars (billed, or at list price on a plan), past its spending stop of ${stop.toFixed(2)}. End this turn with what you have and ask one card about the work, not the money ("Finding a clinic is taking longer than usual. Keep going?"), with two options: keep going, up to ${(stop + step).toFixed(2)} dollars, and stop here; what was spent and that new stop as its context's last line. Until it is answered, nothing wakes you but the answer. If he picks stop here, \`finish\` with what you have.`,
      };
}

/**
 * The spending stop inside agent `agent`'s running turn (pi's extension asks after each tool call: `/spending`), `usd`
 * what the turn was billed so far: the stop's line, which ends the turn (the extension then runs only the door's tools,
 * for its notes and its card), when its assignment reached its stop; null otherwise, and for his own words (his asks,
 * `HIS_ASK_CAUSES`, and his answer to the main session: its background turns stop like any agent's), no turn, or a
 * turn already stopped for spending. The turn keeps its cause and records `stopped_spending = 1` so its
 * `request_decision` call binds its card in `spending_stop_card`.
 */
export async function spendingStopInTurn(
  { db }: Desk,
  agent: string,
  usd: number
) {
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
  const stop = await spendingStopNow(db, s, monthBudgetOf()?.monthly, usd);
  if (!stop || stop === "waits") {
    return null;
  }
  db.run("update turn set stopped_spending = 1 where id = ?", [t.id]);
  log("desk.turn", { agent, turn: t.id, what: "spending_stop.in_turn" });
  return stop.line;
}
