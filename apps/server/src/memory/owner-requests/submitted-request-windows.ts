import { CHANGED_DRAFT, REPLACED_WORK_REVISION } from "./draft-contest";
import type {
  SubmittedRequestForOwner,
  Withdrawn,
} from "./submitted-request-events";
import {
  actDueOf,
  actOutcomeOf,
  STEP_DELETED,
} from "./submitted-request-state";

/** Whether its asker did not withdraw it itself: he answered in its draft's chat himself withdrew it by his word (`byOwner`), or deleted what it was written from (`STEP_DELETED`, told so it may be drawn again without it), or another asker's card took its place (`replacedBy`; its own revision is its own act). */
const isWithdrawnForIt = (w?: Withdrawn) =>
  w?.answeredInChatAt !== undefined ||
  w?.byOwner === true ||
  w?.why === STEP_DELETED ||
  (w?.replacedBy !== undefined &&
    w.why !== CHANGED_DRAFT &&
    w.why !== REPLACED_WORK_REVISION);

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
 * When a request settled, as its asker hears it: its act's outcome when his answer sent its draft or ended its step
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
 * The requests answered, seen done, or withdrawn for their asker (`isWithdrawnForIt`) in [`from`, `to`), by when they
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

/**
 * When `d` lapsed for its asker: its deadline, reached before his answer, its withdrawal or its step seen done, whatever
 * came after (an answer given by it and voided past it: then); none for a card that never reached him (held, sent back).
 */
export const lapsedAtOf = (d: SubmittedRequestForOwner): string | undefined => {
  if (d.state === "held" || d.state === "sent_back") {
    return undefined;
  }
  const ended =
    d.answer?.at ??
    d.withdrawn?.at ??
    (d.doneSeen?.state === "seen" ? d.doneSeen.at : undefined);
  if (ended !== undefined && Date.parse(ended) <= Date.parse(d.deadline)) {
    return undefined;
  }
  // Answered at its deadline, it lapsed when that answer was voided after it (a `not sent:`, a `not_found`, his Undo):
  // fixed once written, so a poll never hears it twice.
  const deadline = Date.parse(d.deadline);
  const voidedAt = d.voided
    ?.filter((v) => Date.parse(v.answer.at) <= deadline)
    .map((v) => v.notSent?.at ?? v.doneSeen?.at ?? v.undone?.at)
    .find((at) => at !== undefined && Date.parse(at) > deadline);
  return voidedAt ?? d.deadline;
};

/**
 * The requests that lapsed for their asker in [`from`, `to`) (`lapsedAtOf`), by when, his later answer or withdrawal
 * included: a poll after both still hears the lapse first. Half-open like `settledBetween`.
 */
export const lapsedBetween = (
  list: SubmittedRequestForOwner[],
  from: Date,
  to: Date
) => between(list, lapsedAtOf, from, to);
