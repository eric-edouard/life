import type { z } from "zod";
import { MIN } from "../core/clock";
import { readAppended } from "../core/files";
import {
  type AnswerWithdrawn,
  type Asked,
  DECISIONS,
  DECISIONS_VERSION,
  type Decision,
  type DoneSeen,
  type Ended,
  type Line,
  type SendFailed,
  Stored,
} from "./decision-lines";
import { draftsOf } from "./draft";

// A decision as stored, read: its lines folded in order into `Decision`s (the first answer, withdrawal and end
// stand; a `not sent:` of every draft, or a `not_found`, voids the answer; an old or one-draft `asked` line reads as
// `drafts` of one).

/** `d` with its answer voided by the `not sent:` or `not_found` outcome `l`, or his Undo: the card is open again, the answer kept in `voided`. */
export const voidedBy = (
  d: Omit<Decision, "state">,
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
    answer: undefined,
    sends: [],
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
export const isRevisingOf = (d: Pick<Decision, "revision">, now: Date) =>
  d.revision !== undefined &&
  now.getTime() < Date.parse(d.revision.at) + REVISION_WAIT;

/** Draft `i`'s send outcome among `sends` (`draftIndex`, absent for the first), if it has one. */
export const sendOf = (sends: Decision["sends"], i: number) =>
  sends.find((s) => (s.draftIndex ?? 0) === i);

/** Whether every draft of `d` has its send outcome (one line each, `draftIndex`): its send ended. */
export const isSendEndedOf = (d: Pick<Decision, "drafts" | "sends">) =>
  d.drafts.every((_, i) => sendOf(d.sends, i));

/** Whether nothing of `d`'s send went: every draft ended `not sent:`. Then his answer is voided and the card open again; once any draft went, or may have, it stays answered and nothing is sent twice (the owner's decision of 28 Nov 2026). */
const isNothingSentOf = (d: Pick<Decision, "drafts" | "sends">) =>
  isSendEndedOf(d) &&
  d.sends.every(
    (s) => s.kind === "send-failed" && s.error.startsWith("not sent:")
  );

/** His answer is one `looks` option alone, with no words: the answer whose look writes the next `done-seen`. */
const isLookAnswerOf = (d: Pick<Decision, "answer" | "options">) =>
  !d.answer?.note &&
  d.answer?.options.length === 1 &&
  d.options.some((o) => o.id === d.answer?.options[0] && o.looks);

/** Whether `d` is a payment card he paid: Life saw the payment, or (payments off) he answered with its `looks` option alone. */
export const isPaidCardOf = (d: Omit<Decision, "state">) =>
  d.doneSeenBy === "payment" &&
  (d.answer ? isLookAnswerOf(d) : d.doneSeen?.state === "seen");

/**
 * `d` with Life's look `l` read: the first `seen` stands; an answer's look that saw nothing sure (`not_found`, `maybe`)
 * voids it; a `maybe` of the watcher's is put to him until a `seen`; else unchanged.
 */
function withDoneSeen(d: Omit<Decision, "state">, l: DoneSeen) {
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
  return l.state === "maybe" ? { ...d, doneSeen: l } : d;
}

/** The lines kept whole on the decision, by their field. */
const FIELD_OF = {
  added: "added",
  delivered: "delivered",
  kept: "kept",
  ran: "ran",
  rated: "rated",
  "revision-asked": "revision",
  withdrawn: "withdrawn",
} as const;
const LATEST = new Set(["delivered", "rated", "revision-asked"]);

/** `d` with its line `l` read: the first answer, withdrawal and end stand; a `not sent:` outcome voids the answer. */
function withLine(
  d: Omit<Decision, "state">,
  l: Exclude<z.infer<typeof Line>, Asked>
): Omit<Decision, "state"> {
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
    case "sent": {
      const sent = { ...d, sends: [...d.sends, l] };
      return isNothingSentOf(sent)
        ? voidedBy(sent, sent.sends[0] as SendFailed)
        : sent;
    }
    case "answer-withdrawn":
      return d.answer ? voidedBy(d, l) : d;
    default:
      // Only `ended` is left: the lines kept by their field went above.
      return d.end ? d : { ...d, end: l as Ended };
  }
}

/** Every decision as stored, by id, in the order asked: the first answer kept, until a `not sent:` outcome voids it. */
export const readAll = () =>
  readAppended(
    DECISIONS,
    Stored,
    (last?: Map<string, Omit<Decision, "state">>) => new Map(last),
    (all, l) => {
      if (l.schemaVersion !== DECISIONS_VERSION) {
        return;
      }
      const d = all.get(l.id);
      if (l.kind === "asked") {
        const { draft: _one, drafts: _batch, ...asked } = l;
        all.set(l.id, { ...asked, drafts: draftsOf(l), sends: [] });
      } else if (d) {
        all.set(l.id, withLine(d, l));
      }
    }
  );
