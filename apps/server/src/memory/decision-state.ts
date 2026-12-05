import type { z } from "zod";
import { MIN } from "../core/clock";
import type { Option } from "./card-request";
import {
  ADD_LIMIT_MS,
  addNeverEndedOf,
  RUN_LIMIT_MS,
  ranNeverEndedOf,
} from "./decision-add";
import { deliveryOf } from "./decision-delivery";
import { isSendEndedOf, voidedBy } from "./decision-fold";
import {
  DECISIONS_VERSION,
  type Decision,
  type DecisionState,
  doneSeenByOf,
  type Ended,
  type Withdrawn,
} from "./decision-lines";
import { sendsNeverEndedOf } from "./decision-send";
import { isSendable } from "./draft";
import { CHANGED_DRAFT } from "./draft-contest";
import { sendLimitMs } from "./draft-send";
import { apifyRunOf, eventOf } from "./needs";

// Where each card stands, worked out when read (`decisionsNow`, `decisions.ts`): its state, the act his answer is due to
// do and its outcome (or one that never ended, past its limit), and when it settled for its asker.

export const stateOf = (
  d: Omit<Decision, "state">,
  now: Date
): DecisionState => {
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
  return Date.parse(d.deadline) <= now.getTime() ? "lapsed" : "open";
};

export type Act = "add" | "end" | "look" | "run" | "send";

/** What an option does when he picks it alone with no words: `send` the card's draft (its `outgoing` option), `look` for its step done (`looks`, while Life can), `end` its step or matter (`ends`), else nothing. */
export const actOfOption = (
  d: Pick<Decision, "doneSeenBy" | "drafts" | "needs">,
  o?: z.infer<typeof Option>
) => {
  if (o?.adds && eventOf(d.needs)) {
    return "add";
  }
  if (o?.runs && apifyRunOf(d.needs)) {
    return "run";
  }
  if (o?.outgoing && d.drafts.length > 0 && d.drafts.every(isSendable)) {
    return "send";
  }
  if (o?.looks && doneSeenByOf(d) !== "tap") {
    return "look";
  }
  return o?.ends ? "end" : undefined;
};

/** What an answer does besides being recorded: its one option picked alone, with no words of his changing it (`actOfOption`). */
export const actOf = (
  d: Pick<Decision, "doneSeenBy" | "drafts" | "needs" | "options">,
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
export const actDueOf = (d: Omit<Decision, "state">) =>
  d.answer ? actOf(d, d.answer.options, d.answer.note) : undefined;

/** The outcome of his answer's act, as stored: the send's (its last draft's line, once every draft has one), the look's, or the end's. */
export const actOutcomeOf = (
  d: Pick<Decision, "added" | "doneSeen" | "drafts" | "end" | "ran" | "sends">,
  act: Act
) =>
  ({
    add: d.added,
    end: d.end,
    look: d.doneSeen,
    run: d.ran,
    send: isSendEndedOf(d) ? d.sends.at(-1) : undefined,
  })[act];

/** An act with no outcome this long past its own limit never ended (a crash): the reads before it and the line's write. */
const ACT_GRACE = MIN;
/** The most an end may take: a tick per to-do item, a minute each (`TICK_LIMIT_MS`, host). ponytail: fixed; a matter of more than 29 open to-do items may read as never ended while it still ticks. */
const END_LIMIT_MS = 30 * MIN;
/** The most a look may take: one read of his accounts (host's payments read gives up at 20 s). */
export const LOOK_LIMIT_MS = 30_000;

/** `d` with its act's outcome as stored, or, past its limit (a send's path's own, `sendLimitMs`) and `ACT_GRACE` with none, one that never ended. */
export function withOutcomeOf(
  d: Omit<Decision, "state">,
  now: Date
): Omit<Decision, "state"> {
  const act = actDueOf(d);
  if (!(act && d.answer) || actOutcomeOf(d, act)) {
    return d;
  }
  const limits = {
    add: ADD_LIMIT_MS,
    end: END_LIMIT_MS,
    look: LOOK_LIMIT_MS,
    run: RUN_LIMIT_MS,
    send: sendLimitMs(d.drafts),
  };
  const end = Date.parse(d.answer.at) + limits[act] + ACT_GRACE;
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
    ? { ...d, sends: sendsNeverEndedOf(d, line.at) }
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

/** Whether its asker did not withdraw it itself: he answered in its draft's chat himself, or another card took its place (`replacedBy`). */
const isWithdrawnForIt = (w?: Withdrawn) =>
  w?.answeredInChatAt !== undefined ||
  (w?.replacedBy !== undefined && w.why !== CHANGED_DRAFT);

/**
 * When a decision settled, as its asker hears it: its act's outcome when his answer sent its draft or ended its step
 * (none while the act runs), else his answer's instant, the withdrawal's line (never his message's instant, which a
 * poll's window may have passed), or the deadline for a lapse.
 */
export const settledAtOf = (d: Decision) => {
  if (d.state === "seen") {
    return d.doneSeen?.at;
  }
  const act = actDueOf(d);
  return act
    ? actOutcomeOf(d, act)?.at
    : (d.answer?.at ??
        d.withdrawn?.at ??
        // A lapse whose answer a `not sent:` voided after the deadline settles then, so a poll past the deadline still sees it.
        (d.notSent && d.notSent.at > d.deadline ? d.notSent.at : d.deadline));
};

/**
 * The decisions answered, seen done, lapsed, or withdrawn for their asker (`isWithdrawnForIt`) in [`from`, `to`), by when
 * they settled (`settledAtOf`; the asker's own withdrawal is its own act). Half-open, so a poll's next window starts at
 * this one's end and none is seen twice or skipped.
 */
export const settledBetween = (list: Decision[], from: Date, to: Date) =>
  list
    .map((d) => ({ at: Date.parse(settledAtOf(d) ?? ""), d }))
    .filter(
      ({ at, d }) =>
        (d.state === "answered" ||
          d.state === "lapsed" ||
          d.state === "seen" ||
          (d.state === "withdrawn" && isWithdrawnForIt(d.withdrawn))) &&
        at >= from.getTime() &&
        at < to.getTime()
    )
    .toSorted((a, b) => a.at - b.at)
    .map((x) => x.d);
