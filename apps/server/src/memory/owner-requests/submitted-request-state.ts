import type { z } from "zod";

import { MIN } from "../../core/clock";
import { isNewMessageDraft } from "../asks/draft";
import { sourceRefOf } from "../corrections/deletions";
import { lifeRefsOf } from "../refs/refs";
import { chatKeyOf, isPending } from "./draft-contest";
import {
  BAD_MOMENT,
  deliveryOf,
  isFaceIdInlineHold,
} from "./owner-request-delivery";
import type { CardAct, SubmittedRequestFold } from "./owner-request-store";
import { readSubmittedRequestEventsSinceSeq } from "./owner-request-store";
import { isNothingSentOf } from "./send-outcome";
import {
  actDueOf,
  actOutcomeOf,
  isDiscardOf,
  isDraftNoReplyOptionOf,
  isPlainNoOf,
  voidedBy,
} from "./submitted-request-acts";
import type {
  Answered,
  Delivered,
  DoneSeen,
  DraftEdited,
  FoldedOption,
  SubmittedRequestDetails,
  SubmittedRequestForOwner,
  SubmittedRequestState,
} from "./submitted-request-events";
import {
  Handed,
  isOwnerComposedMessage,
  SubmittedRequestEvent,
} from "./submitted-request-events";

export {
  type Act,
  ACT_RULES,
  actDueOf,
  actEndsAtOf,
  actOf,
  actOfOption,
  actOutcomeOf,
  draftReplyOutcomeOf,
  isDiscardOf,
  isDiscardedOf,
  isDroppedOf,
  isPlainNoOf,
  notSentOf,
  openNotSentOf,
  OWNER_ANSWER_ACTS,
  RESERVED_LIFE_OPTION_IDS,
  sendsAheadEndOf,
  sinceOf,
  withOutcomeOf,
} from "./submitted-request-acts";

// A request as stored, read: its lines folded in order into `SubmittedRequestForOwner`s (the first answer, withdrawal and end
// stand; a `not sent:` or a `not_found` voids the answer).

/** How long the card he asked to change shows it being redone: past it, "Not changed", and his Send is back. */
export const REVISION_WAIT = 10 * MIN;

/** Whether `d`'s draft is being redone at `now`: he asked a change (`revision`) within `REVISION_WAIT`; its Send waits. */
export const isRevisingOf = (
  d: Pick<SubmittedRequestForOwner, "revision">,
  now: Date
) =>
  d.revision !== undefined &&
  now.getTime() < Date.parse(d.revision.at) + REVISION_WAIT;

/** His answer is one `looks` option alone, with no words: the answer whose look writes the next `done-seen`. */
const isLookAnswerOf = (
  d: Pick<SubmittedRequestForOwner, "answer" | "options">
) =>
  (d.answer?.note ?? "") === "" &&
  d.answer?.options.length === 1 &&
  d.options.some((o) => o.id === d.answer?.options[0] && o.looks === true);

/** Whether `d` is a payment card he paid: Life saw the payment, or (payments off) he answered with its `looks` option alone. */
export const isPaidRequestOf = (d: Omit<SubmittedRequestForOwner, "state">) =>
  d.doneSeenBy === "payment" &&
  (d.answer ? isLookAnswerOf(d) : d.doneSeen?.state === "seen");

/**
 * `d` with Life's look `l` read: the first `seen` stands; an answer's look that saw nothing sure (`not_found`, `maybe`)
 * voids it; a `maybe` of the watcher's is put to him until a `seen` or the watcher's `not_found`; else unchanged.
 */
function withDoneSeen(d: Omit<SubmittedRequestForOwner, "state">, l: DoneSeen) {
  if (d.doneSeen?.state === "seen") {
    return d;
  }
  if (l.state === "seen") {
    return { ...d, doneSeen: l };
  }
  if (d.answer) {
    // Only his look's own outcome voids it: a watcher's `maybe` landing after his Drop or his words leaves that answer.
    return d.doneSeen || !isLookAnswerOf(d) ? d : voidedBy(d, l);
  }
  // The watcher's `not_found` takes back a `maybe` whose payment another card took.
  return l.state === "maybe" || d.doneSeen?.state === "maybe"
    ? { ...d, doneSeen: l }
    : d;
}

/** The lines kept whole on the request, by their field. */
const FIELD_OF = {
  added: "added",
  delivered: "delivered",
  kept: "kept",
  "parts-deleted": "partsDeleted",
  ran: "ran",
  rated: "rated",
  "revision-asked": "revision",
  // His standing answer's: a voided answer clears it (`voidedBy`), so the next answer's is kept.
  "send-started": "sendStarted",
  withdrawn: "withdrawn",
} as const;
const LATEST = new Set([
  "delivered",
  "parts-deleted",
  "rated",
  "revision-asked",
]);

/** `d` dated by the gate's verdict `l`: the first that showed the card, and a bad moment's start while it lasts. */
function withDeliveryTimes(
  { badMomentSince, ...d }: Omit<SubmittedRequestForOwner, "state">,
  l: Delivered
): Omit<SubmittedRequestForOwner, "state"> {
  const isHidden = l.verdict === "send_back" || isFaceIdInlineHold(l);
  return {
    ...d,
    ...(d.shownAt !== undefined || isHidden ? {} : { shownAt: l.at }),
    ...(l.verdict === "hold" && l.rules?.includes(BAD_MOMENT) === true
      ? { badMomentSince: badMomentSince ?? l.at }
      : {}),
  };
}

/** The id of the option Discard replaced (23 Dec 2026), as answers before it are stored. */
const RETIRED_TAKE_OVER = /^take-over(-\d+)?$/;

/** `d` as he answered it by the retired "I'll handle it": it sent nothing and left the reply owed, so it reads as its Discard, under the id and words he tapped. */
function withRetiredTakeOver(
  d: Omit<SubmittedRequestForOwner, "state">,
  { options: [picked] }: Pick<Answered, "options">
): Omit<SubmittedRequestForOwner, "state"> {
  return picked !== undefined &&
    RETIRED_TAKE_OVER.test(picked) &&
    !d.options.some((o) => o.id === picked)
    ? {
        ...d,
        options: d.options.map((o) =>
          isDiscardOf(o) ? { ...o, id: picked, label: "I'll handle it" } : o
        ),
      }
    : d;
}

const isFieldKind = (k: string): k is keyof typeof FIELD_OF =>
  Object.hasOwn(FIELD_OF, k);

/** `d` with its line `l` read: the first answer, withdrawal and end stand; a `not sent:` outcome voids the answer. */
function withLine(
  d: Omit<SubmittedRequestForOwner, "state">,
  l: Exclude<z.infer<typeof SubmittedRequestEvent>, SubmittedRequestDetails>
): Omit<SubmittedRequestForOwner, "state"> {
  if (isFieldKind(l.kind)) {
    const field = FIELD_OF[l.kind];
    // The gate's verdict and his mark: the latest stands; any other: the first.
    return LATEST.has(l.kind) || !d[field]
      ? {
          ...(l.kind === "delivered" ? withDeliveryTimes(d, l) : d),
          ...(l.kind === "withdrawn" ? { schedule: undefined } : {}),
          [field]: l,
        }
      : d;
  }
  switch (l.kind) {
    case "purchase-handed":
      return d;
    case "purchase-result":
      return { ...d, purchaseResult: l };
    case "answered":
      // A `not_found` that voided an earlier answer is no outcome of this one.
      return d.answer
        ? d
        : {
            ...withRetiredTakeOver(d, l),
            answer: l,
            doneSeen: d.doneSeen?.state === "seen" ? d.doneSeen : undefined,
            // His Send now comes before its time.
            firedSchedule:
              d.schedule && Date.parse(l.at) >= Date.parse(d.schedule.sendAt)
                ? d.schedule
                : undefined,
            schedule: undefined,
          };
    case "send-scheduled":
      return d.answer || d.withdrawn
        ? d
        : { ...d, notSent: undefined, schedule: l };
    case "send-unscheduled": {
      const { schedule: _cleared, ...rest } = d;
      return rest;
    }
    case "done-seen":
      return withDoneSeen(d, l);
    case "send-failed":
    case "sent":
      if (d.send) {
        return d;
      }
      return isNothingSentOf(l) ? voidedBy(d, l) : { ...d, send: l };
    case "answer-withdrawn":
      return d.answer ? voidedBy(d, l) : d;
    case "draft-edited":
      return withHandEdit(d, l);
    case "revision-stopped": {
      const { revision: _stopped, ...rest } = d;
      return rest;
    }
    case "runtime-approval-continued":
      return d.continuedAt !== undefined ? d : { ...d, continuedAt: l.at };
    case "ended":
      return d.end ? d : { ...d, end: l };
    default:
      return d;
  }
}

/**
 * `d` with his hand edit `l`: his words are its draft, Life's last kept (`agentDraft`); it says so (`edit:hand`), his
 * ask to change it is spent (a late `revises` is refused), and an earlier `not sent:` no longer shows. Only an open card is edited (`editDraftByHand`).
 */
function withHandEdit(
  d: Omit<SubmittedRequestForOwner, "state">,
  l: DraftEdited
): Omit<SubmittedRequestForOwner, "state"> {
  // A `not sent:` reason was about Life's words, not his: cleared (decision 1); `voided` keeps it, so "since" still counts.
  const { notSent: _stale, revision: _spent, ...rest } = d;
  return {
    ...rest,
    agentDraft: d.agentDraft ?? d.draft,
    bubblesByOwner: l.bubblesByOwner,
    changed:
      d.changed?.includes("edit:hand") === true
        ? d.changed
        : [...(d.changed ?? []), "edit:hand"],
    draft: l.draft,
    handEditedAt: l.at,
  };
}

/** Picks a guaranteed-unique id starting from `base` so Life's synthesized options never collide with any existing option id on a stored card. */
const uniqueLifeOptionId = (
  options: readonly { id: string }[],
  base: string
): string => {
  const used = new Set(options.map((o) => o.id));
  if (!used.has(base)) {
    return base;
  }
  let n = 2;
  while (used.has(`${base}-${n}`)) {
    n += 1;
  }
  return `${base}-${n}`;
};

/**
 * Every card can be dropped for good (his ask of 8 Dec 2026); on a non-typed draft card, Life also adds read-time
 * non-outgoing options for "Discard" (`role: "discard"`) and "No reply needed" (`closes`) with guaranteed-unique
 * ids so DraftAnswerBar binds by role and `closes` without relying on labels and never collides with an asker's option,
 * while preserving original `askedOptions` for storage copies.
 */
const withRequiredOptionsOf = (
  d: SubmittedRequestDetails
): Omit<SubmittedRequestForOwner, "state"> => {
  if (d.draft !== undefined && !isOwnerComposedMessage(d)) {
    const options: FoldedOption[] = [...d.options];
    if (!options.some(isDiscardOf)) {
      options.push({
        discards: true,
        id: uniqueLifeOptionId(options, "discard"),
        label: "Discard",
      });
    }
    if (!options.some((o) => isDraftNoReplyOptionOf(d, o))) {
      options.push({
        closesReply: true,
        icon: "drop",
        id: uniqueLifeOptionId(options, "no-reply"),
        label: "No reply needed",
      });
    }
    return options.length === d.options.length
      ? d
      : { ...d, askedOptions: d.options, options };
  }
  return d.options.some(isPlainNoOf)
    ? d
    : {
        ...d,
        askedOptions: d.options,
        options: [
          ...d.options,
          {
            icon: "drop",
            id: uniqueLifeOptionId(d.options, "drop"),
            label: "Drop",
          },
        ],
      };
};

/** Why Life withdraws a card whose step or words he deleted, as its asker reads it (`withdrawRequestsForDeletedSources`). */
export const STEP_DELETED = "he deleted what it rests on";

/** Whether his deletion (`deletionsNow().refs`) hides card `d`: its own ref, its matter, or the step it rests on. */
export const isHiddenByDeletion = (
  deleted: ReadonlySet<string>,
  d: { id: string; matter?: string | undefined; subject?: string | undefined }
) =>
  deleted.has(d.id) ||
  (d.matter !== undefined && deleted.has(d.matter)) ||
  (d.subject !== undefined && deleted.has(d.subject));

/** The refs a card rests on besides its step: its matter, its context links and, unless owner-composed, the message its draft answers or replaces. */
export function cardRestsOnRefsOf(
  d: Pick<SubmittedRequestForOwner, "context" | "draft" | "matter" | "origin">
): string[] {
  const refs = [
    ...(d.matter === undefined ? [] : [d.matter]),
    ...lifeRefsOf(d.context),
  ];
  if (d.draft && !isOwnerComposedMessage(d)) {
    for (const id of [d.draft.onMessage, d.draft.replacesMessage]) {
      if (id !== undefined) {
        refs.push(sourceRefOf(d.draft.channel, id));
      }
    }
  }
  return refs;
}

/** Folds one validated line into `all` (shared by `readAll` and narrow request readers). */
export function foldSubmittedRequestEvent(
  all: Map<string, Omit<SubmittedRequestForOwner, "state">>,
  l: z.infer<typeof SubmittedRequestEvent>
) {
  const d = all.get(l.id);
  if (l.kind === "asked") {
    all.set(l.id, withRequiredOptionsOf(l));
  } else if (d) {
    all.set(l.id, withLine(d, l));
  }
}

/**
 * Whether card `d` is settled: answered with its act done or none due, else withdrawn or seen done (his answer comes
 * first, as in `stateOf`). The one settlement rule, on stored lines and on a read card alike: the index stores it
 * (`owner_request_cards.is_settled`), the poll reads only the unsettled, and a read keeps a settled card (`agentQuestionsNow`).
 */
export const isSettledOf = (d: Omit<SubmittedRequestForOwner, "state">) => {
  const act = actDueOf(d);
  return d.answer
    ? !act || actOutcomeOf(d, act) !== undefined
    : Boolean(d.withdrawn) || d.doneSeen?.state === "seen";
};

/** Whether his answer to `d` started a new message's send (`isNewMessageDraft`) and its outcome is not in: its chat is still held. A reaction or edit going, typed or an agent's, holds nothing; it only takes its turn (one send per chat). The one sending rule. */
export const isSendingOf = (d: SubmittedRequestForOwner): boolean =>
  d.state === "answered" &&
  actDueOf(d) === "send" &&
  !d.send &&
  isNewMessageDraft(d.draft);

export const isPendingOrHeld = (d: SubmittedRequestForOwner) =>
  isPending(d) || d.state === "held";

/** An agent proposal keeps its place through delivery, Later and any send in flight. */
export const isActiveReply = (d: SubmittedRequestForOwner): boolean =>
  isPendingOrHeld(d) || isSendingOf(d);

/** The acts his answer to `d` did outside Life: a message sent, a calendar event added. */
export const cardActsOf = (
  d: Omit<SubmittedRequestForOwner, "state">
): CardAct[] =>
  d.answer
    ? [
        ...(d.send?.kind === "sent"
          ? [{ act: "sent" as const, at: d.send.at }]
          : []),
        ...(d.added &&
        (typeof d.added.error !== "string" || d.added.error === "")
          ? [{ act: "added" as const, at: d.added.at }]
          : []),
      ]
    : [];

/** How the owner request index reads `requests-for-owner.jsonl`: each card's own lines through the one card fold. */
export const CARD_FOLD: SubmittedRequestFold<
  z.infer<typeof SubmittedRequestEvent>
> = {
  cardOf: (rows) => {
    const one = new Map<string, Omit<SubmittedRequestForOwner, "state">>();
    for (const l of rows) {
      foldSubmittedRequestEvent(one, l);
    }
    const [d] = one.values();
    return d
      ? { acts: cardActsOf(d), isSettled: isSettledOf(d) }
      : { acts: [], isSettled: true };
  },
  chatKeyOf: (channel, chat) =>
    chatKeyOf({ draft: { channel, chat } }) ?? `${channel} ${chat}`,
  schema: SubmittedRequestEvent,
};

let ownerRequestFoldCache:
  | {
      hands: Map<string, z.infer<typeof Handed>>;
      cards: Map<string, Omit<SubmittedRequestForOwner, "state">>;
      epoch: string;
      lastSeq: number;
    }
  | undefined;

/** Every request as stored, by id, in the order asked: fed incrementally by `seq > lastSeq` from `index.sqlite` (1 append parses 1 row). */
export function readAll(): ReadonlyMap<
  string,
  Omit<SubmittedRequestForOwner, "state">
> {
  const got = readSubmittedRequestEventsSinceSeq(
    ownerRequestFoldCache?.lastSeq ?? 0,
    ownerRequestFoldCache?.epoch ?? "",
    CARD_FOLD
  );
  if (!ownerRequestFoldCache || got.reset) {
    ownerRequestFoldCache = {
      hands: new Map(),
      cards: new Map(),
      epoch: got.epoch,
      lastSeq: 0,
    };
  }
  for (const l of got.rows) {
    if (l.kind === "purchase-handed") ownerRequestFoldCache.hands.set(l.id, l);
    foldSubmittedRequestEvent(ownerRequestFoldCache.cards, l);
  }
  ownerRequestFoldCache.lastSeq = got.lastSeq;
  return ownerRequestFoldCache.cards;
}

/** Hand-overs precede the card asking how they ended. */
export function readHandedPurchases() {
  readAll();
  return [...(ownerRequestFoldCache?.hands.values() ?? [])];
}

// Where each card stands, worked out when read (`agentQuestionsNow`, `submitted-requests.ts`): its state, the act his answer is due to
// do and its outcome (or one that never ended, past its limit), and when it settled for its asker.

export const stateOf = (
  d: Omit<SubmittedRequestForOwner, "state">,
  now: Date
): SubmittedRequestState => {
  if (d.answer) {
    return "answered";
  }
  if (d.doneSeen?.state === "seen") {
    return "seen";
  }
  if (d.withdrawn) {
    return "withdrawn";
  }
  if (d.schedule) {
    return "scheduled";
  }
  const delivery = deliveryOf(d, now);
  if (
    delivery.state === "sent_back" ||
    (delivery.state === "held" && !delivery.visibleInLife)
  ) {
    return delivery.state;
  }
  // Past its deadline it stays his to answer (his ruling of 7 Dec 2026): only its asker takes its silence (`askerStateOf`).
  return "open";
};

/**
 * When his Send of open card `d` would schedule it: its `sendAt` while ahead, else none (his Send goes at once). None
 * after a "Send now" that did not go: he chose now, so Try again sends, never schedules.
 */
export const sendAtAheadOf = (
  d: Pick<
    SubmittedRequestForOwner,
    "answer" | "notSent" | "schedule" | "sendAt" | "withdrawn"
  >,
  now: Date
) =>
  d.sendAt !== undefined &&
  Date.parse(d.sendAt) > now.getTime() &&
  !(d.answer ?? d.notSent ?? d.schedule ?? d.withdrawn)
    ? d.sendAt
    : undefined;

/** Whether `d` is past its deadline unanswered: its asker took its silence, though it stays his to answer. */
const isPastDeadlineOf = (
  d: Pick<SubmittedRequestForOwner, "deadline" | "state">,
  now: Date
) =>
  (d.state === "open" || d.state === "waiting") &&
  Date.parse(d.deadline) <= now.getTime();

/**
 * Where `d` stands for its asker at `now`: `lapsed` once past its deadline unanswered (take its `onSilence`), though it
 * stays open for him until he answers or a newer card takes its place (`supersededBy`, then `lapsed` for him too).
 */
export const askerStateOf = (
  d: Pick<SubmittedRequestForOwner, "deadline" | "state">,
  now: Date
): SubmittedRequestState => (isPastDeadlineOf(d, now) ? "lapsed" : d.state);

/**
 * The block of card `d`'s last stopped send ("someone wrote since"), which its next Send goes past (`sinceOf`): the last
 * in the order they were written, never by the message's own time (two of one second look alike), of the run that left
 * a remainder, the voided sends and its own. In the card's version with its read ids (`cardVersionOf`), his own words'
 * too, whose Send another client's tap still has checked: a tap from before a block never goes past it.
 */
export const sendBlockOf = (
  d: Pick<SubmittedRequestForOwner, "notSent" | "remainderOf" | "voided">
) => {
  const left =
    d.remainderOf === undefined
      ? undefined
      : readAll().get(d.remainderOf)?.send;
  return [
    left?.kind === "send-failed" ? left.wrote : undefined,
    ...(d.voided ?? []).map((v) => v.notSent?.wrote),
    d.notSent?.wrote,
  ].findLast((w) => w !== undefined);
};

/** The message of `sendBlockOf`, as the card shows it, never its read ids: none once the words are his own. */
export const blockedByOf = (
  d: Parameters<typeof sendBlockOf>[0] &
    Pick<SubmittedRequestForOwner, "bubblesByOwner">
) => {
  const wrote =
    (d.bubblesByOwner?.length ?? 0) > 0 ? undefined : sendBlockOf(d);
  return wrote ? { at: wrote.at, by: wrote.by, text: wrote.text } : null;
};
