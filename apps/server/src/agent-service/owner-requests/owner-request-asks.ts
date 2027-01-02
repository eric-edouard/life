import type { z } from "zod";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { readAssignmentPower } from "../../agent-service-reads/assignment-power";
import { siblingOn } from "../../agent-service-reads/assignment-reads";
import { lastToldAtOf } from "../../agent-service-reads/forwarded-ask-reads";
import { requestAssignmentsOf } from "../../agent-service-reads/owner-request-assignment-reads";
import { isRequestedAssignment } from "../../agent-service-reads/requested-work";
import {
  isOpenTurnById,
  MAIN_ASK,
} from "../../agent-service-reads/turn-event-reads";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { notDone } from "../../core/refused";
import { isOnlyWhatHeAsks, requestedWorkSince } from "../../core/settings";
import { MAIN_QUESTION } from "../../events/events";
import { adminRunProblem } from "../../host/acts/admin-readiness";
import { callCheckout, CheckoutRequest } from "../../host/acts/checkout-call";
import type { StoredDraft } from "../../memory/asks/draft";
import { deletionsNow } from "../../memory/corrections/corrections";
import { effectOf } from "../../memory/matters/instructions";
import { isClosedMatterNow } from "../../memory/matters/matter-events";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import type { AgentChecks } from "../../memory/needs-owner/submit-owner-request";
import {
  cardsSeenNow,
  submitOwnerRequest,
} from "../../memory/needs-owner/submit-owner-request";
import { isPending } from "../../memory/owner-requests/draft-contest";
import { isStandingSendHold } from "../../memory/owner-requests/owner-request-delivery";
import {
  agentRequestOf,
  askFieldsProblemOf,
  requestInstructionsOf,
  withDraftPerson,
} from "../../memory/owner-requests/owner-request-problems";
import type { OwnerRequestSubmission } from "../../memory/owner-requests/request-submission";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  isDiscardedOf,
  isDroppedOf,
} from "../../memory/owner-requests/submitted-request-state";
import {
  agentQuestionsNow,
  readOpenSubmittedRequestsWithClosure,
  readSubmittedRequestById,
} from "../../memory/owner-requests/submitted-requests";
import { readPeople } from "../../memory/people/read-people";
import type { AgentService } from "../store/agent-service-writes";
import { owedNow } from "../store/handed-results";
import { markTurnHeard } from "../store/turn-writes";
import { answeredAskProblemOf, isStandingAskCard } from "./answered-ask";
import { readOwnerRequestHome } from "./owner-request-home";
import { resolveReviewFilesForTurn } from "./owner-request-review-files";
import { recordSpendingStopRequest, spendingStopTurnOf } from "./spending-stop";

// An assignment's cards: which are its, asking one (`submit_request_for_owner`), reading one in a contest with its own
// (`read_contested_request`), and withdrawing them when it closes.

/**
 * The last tick cards per store (`tickCardsOf`), kept while the card index returns the same read (its files' stamp and
 * clock window unchanged) and every agent's card in it has its owner: an owner row is written with its card's line, so
 * only an unresolved owner (its agent's first assignment not yet opened) can change without the cards changing.
 */
const keptTickCards = new WeakMap<AgentService["db"], TickCards>();

const isWithdrawable = (d: Pick<SubmittedRequestForOwner, "state">): boolean =>
  isPending(d) || d.state === "held";

/** Whether the owner manually edited this draft or has an active revision ask on it. */
const hasOwnerSteering = (
  d: Pick<SubmittedRequestForOwner, "changed" | "handEditedAt" | "revision">
): boolean =>
  d.handEditedAt !== undefined ||
  d.revision !== undefined ||
  d.changed?.includes("edit:hand") === true;

/** Whether card `d` on canonical matter `canonical` belongs to the current requests-only period (`since`) rather than pre-period suspended work. */
const isRequestedCard = (
  db: AgentService["db"],
  d: Pick<SubmittedRequestForOwner, "at">,
  owner: AssignmentRow | null,
  canonical: string,
  matterNow: (id: string) => string,
  since: string
): boolean =>
  Date.parse(d.at) >= Date.parse(since) ||
  (owner !== null &&
    owner.matter_id !== null &&
    matterNow(owner.matter_id) === canonical &&
    isRequestedAssignment(db, owner, since));

const isDurableMatterCard = (
  db: AgentService["db"],
  d: Pick<
    SubmittedRequestForOwner,
    "at" | "changed" | "handEditedAt" | "matter" | "revision" | "state"
  >,
  assignmentId: string | undefined,
  matterNow: (id: string) => string = readMergedInto(),
  deletions = deletionsNow()
): boolean => {
  if (d.state === "held" || assignmentId === undefined) {
    return false;
  }
  const owner = assignmentOf(db, assignmentId);
  const matterId = d.matter ?? owner?.matter_id ?? undefined;
  if (matterId === undefined || matterId === "") {
    return false;
  }
  // Preserve manual owner edits and active owner revisions.
  if (hasOwnerSteering(d)) {
    return true;
  }
  const canonical = matterNow(matterId);
  const stored = readMatterById(canonical, deletions);
  // Require affirmative closure: unavailable (`null`), missing (`undefined`), active, or merged keeps the card.
  if (!isClosedMatterNow(stored)) {
    return true;
  }
  // Under requests-only, keep pre-period suspended cards and pre-period closures intact.
  const since = requestedWorkSince();
  if (since !== undefined) {
    return (
      stored.closed?.at === undefined ||
      Date.parse(stored.closed.at) < Date.parse(since) ||
      !isRequestedCard(db, d, owner, canonical, matterNow, since)
    );
  }
  return false;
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
    typeof s.id === "string" && s.id !== ""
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

/** Assignment `s`'s cards open or waiting on another (`isPending`), any number on a matter or across matters. */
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

/** The tick's cards now (`TickCards`): built once while nothing changed, so the gate, automatic assignment and an unchanged tick share one read. */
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
  if (all.every((d) => (d.agent ?? "") === "" || cards.owners.has(d.id))) {
    keptTickCards.set(db, cards);
  }
  return cards;
};

/** Withdraws the open, waiting, or delivery-held cards of assignment `s`, or of every assignment of its agent when `s` names none (the agent service asked them, as `agent_service`): it closed or its agent stopped, so no answer could reach them. Delivered Matter cards outlive a disposable runtime stop or compute end. */
export async function withdrawOpenRequests(
  db: AgentService["db"],
  s: { agent_id: string; id?: string },
  why: string,
  opts?: { isKeepingDeliveredMatter?: boolean }
) {
  const pending = agentQuestionsNow().filter(isWithdrawable);
  const isKeeping = opts?.isKeepingDeliveredMatter ?? s.id === undefined;
  const owners = isKeeping ? requestAssignmentsOf(db, pending) : undefined;
  const deletions = isKeeping ? deletionsNow() : undefined;
  const matterNow = deletions ? readMergedInto(deletions) : undefined;
  for (const d of assignmentRequestsOf(db, s, pending)) {
    if (
      !(
        owners &&
        isDurableMatterCard(db, d, owners.get(d.id), matterNow, deletions)
      )
    ) {
      // As the agent that asked it, a folded card's included: the agent service checked it is this assignment's.
      await submitOwnerRequest(AGENT_SERVICE_ID, {
        agent: d.agent,
        why,
        withdraw: d.id,
      });
    }
  }
}

/**
 * Withdraws non-owner-steered open, waiting, or delivery-held agent cards whose Matter is affirmatively closed
 * (`isClosedMatterNow`), preserving open/closing/merged/missing/unavailable Matters, manual edits, active owner
 * revisions, and matters deferred for unread owner words. Under `since` (`requestedWorkSince`), withdraws only
 * in-period requested cards whose closure is at or after `since`.
 */
export async function withdrawClosedMatterRequests(
  db: AgentService["db"],
  opts: {
    cards?: TickCards;
    deferredMatters?: ReadonlySet<string>;
    since?: string;
  } = {}
): Promise<string[]> {
  const all = opts.cards?.all ?? readOpenSubmittedRequestsWithClosure().all;
  const candidates = all.filter(
    (d) =>
      isWithdrawable(d) &&
      d.asker === AGENT_SERVICE_ID &&
      d.matter !== undefined &&
      !hasOwnerSteering(d)
  );
  if (candidates.length === 0) {
    return [];
  }
  const deletions = deletionsNow();
  const matterNow = readMergedInto(deletions);
  const { since } = opts;
  const sinceMs = since === undefined ? undefined : Date.parse(since);
  const owners =
    since === undefined
      ? undefined
      : (opts.cards?.owners ?? requestAssignmentsOf(db, candidates));
  const stale: { d: SubmittedRequestForOwner; why: string }[] = [];
  for (const d of candidates) {
    const canonical = matterNow(d.matter ?? "");
    if (opts.deferredMatters?.has(canonical) === true) {
      continue;
    }
    const stored = readMatterById(canonical, deletions);
    // Unavailable log: fail safe and withdraw nothing.
    if (stored === null) {
      return [];
    }
    // Missing (`undefined`, e.g. stale snapshot), active, or merged matter is not affirmative evidence of closure.
    if (!isClosedMatterNow(stored)) {
      continue;
    }
    if (since !== undefined && sinceMs !== undefined) {
      const ownerId = owners?.get(d.id);
      const owner = ownerId === undefined ? null : assignmentOf(db, ownerId);
      if (
        stored.closed?.at === undefined ||
        Date.parse(stored.closed.at) < sinceMs ||
        !isRequestedCard(db, d, owner, canonical, matterNow, since)
      ) {
        continue;
      }
    }
    stale.push({
      d,
      why:
        stored.closed?.ending === "dropped"
          ? "its matter was dropped"
          : "its matter is done",
    });
  }
  for (const { d, why } of stale) {
    await submitOwnerRequest(AGENT_SERVICE_ID, {
      agent: d.agent,
      why,
      withdraw: d.id,
    });
  }
  return stale.map(({ d }) => d.id);
}

/**
 * What a crash left after an assignment closed or an agent stopped (`reconcileAgentService`): each of his pending or
 * delivery-held cards whose owning assignment is closed, or whose agent is stopped, withdrawn as the live path would
 * have; delivered Matter cards outlive disposable compute assignments and stay addressable across restarts while their
 * Matter stays open.
 */
export const withdrawOrphanedRequests = async (
  db: AgentService["db"]
): Promise<string[]> => {
  const pending = agentQuestionsNow().filter(isWithdrawable);
  const owners = requestAssignmentsOf(db, pending);
  const deletions = pending.length > 0 ? deletionsNow() : undefined;
  const matterNow = deletions ? readMergedInto(deletions) : undefined;
  const orphans = pending.flatMap((d) => {
    if (d.runtimeApproval !== undefined) {
      const turnId = d.runtimeApproval.turnId;
      return turnId !== undefined && isOpenTurnById(db, turnId)
        ? []
        : [
            {
              asker: d.asker,
              d,
              why: "its turn ended on restart",
            },
          ];
    }
    const ownerId = owners.get(d.id);
    if (isDurableMatterCard(db, d, ownerId, matterNow, deletions)) {
      return [];
    }
    const s = assignmentOf(db, ownerId ?? "");
    const isStopped = agentOf(db, s?.agent_id ?? "")?.status === "stopped";
    const isClosed = Boolean(s?.closed_at);
    return isStopped || isClosed
      ? [
          {
            asker: AGENT_SERVICE_ID,
            d,
            why: isStopped ? "he stopped its agent" : "its agent finished",
          },
        ]
      : [];
  });
  for (const { asker, d, why } of orphans) {
    await submitOwnerRequest(asker, {
      agent: d.agent,
      why,
      withdraw: d.id,
    });
  }
  return orphans.map(({ d }) => d.id);
};

/** The turns whose cards follow what he just did (his answer, his question, his ask): his level and moment never hold them. */
export const FOLLOW_UP_CAUSES: ReadonlySet<string> = new Set([
  "answer",
  MAIN_QUESTION,
  MAIN_ASK,
]);

/** Why card `id`, just asked on `assignment` naming no ask of his, won't notify him under his Only what I ask, and what would; nothing when it may. */
const quietNoteOf = async (
  db: AgentService["db"],
  assignment: string,
  id: string,
  cause: string | undefined
): Promise<{ quiet?: string }> => {
  const d = isOnlyWhatHeAsks() ? readSubmittedRequestById(id) : undefined;
  if (
    d === undefined ||
    d.answersAsk !== undefined ||
    d.push === "none" ||
    d.delivered?.verdict === "deliver" ||
    isStandingSendHold(d.delivered) ||
    FOLLOW_UP_CAUSES.has(cause ?? "") ||
    isStandingAskCard(db, d) ||
    effectOf(
      requestInstructionsOf(withDraftPerson(await readPeople(), d)),
      "interrupt",
      "quiet"
    ) === true
  ) {
    return {};
  }
  const owed = owedNow(db, assignment).map((r) => r.record.ask);
  return {
    quiet: `Waits quietly in Life: only what the owner asked for notifies now.${
      owed.length === 0
        ? ""
        : ` If it answers the owner's ask (${owed.join(", ")}), withdraw it and ask again with \`answersAsk\`.`
    }`,
  };
};

/**
 * `submit_request_for_owner`: asks him as the agent service, stamped with the agent's id and its session's link first, filed under the assignment holding its subject's matter (`readOwnerRequestHome`, the woken one or another of its
 * agent's) and never on a step another assignment of its agent is anchored on (`siblingOn`); or withdraws one of this
 * agent's own unedited cards on a full-power turn. `submitOwnerRequest` checks the rest, then hands the card's write to the agent service's claim, which
 * writes it in one transaction with the row saying it is that assignment's (`card`, read by `assignmentOfOwnerRequest`): all
 * or, when any fails, none. The line names its assignment and matter, so a stop between the line and the commit leaves
 * the card its owner.
 */
export async function submitAgentRequest(
  agentService: AgentService,
  s: AssignmentRow,
  { keep, withdraw, why, ...ask }: z.infer<typeof OwnerRequestSubmission>,
  /** Agent acknowledged a recent-owner-mail warning and still wants to submit this mail draft. */
  isRecentMailAcknowledged?: boolean,
  /** Internal options: `verifiesOwner` for `request_owner_face_id`, `power` from the live turn credential. */
  options?: {
    isStandingSend?: (card: Omit<SubmittedRequestForOwner, "state">) => boolean;
    power?: "full" | "reads";
    requestId?: string;
    verifiesOwner?: true;
  }
) {
  const { db } = agentService;
  const id = s.agent_id;
  markTurnHeard(db, s);
  const isMine = (card?: string, of = s, list = agentQuestionsNow()) => {
    const found =
      card !== undefined && card !== ""
        ? list.find((d) => d.id === card)
        : undefined;
    return found ? assignmentRequestsOf(db, of, [found]).length > 0 : false;
  };
  if (typeof withdraw === "string" && withdraw !== "") {
    const effectivePower = options?.power ?? (await readAssignmentPower(db, s));
    if (effectivePower !== "full") {
      throw notDone(
        "this task's power is read-only, so it cannot withdraw cards."
      );
    }
    const found = agentQuestionsNow().find((d) => d.id === withdraw);
    const card =
      found &&
      assignmentRequestsOf(db, { agent_id: s.agent_id }, [found]).length > 0
        ? found
        : undefined;
    if (!card) {
      throw new Error(
        `Not done: ${withdraw} is not a card of this agent (${s.agent_id}).`
      );
    }
    return await submitOwnerRequest(
      AGENT_SERVICE_ID,
      {
        agent: card.agent,
        why,
        withdraw,
      },
      undefined,
      undefined,
      { refuseOwnerSteered: true }
    );
  }
  if (typeof keep === "string" && keep !== "") {
    const all = agentQuestionsNow();
    const held = all.find((d) => d.id === keep)?.contests;
    if (!isMine(held, s, all)) {
      throw new Error(
        `Not done: ${keep} is not waiting on a request from assignment ${s.id}.`
      );
    }
    return await submitOwnerRequest(AGENT_SERVICE_ID, { agent: id, keep, why });
  }
  // The cards as this ask first finds them, before its awaits: his edit landing meanwhile refuses a redraft that would withdraw it.
  const seen = cardsSeenNow();
  const stop = "options" in ask ? spendingStopTurnOf(db, s) : undefined;
  const { home, matter, subject } = stop
    ? await readOwnerRequestHome(db, { ...s, matter_id: stop.matter_id })
    : await readOwnerRequestHome(db, s, ask.subject);
  const purchase = ask.needs?.find((n) => n.kind === "purchase");
  const purchaseWorker = Boolean(
    purchase !== undefined ||
    ask.options?.some((o) => o.purchaseReport !== undefined)
  );
  if (purchaseWorker) {
    const live = openTurn(db, id);
    if (
      !live ||
      live.assignment_id !== s.id ||
      home.id !== s.id ||
      agentOf(db, id)?.role !== null ||
      options?.power !== "full" ||
      (await readAssignmentPower(db, s)) !== "full"
    )
      throw notDone(
        "Only a worker on its own full-power assignment can ask a purchase card."
      );
    if (purchase) {
      const checked = await callCheckout(
        CheckoutRequest.parse({
          assignment: s.id,
          need: purchase,
          deadline: ask.deadline,
        })
      );
      if (openTurn(db, id)?.id !== live.id)
        throw notDone("The shopping turn ended.");
      ask.needs = ask.needs?.map((n) => (n === purchase ? checked : n));
    }
  }
  // An administrator command is asked only by work at full power, on a computer that can run it.
  if ("needs" in ask && ask.needs?.some((n) => n.kind === "admin") === true) {
    const problem =
      (await readAssignmentPower(db, home)) === "full"
        ? await adminRunProblem()
        : "this task's power is read-only, so it asks no administrator command";
    if (problem !== false) {
      throw notDone(`${problem}.`);
    }
  }
  // Against the assignment the card will belong to: all the gate can check again later.
  const askProblem =
    ask.answersAsk === undefined
      ? undefined
      : answeredAskProblemOf(agentService, home.id, ask.answersAsk);
  if (askProblem !== undefined) {
    throw notDone(`${askProblem}. Leave \`answersAsk\` out and ask again.`);
  }
  const link = agentOf(db, id)?.link;
  // His Drop or Discard, whoever asked (`isDroppedOf`, `isDiscardedOf`); his silence and a withdrawal are the agent's to
  // judge from its context, never a refusal. A Face ID check never blocks or is blocked by prior matter drops.
  const askedAt = lastToldAtOf(db, s.id);
  const validate = (chat?: string): AgentChecks => {
    const { instructions, problem, sourceVersions } = agentRequestOf(
      ask,
      options?.verifiesOwner
        ? []
        : agentQuestionsNow().filter(
            (d) =>
              !d.options.some((o) => o.verifiesOwner) &&
              (isDroppedOf(d) || isDiscardedOf(d))
          ),
      { askedAt, chat, matter }
    );
    if (typeof problem === "string") {
      throw notDone(`${problem}.`);
    }
    return { instructions, sourceVersions };
  };
  // Refuse forbidden requests before reading any draft data. Recheck the actual room after resolution.
  if (ask.draft) {
    validate();
  }
  const asking = openTurn(db, id);
  const turn = asking?.id;
  const checkAgent = (draft?: StoredDraft): Promise<AgentChecks> => {
    if (openTurn(db, id)?.id !== turn) {
      throw notDone("The turn changed while resolving the draft.");
    }
    return Promise.resolve(validate(draft?.chat));
  };
  const claim = (
    on: string | undefined,
    onMatter: string | undefined,
    requestId: string,
    merging: string | undefined,
    write: (stamps: { assignment: string }) => void
  ) => {
    if (stop && onMatter !== matter) {
      throw notDone("the approval must be on the stopped turn's matter.");
    }
    if (
      typeof merging === "string" &&
      merging !== "" &&
      !isMine(merging, home)
    ) {
      throw new Error(
        `Not done: ${merging} is not a request from assignment ${home.id}.`
      );
    }
    // Its assignment may have closed or moved to another agent while the ask was read. Any number of its cards may be
    // pending on one matter: the agent sees them in its context (the owner's decision of 19 Dec 2026).
    const now = assignmentOf(db, home.id);
    if (
      !now ||
      (now.closed_at ?? "") !== "" ||
      now.agent_id !== home.agent_id
    ) {
      throw new Error(`Not done: ${home.id} closed or moved; ask again.`);
    }
    const sibling =
      typeof onMatter === "string" && onMatter !== ""
        ? siblingOn(db, home, onMatter)
        : undefined;
    if (typeof sibling === "string" && sibling !== "") {
      throw new Error(
        `Not done: ${on} is ${sibling}'s, another assignment of yours: ask on it from its own turn.`
      );
    }
    db.transaction(() => {
      if ("options" in ask) {
        recordSpendingStopRequest(db, home, ask, {
          expectedTurn: stop?.id,
          requestId,
        });
      }
      write({ assignment: home.id });
    })();
  };
  const asked = await submitOwnerRequest(
    AGENT_SERVICE_ID,
    {
      ...ask,
      agent: id,
      links: [
        ...(typeof link === "string" && link !== "" ? [link] : []),
        ...(ask.links ?? []),
      ],
      ...(typeof subject === "string" && subject !== ""
        ? { subject: ask.subject ?? subject }
        : {}),
    },
    undefined,
    undefined,
    {
      purchaseWorker: purchaseWorker ? true : undefined,
      acknowledgeRecentMail: isRecentMailAcknowledged,
      alsoRefuses: askFieldsProblemOf,
      assignment: home.id,
      claim,
      checkAgent,
      prefer: matter,
      resolveReviewFiles: (files) =>
        resolveReviewFilesForTurn(
          db,
          files,
          { agent: home.agent_id, assignment: home.id },
          home
        ),
      seen,
      requestId: options?.requestId,
      ...(options?.isStandingSend === undefined
        ? {}
        : { isStandingSend: options.isStandingSend }),
      ...(options?.verifiesOwner ? { verifiesOwner: true as const } : {}),
    }
  );
  return {
    ...asked,
    ...(await quietNoteOf(db, home.id, asked.id, asking?.cause)),
  };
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
  const held =
    typeof d?.contests === "string" && d.contests !== ""
      ? all.find((x) => x.id === d.contests)
      : undefined;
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
