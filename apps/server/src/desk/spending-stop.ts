import { clock } from "../core/clock";
import { log } from "../core/log";
import {
  type AssignmentRow,
  agentOf,
  assignmentOf,
  assignmentOfCard,
  openTurn,
} from "../host/desk-read";
import { MOVE_NOTES } from "../host/move-read";
import { budgetOf, monthBudgetOf, spendingStopOf } from "../host/spending";
import { deliveryOf } from "../memory/decision-delivery";
import { decisionsNow } from "../memory/decisions";
import { readMatterBook } from "../memory/matters";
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

/** Whether a turn of cause `cause` may be held or ended at the spending stop: never a move's notes (it can ask no card, and the handover would wait on it). */
export const isStoppable = (cause: string) => cause !== MOVE_NOTES;

/**
 * What assignment `id` was billed across its turns, whether it currently awaits his answer on a visible
 * `spending_stop_card` owned by `id` (never a sent-back, withdrawn, lapsed, or missing card), and how many visible
 * `spending_stop_card`s of `id` he approved with their `approve_option` on or after `since` (a new budget instruction
 * starts its own count).
 */
function spentOf(db: Desk["db"], id: string, since = "") {
  const usd =
    db
      .query<{ usd: number }, [string]>(
        "select coalesce(sum(cost_usd), 0) + coalesce(sum(search_usd), 0) as usd from turn where assignment_id = ?"
      )
      .get(id)?.usd ?? 0;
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
  const instruction = budgetOf(
    s.matter_id ?? undefined,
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
    s.matter_id !== null &&
    (await readMatterBook(await readPeople(), dayNow())).some(
      (v) => v.id === s.matter_id && v.important
    );
  const step = spendingStopOf(monthly, isImportant, budget) ?? base;
  const stop = step * (spent.approvedStops + 1);
  return usd < stop
    ? null
    : {
        line: `This work has been billed ${usd.toFixed(2)} dollars, past its spending stop of ${stop.toFixed(2)}. End this turn with what you have and ask one card about the work, not the money ("Finding a clinic is taking longer than usual. Keep going?"), with two options: keep going, up to ${(stop + step).toFixed(2)} dollars, and stop here; what was spent and that new stop as its context's last line. Until it is answered, nothing wakes you but the answer. If he picks stop here, \`finish\` with what you have.`,
      };
}

/**
 * The spending stop inside agent `agent`'s running turn (pi's extension asks after each tool call: `/spending`), `usd`
 * what the turn was billed so far: the stop's line, which ends the turn (the extension then runs only the door's tools,
 * for its notes and its card), when its assignment reached its stop; null otherwise, and for the main session, no turn,
 * or a turn already stopped for spending. The turn keeps its cause and records `stopped_spending = 1` so its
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
    !(t && s && isStoppable(t.cause)) ||
    t.stopped_spending !== null ||
    agentOf(db, agent)?.role === "main"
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
