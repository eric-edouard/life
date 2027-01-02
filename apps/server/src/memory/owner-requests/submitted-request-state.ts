import type { z } from "zod";

import { MIN } from "../../core/clock";
import { automationPermissionStep } from "../../core/platform";
import { refusalDetailOf } from "../../core/refused";
import type { Cursor } from "../asks/draft";
import {
  cursorAt,
  isNewMessageDraft,
  isSendable,
  latestCursorOf,
} from "../asks/draft";
import { adminNeedOf, eventOf } from "../asks/needs";
import { sourceRefOf } from "../corrections/deletions";
import { lifeRefsOf } from "../refs/refs";
import { chatKeyOf, isPending } from "./draft-contest";
import type { CardStep } from "./draft-send-parts";
import { sendLimitMs, sendStepsOf } from "./draft-send-parts";
import { ADD_LIMIT_MS, addNeverEndedOf } from "./owner-request-add";
import {
  BAD_MOMENT,
  deliveryOf,
  isFaceIdInlineHold,
} from "./owner-request-delivery";
import type { CardAct, SubmittedRequestFold } from "./owner-request-store";
import { readSubmittedRequestEventsSinceSeq } from "./owner-request-store";
import { DROP_ICONS } from "./request-submission";
import {
  ACT_GRACE,
  isNothingSentOf,
  SEND_STOPPED_BEFORE_HANDOFF,
  sendNeverEndedOf,
  TURN_NEVER_CAME,
} from "./send-outcome";
import type {
  Answered,
  AnswerWithdrawn,
  Delivered,
  DoneSeen,
  DraftEdited,
  Ended,
  FoldedOption,
  SendFailed,
  SubmittedRequestDetails,
  SubmittedRequestForOwner,
  SubmittedRequestState,
} from "./submitted-request-events";
import {
  doneSeenByOf,
  isOwnerComposedMessage,
  OWNER_REQUESTS_VERSION,
  SubmittedRequestEvent,
} from "./submitted-request-events";

// A request as stored, read: its lines folded in order into `SubmittedRequestForOwner`s (the first answer, withdrawal and end
// stand; a `not sent:` or a `not_found` voids the answer).

/** `d` with its answer voided by the `not sent:` or `not_found` outcome `l`, or his Undo: the card is open again, the answer kept in `voided`. */
export const voidedBy = (
  d: Omit<SubmittedRequestForOwner, "state">,
  l: SendFailed | DoneSeen | AnswerWithdrawn
) => {
  const outcomes = {
    "answer-withdrawn": undefined,
    "done-seen": { doneSeen: l as DoneSeen },
    "send-failed": { notSent: l as SendFailed },
  };
  const outcome = outcomes[l.kind];
  return {
    ...d,
    ...outcome,
    // The event his Undo removed is no outcome any more: a later `adds` writes again.
    ...(l.kind === "answer-withdrawn" && l.removed ? { added: undefined } : {}),
    answer: undefined,
    // Its time passed unanswered (`failMissedScheduledSend`), else what its answer fired.
    firedSchedule: d.schedule ?? d.firedSchedule,
    partsDeleted: undefined,
    schedule: undefined,
    send: undefined,
    sendStarted: undefined,
    voided: [
      ...(d.voided ?? []),
      ...(d.answer
        ? [
            {
              answer: d.answer,
              ...(outcome ?? { undone: l as AnswerWithdrawn }),
            },
          ]
        : []),
    ],
  };
};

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
  !d.answer?.note &&
  d.answer?.options.length === 1 &&
  d.options.some((o) => o.id === d.answer?.options[0] && o.looks);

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

/** `d` with its line `l` read: the first answer, withdrawal and end stand; a `not sent:` outcome voids the answer. */
function withLine(
  d: Omit<SubmittedRequestForOwner, "state">,
  l: Exclude<z.infer<typeof SubmittedRequestEvent>, SubmittedRequestDetails>
): Omit<SubmittedRequestForOwner, "state"> {
  const field = FIELD_OF[l.kind as keyof typeof FIELD_OF];
  if (field) {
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
      return d.continuedAt ? d : { ...d, continuedAt: l.at };
    default:
      // Only `ended` is left: the lines kept by their field went above.
      return d.end ? d : { ...d, end: l as Ended };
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
    changed: d.changed?.includes("edit:hand")
      ? d.changed
      : [...(d.changed ?? []), "edit:hand"],
    draft: l.draft,
    handEditedAt: l.at,
  };
}

/** Option ids reserved for Life's read-time draft options (`withRequiredOptionsOf`): an asker cannot submit these ids. */
export const RESERVED_LIFE_OPTION_IDS: ReadonlySet<string> = new Set([
  "handle-it",
  "no-reply",
  "discard",
  "take-over",
]);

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

/** Whether an option is Life's Discard on a draft card: only this draft goes, the reply stays owed and the matter Life's (distinct from plain no / Drop). */
export const isDiscardOf = (o: Pick<FoldedOption, "discards">) =>
  o.discards === true;

/** Whether he discarded card `d`'s draft (`isDiscardOf`): the same draft is asked again only as `repeatProblemOf` allows. */
export const isDiscardedOf = (
  d: Pick<SubmittedRequestForOwner, "answer" | "options">
) =>
  d.answer?.options.some((id) =>
    d.options.some((o) => o.id === id && isDiscardOf(o))
  ) === true;

/** Whether an option is the card's plain no: his drop (a `DROP_ICONS` icon, which its asker sets) or "No reply needed", never by its id, never a `discards` or `outgoing` option and never ticked with others on a multi-select card. */
export const isPlainNoOf = (o: {
  closesReply?: true;
  discards?: true;
  icon?: string;
  outgoing?: true;
}) =>
  !isDiscardOf(o) &&
  o.outgoing !== true &&
  (o.closesReply === true ||
    (o.icon !== undefined && o.icon !== "" && DROP_ICONS.includes(o.icon)));

/** Whether `o` is Life's explicit "No reply needed" option on a non-typed draft card (identified by Life-owned `closesReply`, never by an asker-supplied id). */
export const isDraftNoReplyOptionOf = (
  d: Pick<SubmittedRequestForOwner, "draft" | "origin">,
  o: Pick<FoldedOption, "closesReply" | "discards" | "outgoing">
) =>
  d.draft !== undefined &&
  !isOwnerComposedMessage(d) &&
  !isDiscardOf(o) &&
  o.outgoing !== true &&
  o.closesReply === true;

/** Whether he answered card `d` with its plain no (`isPlainNoOf`: its drop icons or `closesReply` count as his Drop / No reply needed; never `discards`). */
export const isDroppedOf = (
  d: Pick<SubmittedRequestForOwner, "answer" | "options">
) =>
  d.answer?.options.some((id) =>
    d.options.some((o) => o.id === id && isPlainNoOf(o))
  ) === true;

/** Whether he answered a non-typed draft card with Life's explicit "No reply needed" option (`isDraftNoReplyOptionOf`). */
export const isNoReplyNeededAnsweredOf = (
  d: Pick<SubmittedRequestForOwner, "answer" | "draft" | "options" | "origin">
) =>
  d.answer?.options.some((id) =>
    d.options.some((o) => o.id === id && isDraftNoReplyOptionOf(d, o))
  ) === true;

/** Distinct semantic outcome for a draft card's non-sending negative answer: `"discarded"` ("Discard") vs `"no_reply_needed"` ("No reply needed"); undefined otherwise. */
export const draftReplyOutcomeOf = (
  d: Pick<SubmittedRequestForOwner, "answer" | "draft" | "options" | "origin">
): "discarded" | "no_reply_needed" | undefined => {
  if (d.draft === undefined || isOwnerComposedMessage(d) || !d.answer) {
    return undefined;
  }
  if (isDiscardedOf(d)) {
    return "discarded";
  }
  if (isNoReplyNeededAnsweredOf(d)) {
    return "no_reply_needed";
  }
  return undefined;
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

/** Whether his deletion (`deletionsNow().refs`) hides card `d`: its own ref, or the step it rests on. */
export const isHiddenByDeletion = (
  deleted: ReadonlySet<string>,
  d: { id: string; subject?: string | undefined }
) => deleted.has(d.id) || (d.subject !== undefined && deleted.has(d.subject));

/** The refs a card rests on besides its step: its context links and, unless owner-composed, the message its draft answers or replaces. */
export function cardRestsOnRefsOf(
  d: Pick<SubmittedRequestForOwner, "context" | "draft" | "origin">
): string[] {
  const refs = lifeRefsOf(d.context);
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
        ...(d.added && !d.added.error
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
      cards: new Map(),
      epoch: got.epoch,
      lastSeq: 0,
    };
  }
  for (const l of got.rows) {
    foldSubmittedRequestEvent(ownerRequestFoldCache.cards, l);
  }
  ownerRequestFoldCache.lastSeq = got.lastSeq;
  return ownerRequestFoldCache.cards;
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

/** Every act an answer can do, in the order a refusal names them. The one list: a `Record<Act, …>` missing one of them does not compile. */
export const OWNER_ANSWER_ACTS = ["send", "add", "end", "look", "run"] as const;
export type Act = (typeof OWNER_ANSWER_ACTS)[number];

const isStepClosingReplyOf = (
  d: Pick<SubmittedRequestForOwner, "draft" | "matter" | "origin" | "subject">,
  o: FoldedOption
): boolean =>
  d.matter !== undefined &&
  d.subject !== undefined &&
  d.subject !== "" &&
  d.subject !== d.matter &&
  isDraftNoReplyOptionOf(d, o);

/** What an option does when he picks it alone with no words: Life's read-time draft options (`discards` -> none; `closesReply` -> `end` only on an open step subject, never `send`), else `send` (`outgoing`), `look` (`looks`), `end` (`ends`), `add`, `run` (`runsAdmin`), or nothing. */
export const actOfOption = (
  d: Pick<
    SubmittedRequestForOwner,
    "doneSeenBy" | "draft" | "matter" | "needs" | "origin" | "subject"
  >,
  o?: FoldedOption
) => {
  if (!o || o.discards === true) {
    return undefined;
  }
  if (o.closesReply === true) {
    return isStepClosingReplyOf(d, o) ? "end" : undefined;
  }
  if (o.adds && eventOf(d.needs)) {
    return "add";
  }
  if (o.runsAdmin && adminNeedOf(d.needs)) {
    return "run";
  }
  if (o.outgoing && isSendable(d.draft)) {
    return "send";
  }
  if (o.looks && doneSeenByOf(d) !== "tap") {
    return "look";
  }
  return o.ends ? "end" : undefined;
};

/** What an answer does besides being recorded: its one option picked alone, with no words of his changing it (`actOfOption`), resolving Life-owned read-time options before any asker id match. */
export const actOf = (
  d: Pick<
    SubmittedRequestForOwner,
    | "doneSeenBy"
    | "draft"
    | "matter"
    | "needs"
    | "options"
    | "origin"
    | "subject"
  >,
  options: string[],
  note?: string
): Act | undefined => {
  if ((note ?? "") !== "" || options.length !== 1) {
    return undefined;
  }
  const picked =
    d.options.find(
      (o) =>
        o.id === options[0] && (o.discards === true || o.closesReply === true)
    ) ?? d.options.find((o) => o.id === options[0]);
  return actOfOption(d, picked);
};

/** What his answer is due to do (`actOf`), if anything. */
export const actDueOf = (d: Omit<SubmittedRequestForOwner, "state">) =>
  d.answer ? actOf(d, d.answer.options, d.answer.note) : undefined;

/** The most an end may take: a tick per to-do item, a minute each (`TICK_LIMIT_MS`, host). ponytail: fixed; a matter of more than 29 open to-do items may read as never ended while it still ticks. */
const END_LIMIT_MS = 30 * MIN;
/** How long an admin command runs before its card reads "No result yet". */
const RUN_LIMIT_MS = 10 * MIN;
/** The most a look may take: one read of his accounts (host's payments read gives up at 20 s). */
const LOOK_LIMIT_MS = 30_000;

/** What Life knows of an act besides how it runs (`actOnAnswer`) and what refuses it (`actProblemOf`). */
interface ActRule {
  /** The most it may take on this card. */
  limitMs: (d: Pick<SubmittedRequestForOwner, "draft">) => number;
  /** The card once it passed that with no outcome, as read at `line.at`. */
  neverEnded: (
    d: Omit<SubmittedRequestForOwner, "state">,
    line: Pick<Ended, "at" | "id" | "schemaVersion">
  ) => Omit<SubmittedRequestForOwner, "state">;
  /** The field its outcome line is folded into. */
  outcome: "added" | "doneSeen" | "end" | "ran" | "send";
  /** The steps it reports, in order, after the answer is recorded. */
  steps: (d: Pick<SubmittedRequestForOwner, "draft">) => readonly CardStep[];
}

export const ACT_RULES: Record<Act, ActRule> = {
  add: {
    limitMs: () => ADD_LIMIT_MS,
    neverEnded: (d, { at }) => ({ ...d, added: addNeverEndedOf(d, at) }),
    outcome: "added",
    steps: () => ["added"],
  },
  end: {
    limitMs: () => END_LIMIT_MS,
    neverEnded: (d, line) => ({
      ...d,
      end: {
        ...line,
        error:
          "may not have ended: it started and never finished: read the matter before asking again",
        kind: "ended",
      },
    }),
    outcome: "end",
    steps: () => ["ended"],
  },
  look: {
    limitMs: () => LOOK_LIMIT_MS,
    // A look that never finished found nothing: the card is open again, as after any `not_found`.
    neverEnded: (d, line) =>
      voidedBy(d, {
        ...line,
        error: "the look never finished",
        kind: "done-seen",
        state: "not_found",
      }),
    outcome: "doneSeen",
    steps: () => ["looking", "done_seen"],
  },
  // Life can't stop a root process: past the limit the card only reads that there is no result yet, nothing is stored,
  // and the real `ran` line replaces that reading whenever it comes.
  run: {
    limitMs: () => RUN_LIMIT_MS,
    neverEnded: (d, { at, id, schemaVersion }) => ({
      ...d,
      ran: { at, id, kind: "ran", result: "unknown", schemaVersion },
    }),
    outcome: "ran",
    steps: () => [],
  },
  send: {
    limitMs: ({ draft }) => sendLimitMs(draft),
    neverEnded: (d, { at }) => ({ ...d, send: sendNeverEndedOf(d.id, at) }),
    outcome: "send",
    steps: ({ draft }) => sendStepsOf(draft),
  },
};

/** The outcome of his answer's act, as stored. */
export const actOutcomeOf = (
  d: Pick<
    SubmittedRequestForOwner,
    "added" | "doneSeen" | "end" | "ran" | "send"
  >,
  act: Act
) => d[ACT_RULES[act].outcome];

/** When answered send `x` ends at the latest: its outcome, else its limit from its `send-started`, else from its turn (`ahead`, the send before it in its chat ending) or his answer. */
const sendEndOf = (
  x: Omit<SubmittedRequestForOwner, "state">,
  ahead?: number
) => {
  if (x.send) {
    return Date.parse(x.send.at);
  }
  const from = x.sendStarted
    ? Date.parse(x.sendStarted.at)
    : (ahead ?? Date.parse(x.answer?.at ?? ""));
  return from + sendLimitMs(x.draft) + ACT_GRACE;
};

/**
 * One send per chat, as read: each answered send with no outcome and no `send-started` that he answered while another
 * send into its chat (`chatKeyOf`) had not ended, by id, with the instant the sends ahead of it end at the latest. It
 * waits its turn until then (`withOutcomeOf`). None for a send with nothing ahead: it is timed from his answer. Only
 * `moving` cards (not yet settled) can wait; `cards`, every card, may be ahead.
 */
export function sendsAheadEndOf(
  cards: readonly Omit<SubmittedRequestForOwner, "state">[],
  moving: readonly Omit<SubmittedRequestForOwner, "state">[] = cards
) {
  const ends = new Map<string, number>();
  const waiting = moving
    .filter(
      (d) => d.answer && !d.send && !d.sendStarted && actDueOf(d) === "send"
    )
    .toSorted(
      (a, b) => Date.parse(a.answer?.at ?? "") - Date.parse(b.answer?.at ?? "")
    );
  for (const p of waiting) {
    const at = Date.parse(p.answer?.at ?? "");
    const key = chatKeyOf(p);
    const ahead = cards.filter(
      (x) =>
        x !== p &&
        x.answer &&
        Date.parse(x.answer.at) <= at &&
        (!x.send || Date.parse(x.send.at) > at) &&
        actDueOf(x) === "send" &&
        key !== undefined &&
        chatKeyOf(x) === key
    );
    if (ahead.length > 0) {
      ends.set(
        p.id,
        Math.max(...ahead.map((x) => sendEndOf(x, ends.get(x.id))))
      );
    }
  }
  return ends;
}

/** When an unanswered act's timeout changes its card, shared by the reader and its memo's clock gate. */
export function actEndsAtOf(
  d: Omit<SubmittedRequestForOwner, "state">,
  aheadEnd?: number
) {
  const act = actDueOf(d);
  if (!(act && d.answer) || actOutcomeOf(d, act)) {
    return;
  }
  if (act === "send" && !d.sendStarted && aheadEnd !== undefined) {
    return aheadEnd + ACT_GRACE;
  }
  const from = (act === "send" && d.sendStarted?.at) || d.answer.at;
  return Date.parse(from) + ACT_RULES[act].limitMs(d) + ACT_GRACE;
}

/**
 * `d` with its act's outcome as stored, or, past its limit (a send's path's own, `sendLimitMs`, from its
 * `send-started`) and `ACT_GRACE` with none, one that never ended. A send waiting its turn in its chat (`aheadEnd`,
 * `sendsAheadEndOf`) waits until the sends ahead end; its turn never came past that, nothing of it went: `not sent`.
 */
export function withOutcomeOf(
  d: Omit<SubmittedRequestForOwner, "state">,
  now: Date,
  aheadEnd?: number
): Omit<SubmittedRequestForOwner, "state"> {
  const act = actDueOf(d);
  if (!(act && d.answer) || actOutcomeOf(d, act)) {
    return d;
  }
  if (act === "send" && !d.sendStarted) {
    const end = actEndsAtOf(d, aheadEnd);
    if (end === undefined || now.getTime() < end) {
      return d;
    }
    return voidedBy(d, {
      at: new Date(end).toISOString(),
      error: `not sent: ${aheadEnd !== undefined ? TURN_NEVER_CAME : SEND_STOPPED_BEFORE_HANDOFF}`,
      id: d.id,
      kind: "send-failed",
      schemaVersion: OWNER_REQUESTS_VERSION,
    });
  }
  const end = actEndsAtOf(d, aheadEnd);
  if (end === undefined) {
    return d;
  }
  if (now.getTime() < end) {
    return d;
  }
  return ACT_RULES[act].neverEnded(d, {
    at: new Date(end).toISOString(),
    id: d.id,
    schemaVersion: OWNER_REQUESTS_VERSION,
  });
}

/** The second a message blocked a send in (`SendFailed.wrote`), with what was read in it: seen. */
const blockedAtOf = (l?: SendFailed): Cursor[] =>
  l?.wrote
    ? [{ at: l.wrote.at, id: l.wrote.id, sameSecond: l.wrote.sameSecond }]
    : [];

/**
 * Where "someone wrote since" counts from: the latest (`latestCursorOf`) of the card's own cursor (a copy's `since`,
 * his typed card's `seenUpTo`, else its ask) and each second a message blocked its send in. Never a `not sent:` line's
 * own instant: a message archived after the block but written before it still counts.
 */
export const sinceOf = (
  d: Pick<
    SubmittedRequestForOwner,
    "at" | "notSent" | "seenUpTo" | "since" | "voided"
  >
) =>
  latestCursorOf([
    d.since ?? d.seenUpTo ?? cursorAt(d.at),
    ...blockedAtOf(d.notSent),
    ...(d.voided ?? []).flatMap((v) => blockedAtOf(v.notSent)),
  ]);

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

/** `notSentOf` while the card waits on him again: his next answer, whatever comes of it, is no longer "not sent". */
export const openNotSentOf = (
  d: Pick<
    SubmittedRequestForOwner,
    "answer" | "deadline" | "notSent" | "withdrawn"
  >
) => (d.answer ? null : notSentOf(d));

/** What his last answer's failed send left, for the app: when, why, and whether another tap could work (not when the card's deadline passed before it ended); null when nothing is left. */
export const notSentOf = (
  d: Pick<
    SubmittedRequestForOwner,
    "answer" | "deadline" | "notSent" | "withdrawn"
  >,
  n = d.notSent
) => {
  if (!n) return null;
  const canRetry =
    n.canRetry !== false && Date.parse(n.at) < Date.parse(d.deadline);
  const canRepair =
    canRetry && n.eventId === undefined && !n.stopped && isNothingSentOf(n);
  // A dropped reply can be reread by its old answer key after another answer, withdrawal or edit.
  const isCurrent =
    !d.answer &&
    !d.withdrawn &&
    d.notSent?.at === n.at &&
    d.notSent.automationTarget === n.automationTarget &&
    d.notSent.googleAddress === n.googleAddress;
  return {
    at: n.at,
    canRetry,
    ...(canRepair &&
    isCurrent &&
    automationPermissionStep !== undefined &&
    n.automationTarget !== undefined
      ? { automationTarget: n.automationTarget }
      : {}),
    ...(canRepair && isCurrent && n.googleAddress !== undefined
      ? { googleAddress: n.googleAddress }
      : {}),
    // Its state already says not sent: the reason is the detail alone, which the app shows as is.
    reason: refusalDetailOf(n.error),
    // When, by whom, its words: never its read ids, which are the send cursor's alone.
    wrote: n.wrote
      ? { at: n.wrote.at, by: n.wrote.by, text: n.wrote.text }
      : null,
  };
};
