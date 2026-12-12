import type { z } from "zod";
import { MIN } from "../../core/clock";
import { isNewMessageDraft, isSendable } from "../asks/draft";
import { apifyRunOf, eventOf } from "../asks/needs";
import { CHANGED_DRAFT, chatKeyOf } from "./draft-contest";
import { sendLimitMs } from "./draft-send-parts";
import {
  ADD_LIMIT_MS,
  addNeverEndedOf,
  RUN_LIMIT_MS,
  ranNeverEndedOf,
} from "./owner-request-add";
import { deliveryOf } from "./owner-request-delivery";
import {
  ACT_GRACE,
  isNothingSentOf,
  sendNeverEndedOf,
  TURN_NEVER_CAME,
} from "./owner-request-send";
import type { CardAct, SubmittedRequestFold } from "./owner-request-store";
import { readSubmittedRequestEventsSinceSeq } from "./owner-request-store";
import type { Option } from "./request-submission";
import { DROP_ICONS } from "./request-submission";
import type {
  AnswerWithdrawn,
  DoneSeen,
  Ended,
  SendFailed,
  SubmittedRequestDetails,
  SubmittedRequestEvent,
  SubmittedRequestForOwner,
  SubmittedRequestState,
  Withdrawn,
} from "./submitted-request-events";
import {
  DECISIONS_VERSION,
  doneSeenByOf,
  Stored,
} from "./submitted-request-events";

// A decision as stored, read: its lines folded in order into `SubmittedRequestForOwner`s (the first answer, withdrawal and end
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
export const isPaidDecisionOf = (d: Omit<SubmittedRequestForOwner, "state">) =>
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

/** The lines kept whole on the decision, by their field. */
const FIELD_OF = {
  added: "added",
  delivered: "delivered",
  kept: "kept",
  ran: "ran",
  rated: "rated",
  "revision-asked": "revision",
  // His standing answer's: a voided answer clears it (`voidedBy`), so the next answer's is kept.
  "send-started": "sendStarted",
  withdrawn: "withdrawn",
} as const;
const LATEST = new Set(["delivered", "rated", "revision-asked"]);

/** `d` with its line `l` read: the first answer, withdrawal and end stand; a `not sent:` outcome voids the answer. */
function withLine(
  d: Omit<SubmittedRequestForOwner, "state">,
  l: Exclude<z.infer<typeof SubmittedRequestEvent>, SubmittedRequestDetails>
): Omit<SubmittedRequestForOwner, "state"> {
  const field = FIELD_OF[l.kind as keyof typeof FIELD_OF];
  if (field) {
    // The gate's verdict and his mark: the latest stands; any other: the first.
    return LATEST.has(l.kind) || !d[field] ? { ...d, [field]: l } : d;
  }
  switch (l.kind) {
    case "answered":
      // A `not_found` that voided an earlier answer is no outcome of this one.
      return d.answer
        ? d
        : {
            ...d,
            answer: l,
            doneSeen: d.doneSeen?.state === "seen" ? d.doneSeen : undefined,
          };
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
    default:
      // Only `ended` is left: the lines kept by their field went above.
      return d.end ? d : { ...d, end: l as Ended };
  }
}

/** The ids agents give their plain no without an icon. ponytail: a known list; an unusual id still gets Life's Drop beside it. */
const PLAIN_NO_IDS = new Set([
  "cancel",
  "decline",
  "dismiss",
  "dont",
  "dont-send",
  "drop",
  "no",
  "skip",
  "stop",
]);

/** Whether an option is the card's plain no: his drop, never ticked with others on a multi-select card. */
export const isPlainNoOf = (o: Pick<z.infer<typeof Option>, "icon" | "id">) =>
  PLAIN_NO_IDS.has(o.id) || (!!o.icon && DROP_ICONS.includes(o.icon));

/** Whether he answered card `d` with its plain no (`isPlainNoOf`: any of its ids or drop icons counts as his Drop). */
export const isDroppedOf = (
  d: Pick<SubmittedRequestForOwner, "answer" | "options">
) =>
  d.answer?.options.some((id) =>
    d.options.some((o) => o.id === id && isPlainNoOf(o))
  ) === true;

/** Every card can be dropped for good (his ask of 8 Dec 2026): one its asker gave no plain no gets Life's "Drop". */
const withDropOf = <D extends { options: z.infer<typeof Option>[] }>(
  d: D
): D =>
  d.options.some(isPlainNoOf)
    ? d
    : {
        ...d,
        options: [...d.options, { icon: "drop", id: "drop", label: "Drop" }],
      };

/** Whether his deletion (`deletionsNow().refs`) hides card `d`: its own ref, or the step it rests on. */
export const isHiddenByDeletion = (
  deleted: ReadonlySet<string>,
  d: { id: string; subject?: string | undefined }
) => deleted.has(d.id) || (d.subject !== undefined && deleted.has(d.subject));

/** Folds one validated `Stored` line into `all` (shared by `readAll` and narrow decision readers). */
export function foldSubmittedRequestEvent(
  all: Map<string, Omit<SubmittedRequestForOwner, "state">>,
  l: z.infer<typeof Stored>
) {
  if (l.schemaVersion !== DECISIONS_VERSION) {
    return;
  }
  const d = all.get(l.id);
  if (l.kind === "asked") {
    all.set(l.id, withDropOf(l));
  } else if (d) {
    all.set(l.id, withLine(d, l));
  }
}

/**
 * Whether card `d` is settled: answered with its act done or none due, else withdrawn or seen done (his answer comes
 * first, as in `stateOf`). The one settlement rule, on stored lines and on a read card alike: the index stores it
 * (`decision_cards.is_settled`), the poll reads only the unsettled, and a read keeps a settled card (`agentQuestionsNow`).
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

/** The acts his answer to `d` did outside Life: a message sent, a calendar event added, an Apify run. */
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
        ...(d.ran && !d.ran.error
          ? [{ act: "ran" as const, at: d.ran.at }]
          : []),
      ]
    : [];

/** How the decisions index reads `decisions.jsonl`: each card's own lines through the one card fold. */
export const CARD_FOLD: SubmittedRequestFold<z.infer<typeof Stored>> = {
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
    chatKeyOf({ draft: { channel, chat } as never }) ?? `${channel} ${chat}`,
  schema: Stored,
  version: DECISIONS_VERSION,
};

let decisionFoldCache:
  | {
      cards: Map<string, Omit<SubmittedRequestForOwner, "state">>;
      epoch: string;
      lastSeq: number;
    }
  | undefined;

/** Every decision as stored, by id, in the order asked: fed incrementally by `seq > lastSeq` from `index.sqlite` (1 append parses 1 row). */
export function readAll(): ReadonlyMap<
  string,
  Omit<SubmittedRequestForOwner, "state">
> {
  const got = readSubmittedRequestEventsSinceSeq(
    decisionFoldCache?.lastSeq ?? 0,
    decisionFoldCache?.epoch ?? "",
    CARD_FOLD
  );
  if (!decisionFoldCache || got.reset) {
    decisionFoldCache = {
      cards: new Map(),
      epoch: got.epoch,
      lastSeq: 0,
    };
  }
  for (const l of got.rows) {
    foldSubmittedRequestEvent(decisionFoldCache.cards, l);
  }
  decisionFoldCache.lastSeq = got.lastSeq;
  return decisionFoldCache.cards;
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
  const delivery = deliveryOf(d, now).state;
  if (delivery === "held" || delivery === "sent_back") {
    return delivery;
  }
  // Past its deadline it stays his to answer (his ruling of 7 Dec 2026): only its asker takes its silence (`askerStateOf`).
  return "open";
};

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

export type Act = "add" | "end" | "look" | "run" | "send";

/** What an option does when he picks it alone with no words: `send` the card's draft (its `outgoing` option), `look` for its step done (`looks`, while Life can), `end` its step or matter (`ends`), else nothing. */
export const actOfOption = (
  d: Pick<SubmittedRequestForOwner, "doneSeenBy" | "draft" | "needs">,
  o?: z.infer<typeof Option>
) => {
  if (o?.adds && eventOf(d.needs)) {
    return "add";
  }
  if (o?.runs && apifyRunOf(d.needs)) {
    return "run";
  }
  if (o?.outgoing && isSendable(d.draft)) {
    return "send";
  }
  if (o?.looks && doneSeenByOf(d) !== "tap") {
    return "look";
  }
  return o?.ends ? "end" : undefined;
};

/** What an answer does besides being recorded: its one option picked alone, with no words of his changing it (`actOfOption`). */
export const actOf = (
  d: Pick<
    SubmittedRequestForOwner,
    "doneSeenBy" | "draft" | "needs" | "options"
  >,
  options: string[],
  note?: string
): Act | undefined =>
  note || options.length !== 1
    ? undefined
    : actOfOption(
        d,
        d.options.find((o) => o.id === options[0])
      );

/** What his answer is due to do (`actOf`), if anything. */
export const actDueOf = (d: Omit<SubmittedRequestForOwner, "state">) =>
  d.answer ? actOf(d, d.answer.options, d.answer.note) : undefined;

/** The outcome of his answer's act, as stored: the send's, the look's, or the end's. */
export const actOutcomeOf = (
  d: Pick<
    SubmittedRequestForOwner,
    "added" | "doneSeen" | "end" | "ran" | "send"
  >,
  act: Act
) =>
  ({
    add: d.added,
    end: d.end,
    look: d.doneSeen,
    run: d.ran,
    send: d.send,
  })[act];

/** The most an end may take: a tick per to-do item, a minute each (`TICK_LIMIT_MS`, host). ponytail: fixed; a matter of more than 29 open to-do items may read as never ended while it still ticks. */
const END_LIMIT_MS = 30 * MIN;
/** The most a look may take: one read of his accounts (host's payments read gives up at 20 s). */
export const LOOK_LIMIT_MS = 30_000;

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
  const limits = {
    add: ADD_LIMIT_MS,
    end: END_LIMIT_MS,
    look: LOOK_LIMIT_MS,
    run: RUN_LIMIT_MS,
    send: sendLimitMs(d.draft),
  };
  const from = (act === "send" && d.sendStarted?.at) || d.answer.at;
  return Date.parse(from) + limits[act] + ACT_GRACE;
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
  if (act === "send" && !d.sendStarted && aheadEnd !== undefined) {
    return now.getTime() < aheadEnd + ACT_GRACE
      ? d
      : voidedBy(d, {
          at: new Date(aheadEnd + ACT_GRACE).toISOString(),
          error: `not sent: ${TURN_NEVER_CAME}`,
          id: d.id,
          kind: "send-failed",
          schemaVersion: DECISIONS_VERSION,
        });
  }
  const end = actEndsAtOf(d, aheadEnd);
  if (end === undefined) {
    return d;
  }
  if (now.getTime() < end) {
    return d;
  }
  const line: Pick<Ended, "at" | "id" | "schemaVersion"> = {
    at: new Date(end).toISOString(),
    id: d.id,
    schemaVersion: DECISIONS_VERSION,
  };
  // A look that never finished found nothing: the card is open again, as after any `not_found`.
  if (act === "look") {
    return voidedBy(d, {
      ...line,
      error: "the look never finished",
      kind: "done-seen",
      state: "not_found",
    });
  }
  if (act === "add") {
    return { ...d, added: addNeverEndedOf(d, line.at) };
  }
  if (act === "run") {
    return { ...d, ran: ranNeverEndedOf(d, line.at) };
  }
  return act === "send"
    ? { ...d, send: sendNeverEndedOf(d.id, line.at) }
    : {
        ...d,
        end: {
          ...line,
          error:
            "may not have ended: it started and never finished: read the matter before asking again",
          kind: "ended",
        },
      };
}

/** Whether its asker did not withdraw it itself: he answered in its draft's chat himself or withdrew it by his word (`byOwner`), or another card took its place (`replacedBy`). */
const isWithdrawnForIt = (w?: Withdrawn) =>
  w?.answeredInChatAt !== undefined ||
  w?.byOwner === true ||
  (w?.replacedBy !== undefined && w.why !== CHANGED_DRAFT);

/**
 * When a decision settled, as its asker hears it: its act's outcome when his answer sent its draft or ended its step
 * (none while the act runs), else his answer's instant, the withdrawal's line (never his message's instant, which a
 * poll's window may have passed), or the deadline for a lapse.
 */
export const settledAtOf = (d: SubmittedRequestForOwner) => {
  if (d.state === "seen") {
    return d.doneSeen?.at;
  }
  const act = actDueOf(d);
  return act
    ? actOutcomeOf(d, act)?.at
    : (d.answer?.at ??
        d.withdrawn?.at ??
        // A lapse whose answer a `not sent:` voided after the deadline settles then, so a poll past the deadline still sees it.
        (d.notSent && Date.parse(d.notSent.at) > Date.parse(d.deadline)
          ? d.notSent.at
          : d.deadline));
};

/**
 * The decisions answered, seen done, or withdrawn for their asker (`isWithdrawnForIt`) in [`from`, `to`), by when they
 * settled (`settledAtOf`; the asker's own withdrawal is its own act). Half-open, so a poll's next window starts at this
 * one's end and none is seen twice or skipped. Lapses are `lapsedBetween`'s.
 */
export const settledBetween = (
  list: SubmittedRequestForOwner[],
  from: Date,
  to: Date
) =>
  between(
    list.filter(
      (d) =>
        d.state === "answered" ||
        d.state === "seen" ||
        (d.state === "withdrawn" && isWithdrawnForIt(d.withdrawn))
    ),
    settledAtOf,
    from,
    to
  );

/** The cards of `list` whose instant (`atOf`) is in [`from`, `to`), by it. */
const between = (
  list: SubmittedRequestForOwner[],
  atOf: (d: SubmittedRequestForOwner) => string | undefined,
  from: Date,
  to: Date
) =>
  list
    .map((d) => ({ at: Date.parse(atOf(d) ?? ""), d }))
    .filter(({ at }) => at >= from.getTime() && at < to.getTime())
    .toSorted((a, b) => a.at - b.at)
    .map((x) => x.d);

/**
 * When `d` lapsed for its asker: its deadline, reached before his answer, its withdrawal or its step seen done, whatever
 * came after (an answer given by it and voided past it: then); none for a card that never reached him (held, sent back).
 */
export const lapsedAtOf = (d: SubmittedRequestForOwner) => {
  if (d.state === "held" || d.state === "sent_back") {
    return;
  }
  const ended =
    d.answer?.at ??
    d.withdrawn?.at ??
    (d.doneSeen?.state === "seen" ? d.doneSeen.at : undefined);
  if (ended && Date.parse(ended) <= Date.parse(d.deadline)) {
    return;
  }
  // Answered at its deadline, it lapsed when that answer was voided after it (a `not sent:`, a `not_found`, his Undo):
  // fixed once written, so a poll never hears it twice.
  const deadline = Date.parse(d.deadline);
  const voidedAt = d.voided
    ?.filter((v) => Date.parse(v.answer.at) <= deadline)
    .map((v) => v.notSent?.at ?? v.doneSeen?.at ?? v.undone?.at)
    .find((at) => at && Date.parse(at) > deadline);
  return voidedAt ?? d.deadline;
};

/**
 * The decisions that lapsed for their asker in [`from`, `to`) (`lapsedAtOf`), by when, his later answer or withdrawal
 * included: a poll after both still hears the lapse first. Half-open like `settledBetween`.
 */
export const lapsedBetween = (
  list: SubmittedRequestForOwner[],
  from: Date,
  to: Date
) => between(list, lapsedAtOf, from, to);
