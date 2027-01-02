import { MIN } from "../../core/clock";
import { automationPermissionStep } from "../../core/platform";
import { refusalDetailOf } from "../../core/refused";
import type { Cursor } from "../asks/draft";
import { cursorAt, isSendable, latestCursorOf } from "../asks/draft";
import { adminNeedOf, eventOf } from "../asks/needs";
import { chatKeyOf } from "./draft-contest";
import type { CardStep } from "./draft-send-parts";
import { sendLimitMs, sendStepsOf } from "./draft-send-parts";
import { ADD_LIMIT_MS, addNeverEndedOf } from "./owner-request-add";
import { DROP_ICONS } from "./request-submission";
import {
  ACT_GRACE,
  isNothingSentOf,
  SEND_STOPPED_BEFORE_HANDOFF,
  sendNeverEndedOf,
  TURN_NEVER_CAME,
} from "./send-outcome";
import type {
  AnswerWithdrawn,
  DoneSeen,
  Ended,
  FoldedOption,
  SendFailed,
  SubmittedRequestForOwner,
} from "./submitted-request-events";
import {
  doneSeenByOf,
  isOwnerComposedMessage,
  OWNER_REQUESTS_VERSION,
} from "./submitted-request-events";

/** `d` with its answer voided by the `not sent:` or `not_found` outcome `l`, or his Undo: the card is open again, the answer kept in `voided`. */
export const voidedBy = (
  d: Omit<SubmittedRequestForOwner, "state">,
  l: SendFailed | DoneSeen | AnswerWithdrawn
) => {
  const outcome =
    l.kind === "done-seen"
      ? { doneSeen: l }
      : l.kind === "send-failed"
        ? { notSent: l }
        : undefined;
  return {
    ...d,
    ...outcome,
    // The event his Undo removed is no outcome any more: a later `adds` writes again.
    ...(l.kind === "answer-withdrawn" &&
    typeof l.removed === "string" &&
    l.removed !== ""
      ? { added: undefined }
      : {}),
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
              ...(outcome ??
                (l.kind === "answer-withdrawn" ? { undone: l } : {})),
            },
          ]
        : []),
    ],
  };
};

/** Option ids reserved for Life's read-time draft options (`withRequiredOptionsOf`): an asker cannot submit these ids. */
export const RESERVED_LIFE_OPTION_IDS: ReadonlySet<string> = new Set([
  "handle-it",
  "no-reply",
  "discard",
  "take-over",
]);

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

/** Every act an answer can do, in the order a refusal names them. The one list: a `Record<Act, …>` missing one of them does not compile. */
export const OWNER_ANSWER_ACTS = [
  "send",
  "add",
  "end",
  "look",
  "run",
  "pay",
] as const;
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
  if (o.pays) return "pay";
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
  outcome: "added" | "doneSeen" | "end" | "ran" | "send" | "purchaseResult";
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
  pay: {
    limitMs: () => 11 * MIN,
    neverEnded: (d, line) => ({
      ...d,
      purchaseResult: { ...line, kind: "purchase-result", outcome: "unknown" },
    }),
    outcome: "purchaseResult",
    steps: () => [],
  },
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
    "added" | "doneSeen" | "end" | "ran" | "send" | "purchaseResult"
  >,
  act: Act
) =>
  act === "pay" && d.purchaseResult?.outcome === "bankCheck"
    ? undefined
    : d[ACT_RULES[act].outcome];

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
      (d) =>
        d.answer !== undefined &&
        d.send === undefined &&
        d.sendStarted === undefined &&
        actDueOf(d) === "send"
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
        x.answer !== undefined &&
        Date.parse(x.answer.at) <= at &&
        (x.send === undefined || Date.parse(x.send.at) > at) &&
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
    return undefined;
  }
  if (act === "send" && !d.sendStarted && aheadEnd !== undefined) {
    return aheadEnd + ACT_GRACE;
  }
  const from =
    act === "send" && d.sendStarted !== undefined
      ? d.sendStarted.at
      : d.answer.at;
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
