import type { z } from "zod";
import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  siblingOn,
} from "../../agent-service-reads/agent-service-read";
import { countsAsAskedOf } from "../../agent-service-reads/move-read";
import {
  ownedRequestsOf,
  requestAssignmentsOf,
} from "../../agent-service-reads/owner-request-assignment-reads";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { notDone } from "../../core/refused";
import { isPending } from "../../memory/owner-requests/draft-contest";
import { agentRequestOf } from "../../memory/owner-requests/owner-request-problems";
import type { OwnerRequestSubmission } from "../../memory/owner-requests/request-submission";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  askerStateOf,
  isDroppedOf,
} from "../../memory/owner-requests/submitted-request-state";
import {
  agentQuestionsNow,
  readOpenSubmittedRequestsWithClosure,
  readSubmittedRequestsByIds,
} from "../../memory/owner-requests/submitted-requests";
import type { AgentService } from "../store/agent-service-writes";
import {
  markTurnHeard,
  recordRequestAssignment,
} from "../store/agent-service-writes";
import { readOwnerRequestHome } from "./owner-request-home";
import { recordSpendingStopRequest, spendingStopTurnOf } from "./spending-stop";

// An assignment's cards: which are its, asking one (`submit_request_for_owner`), reading one in a contest with its own
// (`read_contested_request`), and withdrawing them when it closes.

/**
 * The last tick cards per store (`tickCardsOf`), kept while the card index returns the same read (its files' stamp and
 * clock window unchanged) and every agent's card in it has its owner: an owner row is written with its card's line, so
 * only an unresolved owner (its agent's first assignment not yet opened) can change without the cards changing.
 */
const keptTickCards = new WeakMap<AgentService["db"], TickCards>();

/** The cards assignments `ids` own: their `decision_owner` rows, and the unsettled cards owned by the legacy rule (`TickCards`), each with its own. */
const ownedCardsOf = (
  db: AgentService["db"],
  ids: ReadonlySet<string>,
  cards: TickCards
): Map<string, string> => {
  const owned = new Map(
    ownedRequestsOf(db, [...ids]).map((r) => [r.decisionId, r.assignmentId])
  );
  for (const [card, assignment] of cards.owners) {
    if (ids.has(assignment) && !owned.has(card)) {
      owned.set(card, assignment);
    }
  }
  return owned;
};

/** The cards of assignment `s.id`, else of every assignment agent `s.agent_id` holds (`requestAssignmentsOf`): a card folded with its assignment is its new agent's. */
export function assignmentRequestsOf(
  db: AgentService["db"],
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
  const owners = requestAssignmentsOf(db, list);
  return list.filter((d) => mine.has(owners.get(d.id) ?? ""));
}

/** Assignment `s`'s cards open or waiting on another (`isPending`): one at a time per matter, any number besides. */
export const pendingOwnerRequestsOf = (
  db: AgentService["db"],
  s: Pick<AssignmentRow, "agent_id" | "id">,
  list = agentQuestionsNow()
) => assignmentRequestsOf(db, s, list.filter(isPending));

/** The tick's cards: every unsettled card with its cross-card closure (the card index's read, never the whole fold), and each one's owning assignment. */
export interface TickCards {
  all: readonly SubmittedRequestForOwner[];
  owners: ReadonlyMap<string, string>;
}

/** The tick's cards now (`TickCards`): built once while nothing changed, so the gate, the hand-out and an unchanged tick share one read. */
export const tickCardsOf = (
  db: AgentService["db"],
  now = clock()
): TickCards => {
  const { all } = readOpenSubmittedRequestsWithClosure(now);
  const kept = keptTickCards.get(db);
  if (kept?.all === all) {
    return kept;
  }
  const cards = { all, owners: requestAssignmentsOf(db, all) };
  if (all.every((d) => !d.agent || cards.owners.has(d.id))) {
    keptTickCards.set(db, cards);
  }
  return cards;
};

/**
 * The assignments among `rows` with a card he was asked (`countsAsAskedOf`): one handed out with neither card nor wait in
 * time closes (`isFirstRequestOrWaitOverdue`). Their cards (`ownedCardsOf`) are the tick's, else read by id: never the whole fold.
 */
export const askedAssignmentsOf = (
  db: AgentService["db"],
  rows: readonly Pick<AssignmentRow, "agent_id" | "id">[],
  cards: TickCards = tickCardsOf(db)
): Set<string> => {
  const owned = [...ownedCardsOf(db, new Set(rows.map((s) => s.id)), cards)];
  const unsettled = new Map(cards.all.map((d) => [d.id, d]));
  const settled = owned.flatMap(([card]) =>
    unsettled.has(card) ? [] : [card]
  );
  const read = new Map(
    readSubmittedRequestsByIds(settled).map((d) => [d.id, d] as const)
  );
  return new Set(
    rows.flatMap((s) => {
      const counts = countsAsAskedOf(db, s);
      return owned.some(([card, assignment]) => {
        const d = unsettled.get(card) ?? read.get(card);
        return assignment === s.id && d !== undefined && counts(d);
      })
        ? [s.id]
        : [];
    })
  );
};

/** Withdraws the open cards of assignment `s`, or of every assignment of its agent when `s` names none (the agent service asked them, as `desk`): it closed or its agent stopped, so no answer could reach them. */
export async function withdrawOpenRequests(
  db: AgentService["db"],
  s: { agent_id: string; id?: string },
  why: string
) {
  const pending = agentQuestionsNow().filter(isPending);
  for (const d of assignmentRequestsOf(db, s, pending)) {
    // As the agent that asked it, a folded card's included: the agent service checked it is this assignment's.
    // biome-ignore lint/performance/noAwaitInLoops: one append at a time
    await submitOwnerRequest(AGENT_SERVICE_ID, {
      agent: d.agent,
      why,
      withdraw: d.id,
    });
  }
}

/**
 * What a crash left after an assignment closed or an agent stopped (`reconcileAgentService`): each of his pending cards
 * whose owning assignment is closed, or whose agent is stopped, withdrawn as the live path would have; a card
 * withdrawn is pending no more, so a second run writes nothing. Bounded by his pending cards. The cards it reached.
 */
export const withdrawOrphanedRequests = async (
  db: AgentService["db"]
): Promise<string[]> => {
  const pending = agentQuestionsNow().filter(isPending);
  const owners = requestAssignmentsOf(db, pending);
  const orphans = pending.flatMap((d) => {
    const s = assignmentOf(db, owners.get(d.id) ?? "");
    const isStopped = agentOf(db, s?.agent_id ?? "")?.status === "stopped";
    const isClosed = Boolean(s?.closed_at);
    return isStopped || isClosed
      ? [{ d, why: isStopped ? "he stopped its agent" : "its agent finished" }]
      : [];
  });
  for (const { d, why } of orphans) {
    // biome-ignore lint/performance/noAwaitInLoops: one append at a time
    await submitOwnerRequest(AGENT_SERVICE_ID, {
      agent: d.agent,
      why,
      withdraw: d.id,
    });
  }
  return orphans.map(({ d }) => d.id);
};

/**
 * `submit_request_for_owner`: asks him as the agent service, stamped with the agent's id and its session's link first, one open card
 * per matter (cards on other matters, or on none, never wait on it), filed under the assignment holding its subject's matter (`readOwnerRequestHome`, the woken one or another of its
 * agent's) and never on a step another assignment of its agent is anchored on (`siblingOn`); or withdraws one of this
 * assignment's own cards. `submitOwnerRequest` checks the rest, then hands the card's write to the agent service's claim, which
 * writes it in one transaction with the row saying it is that assignment's (`card`, read by `assignmentOfOwnerRequest`): all
 * or, when any fails, none. The line names its assignment and matter, so a stop between the line and the commit leaves
 * the card its owner.
 */
export async function submitAgentRequest(
  agentService: AgentService,
  s: AssignmentRow,
  { keep, withdraw, why, ...ask }: z.infer<typeof OwnerRequestSubmission>,
  /** The agent tool server's: the preview's digest the agent saw, or null; the card is asked only on its match (`OwnerRequestPreview`). */
  seen?: string | null
) {
  const { db } = agentService;
  const id = s.agent_id;
  markTurnHeard(db, s);
  const isMine = (card?: string, of = s, list = agentQuestionsNow()) => {
    const found = card ? list.find((d) => d.id === card) : undefined;
    return found ? assignmentRequestsOf(db, of, [found]).length > 0 : false;
  };
  if (withdraw) {
    const found = agentQuestionsNow().find((d) => d.id === withdraw);
    const card =
      found && assignmentRequestsOf(db, s, [found]).length > 0
        ? found
        : undefined;
    if (!card) {
      throw new Error(
        `Not done: ${withdraw} is not a card of this turn's assignment (${s.id}).`
      );
    }
    return submitOwnerRequest(AGENT_SERVICE_ID, {
      agent: card.agent,
      why,
      withdraw,
    });
  }
  if (keep) {
    const all = agentQuestionsNow();
    const held = all.find((d) => d.id === keep)?.contests;
    if (!isMine(held, s, all)) {
      throw new Error(
        `Not done: ${keep} is not waiting on a request from assignment ${s.id}.`
      );
    }
    return submitOwnerRequest(AGENT_SERVICE_ID, { agent: id, keep, why });
  }
  const stop = "options" in ask ? spendingStopTurnOf(db, s) : undefined;
  const { home, matter, subject } = stop
    ? await readOwnerRequestHome(db, { ...s, matter_id: stop.matter_id })
    : await readOwnerRequestHome(db, s, ask.subject);
  const link = agentOf(db, id)?.link;
  // He never answered: any agent's card that lapsed, and this assignment's own it withdrew (one Life withdrew is not his
  // silence); or he dropped it, whoever asked (`isDroppedOf`).
  const all = agentQuestionsNow();
  const own = new Set(assignmentRequestsOf(db, home, all).map((d) => d.id));
  const { instructions, problem, sourceVersions } = agentRequestOf(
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
    if (stop && onMatter !== matter) {
      throw notDone("the approval must be on the stopped turn's matter.");
    }
    if (merging && !isMine(merging, home)) {
      throw new Error(
        `Not done: ${merging} is not a request from assignment ${home.id}.`
      );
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
      pendingOwnerRequestsOf(db, home).find(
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
      recordRequestAssignment(db, decision, home.id);
      if ("options" in ask) {
        recordSpendingStopRequest(db, home, ask, {
          decision,
          expectedTurn: stop?.id,
        });
      }
      write({ assignment: home.id, sourceVersions });
    })();
  };
  return submitOwnerRequest(
    AGENT_SERVICE_ID,
    {
      ...ask,
      agent: id,
      links: [...(link ? [link] : []), ...(ask.links ?? [])],
      ...(subject ? { subject: ask.subject ?? subject } : {}),
    },
    undefined,
    undefined,
    { claim, instructions, prefer: matter, seen }
  );
}

/**
 * `read_contested_request`: a request in a contest with one of assignment `s`'s, as data: one waiting on its card (`draft.contested`),
 * or its own waiting card (`draft.kept`: the holder's why). Never one of another contest.
 */
export function readContestedRequest(
  { db }: AgentService,
  s: AssignmentRow,
  id: string
) {
  const all = agentQuestionsNow();
  const d = all.find((x) => x.id === id);
  const held = d?.contests ? all.find((x) => x.id === d.contests) : undefined;
  const checked = [d, held].filter((x): x is NonNullable<typeof x> =>
    Boolean(x)
  );
  const mine = new Set(assignmentRequestsOf(db, s, checked).map((x) => x.id));
  if (!(d && (mine.has(d.id) || mine.has(d.contests ?? "")))) {
    throw new Error(
      `Not done: ${id} is not in a contest with a request from assignment ${s.id}.`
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
