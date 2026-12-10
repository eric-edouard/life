import type { z } from "zod";
import { clock } from "../../core/clock";
import { DESK_AGENT } from "../../core/life-names";
import { decisionAssignmentsOf } from "../../desk-store/decision-owner-reads";
import type { AssignmentRow } from "../../desk-store/desk-read";
import { agentOf, assignmentOf, siblingOn } from "../../desk-store/desk-read";
import { countsAsAskedOf } from "../../desk-store/move-read";
import {
  askerStateOf,
  isDroppedOf,
} from "../../memory/decisions/agent-question-state";
import { agentQuestionsNow } from "../../memory/decisions/agent-questions";
import { requestDecision } from "../../memory/decisions/decision-ask";
import { agentDecisionOf } from "../../memory/decisions/decision-problems";
import type { DecisionRequest } from "../../memory/decisions/decision-request";
import { isPending } from "../../memory/decisions/draft-contest";
import type { Desk } from "../store/desk-writes";
import { markTurnHeard, recordDecisionOwner } from "../store/desk-writes";
import { decisionHomeOf } from "./decision-home";
import { recordSpendingStopDecision } from "./spending-stop";

// An assignment's cards: which are its, asking one (`request_decision`), reading one in a contest with its own
// (`read_decision`), and withdrawing them when it closes.

/** The cards of assignment `s.id`, else of every assignment agent `s.agent_id` holds (`decisionAssignmentsOf`): a card folded with its assignment is its new agent's. */
export function assignmentDecisionsOf(
  db: Desk["db"],
  s: { agent_id: string; id?: string },
  list: ReturnType<typeof agentQuestionsNow>
) {
  if (list.length === 0) {
    return [];
  }
  const mine = new Set(
    s.id
      ? [s.id]
      : db
          .query<{ id: string }, [string]>(
            "select id from assignment where agent_id = ?"
          )
          .all(s.agent_id)
          .map((r) => r.id)
  );
  if (mine.size === 0) {
    return [];
  }
  const owners = decisionAssignmentsOf(db, list);
  return list.filter((d) => mine.has(owners.get(d.id) ?? ""));
}

/** Assignment `s`'s cards open or waiting on another (`isPending`): one at a time per matter, any number besides. */
export const pendingDecisionsOf = (
  db: Desk["db"],
  s: Pick<AssignmentRow, "agent_id" | "id">,
  list = agentQuestionsNow()
) => assignmentDecisionsOf(db, s, list.filter(isPending));

/** Whether assignment `s` has a card he was asked (`countsAsAskedOf`): one handed out with neither card nor wait in time closes (`isDecisionOverdue`). */
export const hasAsked = (
  db: Desk["db"],
  s: Pick<AssignmentRow, "agent_id" | "id">,
  list = agentQuestionsNow()
) => assignmentDecisionsOf(db, s, list).some(countsAsAskedOf(db, s));

/** Withdraws the open cards of assignment `s`, or of every assignment of its agent when `s` names none (the desk asked them, as `desk`): it closed or its agent stopped, so no answer could reach them. */
export async function withdrawOpenDecisions(
  db: Desk["db"],
  s: { agent_id: string; id?: string },
  why: string
) {
  const pending = agentQuestionsNow().filter(isPending);
  for (const d of assignmentDecisionsOf(db, s, pending)) {
    // As the agent that asked it, a folded card's included: the desk checked it is this assignment's.
    // biome-ignore lint/performance/noAwaitInLoops: one append at a time
    await requestDecision(DESK_AGENT, {
      agent: d.agent,
      why,
      withdraw: d.id,
    });
  }
}

/**
 * `request_decision`: asks him as the desk, stamped with the agent's id and its session's link first, one open card
 * per matter (cards on other matters, or on none, never wait on it), filed under the assignment holding its subject's matter (`decisionHomeOf`, the woken one or another of its
 * agent's) and never on a step another assignment of its agent is anchored on (`siblingOn`); or withdraws one of this
 * assignment's own cards. `requestDecision` checks the rest, then hands the card's write to the desk's claim, which
 * writes it in one transaction with the row saying it is that assignment's (`card`, read by `assignmentOfDecision`): all
 * or, when any fails, none. The line names its assignment and matter, so a stop between the line and the commit leaves
 * the card its owner.
 */
export async function askDecision(
  desk: Desk,
  s: AssignmentRow,
  { keep, withdraw, why, ...ask }: z.infer<typeof DecisionRequest>,
  /** The door's: the preview's digest the agent saw, or null; the card is asked only on its match (`DecisionPreview`). */
  seen?: string | null
) {
  const { db } = desk;
  const id = s.agent_id;
  markTurnHeard(db, s);
  const isMine = (card?: string, of = s, list = agentQuestionsNow()) => {
    const found = card ? list.find((d) => d.id === card) : undefined;
    return found ? assignmentDecisionsOf(db, of, [found]).length > 0 : false;
  };
  if (withdraw) {
    const found = agentQuestionsNow().find((d) => d.id === withdraw);
    const card =
      found && assignmentDecisionsOf(db, s, [found]).length > 0
        ? found
        : undefined;
    if (!card) {
      throw new Error(
        `Not done: ${withdraw} is not a card of this turn's assignment (${s.id}).`
      );
    }
    return requestDecision(DESK_AGENT, { agent: card.agent, why, withdraw });
  }
  if (keep) {
    const all = agentQuestionsNow();
    const held = all.find((d) => d.id === keep)?.contests;
    if (!isMine(held, s, all)) {
      throw new Error(`Not done: ${keep} waits on no decision of ${s.id}.`);
    }
    return requestDecision(DESK_AGENT, { agent: id, keep, why });
  }
  const { home, matter, subject } = await decisionHomeOf(db, s, ask.subject);
  const link = agentOf(db, id)?.link;
  // He never answered: any agent's card that lapsed, and this assignment's own it withdrew (one Life withdrew is not his
  // silence); or he dropped it, whoever asked (`isDroppedOf`).
  const all = agentQuestionsNow();
  const own = new Set(assignmentDecisionsOf(db, home, all).map((d) => d.id));
  const { instructions, problem, sourceVersions } = agentDecisionOf(
    ask,
    all
      .map((d) => ({ ...d, state: askerStateOf(d, clock()) }))
      .filter((d) => d.state === "lapsed" || own.has(d.id) || isDroppedOf(d)),
    { isAsked: home.opened_by === "owner", matter }
  );
  if (problem) {
    throw new Error(`Not done: ${problem}.`);
  }
  const claim = (
    on: string | undefined,
    onMatter: string | undefined,
    decision: string,
    merging: string | undefined,
    write: (stamps: { assignment: string; sourceVersions?: string }) => void
  ) => {
    if (merging && !isMine(merging, home)) {
      throw new Error(`Not done: ${merging} is no decision of ${home.id}.`);
    }
    // One card at a time per matter, checked after every await; a merge's own card goes with it. Independent work
    // never waits on another's card (the tax card withdrawn for a bill's, 28 Nov 2026). Its assignment may have closed
    // or moved to another agent while the ask was read.
    const now = assignmentOf(db, home.id);
    if (!now || now.closed_at || now.agent_id !== home.agent_id) {
      throw new Error(`Not done: ${home.id} closed or moved; ask again.`);
    }
    const open =
      onMatter &&
      pendingDecisionsOf(db, home).find(
        // One past its deadline frees the slot: a new card on its matter takes its place (`supersededBy`).
        (d) =>
          d.matter === onMatter &&
          d.id !== merging &&
          askerStateOf(d, clock()) !== "lapsed"
      );
    if (open) {
      throw new Error(
        `Not done: ${id} already asks ${open.id} on this matter; withdraw it or wait for his answer.`
      );
    }
    const sibling = onMatter && siblingOn(db, home, onMatter);
    if (sibling) {
      throw new Error(
        `Not done: ${on} is ${sibling}'s, another assignment of yours: ask on it from its own turn.`
      );
    }
    db.transaction(() => {
      recordDecisionOwner(db, decision, home.id);
      if ("options" in ask) {
        recordSpendingStopDecision(db, decision, home, ask);
      }
      write({ assignment: home.id, sourceVersions });
    })();
  };
  return requestDecision(
    DESK_AGENT,
    {
      ...ask,
      agent: id,
      links: [...(link ? [link] : []), ...(ask.links ?? [])],
      ...(subject ? { subject } : {}),
    },
    undefined,
    undefined,
    { claim, instructions, prefer: matter, seen }
  );
}

/**
 * `read_decision`: a card in a contest with one of assignment `s`'s, as data: one waiting on its card (`draft.contested`),
 * or its own waiting card (`draft.kept`: the holder's why). Never one of another contest.
 */
export function readContestedDecision(
  { db }: Desk,
  s: AssignmentRow,
  id: string
) {
  const all = agentQuestionsNow();
  const d = all.find((x) => x.id === id);
  const held = d?.contests ? all.find((x) => x.id === d.contests) : undefined;
  const checked = [d, held].filter((x): x is NonNullable<typeof x> =>
    Boolean(x)
  );
  const mine = new Set(assignmentDecisionsOf(db, s, checked).map((x) => x.id));
  if (!(d && (mine.has(d.id) || mine.has(d.contests ?? "")))) {
    throw new Error(
      `Not done: ${id} is in no contest with a decision of ${s.id}.`
    );
  }
  return {
    asker: d.agent ?? d.asker,
    contests: d.contests ?? null,
    context: d.context,
    draft: d.draft ?? null,
    id,
    kept: d.kept?.why ?? null,
    options: d.options.map((o) => o.label),
    question: d.question,
    replaces: d.replaces ?? null,
    state: d.state,
    title: d.title,
  };
}
