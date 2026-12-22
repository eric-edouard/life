import { settings } from "../../core/settings";
import type { AccessStatuses } from "../../memory/asks/access";
import type { OpeningPart } from "../../memory/asks/opening-part";
import { openingPartOf } from "../../memory/asks/opening-part";
import { withoutUnsafePaymentDetails } from "../../memory/lookups/payment-evidence";
import { isMoveEndBack } from "../../memory/matters/matter-controls";
import type { MoveEnded } from "../../memory/matters/move-ended";
import { shownMoveEndsOf } from "../../memory/matters/move-ended";
import { agentQuestionCheckOf } from "../../memory/needs-owner/submitted-request-summary";
import type { rateOffersOf } from "../../memory/owner-requests/owner-request-after-answer";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import { LIFE_OWNER_REQUESTS } from "../../memory/owner-requests/requests-for-owner";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { shownOutcomeOf } from "../../memory/owner-requests/submitted-request-events";
import { actOutcomeOf } from "../../memory/owner-requests/submitted-request-state";
import { withNetworkIdentity } from "../../memory/people/network-identity";
import type { readPeople } from "../../memory/people/read-people";
import { shownCardOf } from "../../memory/refs/refs";
import { readEventZone } from "../../memory/time/zone-store";
import type { Correction } from "../../records/correction";
import { answerIconOf } from "../../wire/answer-icon";
import { requestWithEventZones } from "../inbox/inbox";
import { undoOf } from "../owner-requests/answer-undo";

/** When his answer's send ended with the draft sent; null when it sent nothing. */
const sentAtOf = (d: SubmittedRequestForOwner) =>
  actOutcomeOf(d, "send")?.kind === "sent" ? { at: d.send?.at } : null;

/** What every closed card of one thread read is drawn with, read once. */
export interface ClosedCardReads {
  access: AccessStatuses;
  offers: ReturnType<typeof rateOffersOf>;
  people: Awaited<ReturnType<typeof readPeople>>;
}

/** Why a card closed without his answer, and the card that took its place when one did: withdrawn, or past its deadline with a newer card in its place (`supersededBy`). */
const closedWhyOf = (d: SubmittedRequestForOwner) => {
  if (d.withdrawn) {
    return { replacedBy: d.withdrawn.replacedBy ?? null, why: d.withdrawn.why };
  }
  return d.supersededBy !== undefined && d.supersededBy.length > 0
    ? { replacedBy: d.supersededBy, why: "Replaced by a newer card" }
    : null;
};

/** A card he no longer needs to answer, as the thread shows it: the card as he was asked it (`agentQuestionCheckOf`, its chat's head and who it goes to), then his answer and what came of it, and his Undo while there is one. */
export const closedCardOf = (
  d: SubmittedRequestForOwner,
  { access, offers, people }: ClosedCardReads
) => {
  const safe = withoutUnsafePaymentDetails(d);
  const card = withNetworkIdentity(
    requestWithEventZones({
      ...agentQuestionCheckOf(safe, access, settings().payments?.payWith),
      confirm: [],
    }),
    new Map(),
    people
  );
  return {
    ...shownCardOf(card),
    /** What his answer's `adds` option made, as the answer's proof says them (`ownerRequestResult`); only of the answer that stands: one a `not sent:` or his Undo voided made nothing shown. */
    added: d.answer ? (shownOutcomeOf(d.added, "eventId") ?? null) : null,
    answer: d.answer
      ? {
          at: d.answer.at,
          note: d.answer.note ?? null,
          options: d.answer.options,
        }
      : null,
    /** "How am I doing?" on it (`rateOffersOf`): his mark so far, null when none; null when not asked. */
    rate: offers.has(d.id) ? { mark: offers.get(d.id)?.mark ?? null } : null,
    sent: sentAtOf(d),
    undo: undoOf(d),
    withdrawn: closedWhyOf(d),
  };
};

/** His your move card he ended (`move-ended`), settled: its title, context and the line that raised it as he saw them. */
const endedMoveItemOf = (e: MoveEnded) => ({
  at: e.at,
  isOpen: false,
  kind: "ask" as const,
  later: null,
  ref: e.ref,
  requestForOwner: {
    answer: {
      at: e.at,
      note: e.note ?? null,
      options: [e.dropped ? "drop" : "done"],
    },
    ask: null,
    context: e.context ?? null,
    options: LIFE_OWNER_REQUESTS["your move"].options
      .filter((o) => "ends" in o)
      .map((o) => ({ icon: answerIconOf(o), id: o.id, label: o.label })),
    question: e.title,
    rate: null,
    said: e.said ?? null,
    sent: null,
    title: e.title,
    undo: { line: null },
    withdrawn: null,
  },
  state: "settled" as const,
  timeZone: readEventZone(e.at),
});

/** His your move cards he ended, settled on his opening screen while their Undo shows (`shownMoveEndsOf`). */
export function endedMoveItemsOf(
  corrections: readonly Correction[],
  now: Date,
  gone: ReadonlySet<string>
) {
  // ponytail: any deletion from when its words were read hides its stored words (`said`, `context`); match its refs if that hides too much.
  const lastDeleted = Date.parse(
    corrections.findLast((c) => c.kind === "deleted")?.at ?? ""
  );
  return shownMoveEndsOf(corrections, now, isMoveEndBack, gone).map((e) =>
    endedMoveItemOf(
      lastDeleted >= Date.parse(e.wordsReadAt ?? e.at)
        ? { ...e, context: null, said: null }
        : e
    )
  );
}

/** Life's own request that shows in his thread: every one but an agent's request (its card is placed by its delivery) and his your move card. */
export const isLifeThreadRequest = (c: RequestForOwner) =>
  c.group !== "agent question" && c.group !== "your move";

/** His opening screen's parts, in the order Life says them, each with its line (his words of 4 Dec 2026; the last, 6 Dec 2026). */
const OPENING_PARTS: readonly { part: OpeningPart; says: string }[] = [
  { part: "now", says: "Here's what's waiting on you right now:" },
  {
    part: "questions",
    says: "When you have a moment, I have a few questions:",
  },
  { part: "done", says: "Done, or still on?" },
];

/**
 * What his phone's opening screen shows (his ask of 4 Dec 2026), as Life says it: `greeting` ("Hi", his pick of 5 Dec 2026);
 * `subtitle` ("Nothing's waiting on you." when `parts` is empty, omitted otherwise);
 * `parts`, each of `OPENING_PARTS` with its line and the refs of the open checks in it (`openingPartOf`), in his inbox's
 * order (`inboxOrderOf`), an empty one left out; `asks`, the item (`itemOf`) of each of those refs `inThread` lacks (a
 * your move card, an ending check), so the phone draws every row from this read, then his your move cards he ended
 * still to undo (`ended`, settled, on no part). An agent's request shows only once
 * delivered (in the thread): the gate may hold it; an ask his Later holds (`isWaiting` false) shows on no part, so
 * with every ask held he hears that nothing waits. Pure.
 */
export const openingOf = <I, E>(
  requestsForOwner: readonly RequestForOwner[],
  inThread: ReadonlySet<string>,
  isWaiting: (c: RequestForOwner) => boolean,
  itemOf: (c: RequestForOwner) => I,
  ended: readonly E[] = []
) => {
  const byPart = Map.groupBy(
    requestsForOwner.filter(
      (c) =>
        isWaiting(c) && (c.group !== "agent question" || inThread.has(c.ref))
    ),
    (c) => openingPartOf(c)
  );
  // What Life has evidence is done (an ending check) before the steps only he can say are.
  const inPart = (part: OpeningPart) =>
    (byPart.get(part) ?? []).toSorted(
      (a, b) => Number(a.group !== "ending") - Number(b.group !== "ending")
    );
  const parts = OPENING_PARTS.flatMap(({ part, says }) => {
    const refs = inPart(part).map((c) => c.ref);
    return refs.length > 0 ? [{ part, refs, says }] : [];
  });
  return {
    asks: OPENING_PARTS.flatMap(({ part }) => inPart(part))
      .filter((c) => !inThread.has(c.ref))
      .map((c): I | E => itemOf(c))
      .concat(ended),
    greeting: "Hi",
    parts,
    ...(parts.length === 0 ? { subtitle: "Nothing's waiting on you." } : {}),
  };
};
