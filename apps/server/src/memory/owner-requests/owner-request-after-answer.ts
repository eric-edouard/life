import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { OWNER_ASKER } from "../../core/life-names";
import { log } from "../../core/log";
import { notDone } from "../../core/refused";
import { recordMatterControl } from "../matters/matter-controls";
import { readMergedInto } from "../matters/matter-index-reads";
import { localDate } from "../time/zone-store";
import type {
  MARKS,
  SubmittedRequestForOwner,
} from "./submitted-request-events";
import {
  AnswerWithdrawn,
  DECISIONS,
  DECISIONS_VERSION,
  Rated,
} from "./submitted-request-events";
import { actDueOf, actOutcomeOf, readAll } from "./submitted-request-state";

/**
 * The cards "How am I doing?" asks about, with his mark so far (null: none): sampled by code, at most one a day, the first
 * agent's card he answered in Life's app that local day (`via` connector: the app open, so a free moment), never one the
 * gate read as sensitive (`silent`). Worked out from the decisions; nothing is stored, so dismiss and silence write nothing.
 */
export function rateOffersOf(
  all: readonly Pick<
    SubmittedRequestForOwner,
    "answer" | "asker" | "at" | "delivered" | "id" | "rated"
  >[]
) {
  const offers = new Map<string, SubmittedRequestForOwner["rated"]>();
  const days = new Set<string>();
  const answered = all
    .filter(
      (d) =>
        d.answer?.via === "connector" &&
        d.asker !== OWNER_ASKER &&
        !d.delivered?.silent
    )
    .toSorted((a, b) => (a.answer?.at ?? "").localeCompare(b.answer?.at ?? ""));
  for (const d of answered) {
    const day = localDate(d.answer?.at ?? d.at);
    if (!days.has(day)) {
      days.add(day);
      offers.set(d.id, d.rated);
    }
  }
  return offers;
}

// His lines on a card after his answer: his Undo of it (`answer-withdrawn`, `withdrawAnswer`) and his mark on how Life
// did ("How am I doing?", `rated`). Append-only, one synchronous line each, like the answer.

/** His mark on a card asked on a matter, as his feedback on that matter. */
const FEEDBACK_OF_MARK = {
  bad: "not_useful",
  good: "useful",
  okay: "useful",
} as const;

/**
 * Appends his mark on card `id` ("How am I doing?"; null takes it back), once it is answered and offered
 * (`rateOffersOf`). On a card asked on a matter it is also his feedback on that matter: bad is not useful, okay or good
 * useful, null none, read by the observer and the gate.
 */
export function rateSubmittedRequest(
  id: string,
  mark: (typeof MARKS)[number] | null,
  now = clock()
) {
  const d = readAll().get(id);
  if (!d?.answer) {
    throw notDone(`${id} is not answered.`);
  }
  if (!rateOffersOf([...readAll().values()]).has(id)) {
    throw notDone(`Life did not ask how it did on ${id}.`);
  }
  const line = {
    at: now.toISOString(),
    id,
    kind: "rated" as const,
    mark,
    schemaVersion: DECISIONS_VERSION,
  };
  appendJsonl(DECISIONS, Rated, [line]);
  // On the matter it was folded into, if it was.
  const matter = d.matter && readMergedInto()(d.matter);
  if (matter) {
    recordMatterControl(
      matter,
      { feedback: mark && FEEDBACK_OF_MARK[mark], kind: "feedback" },
      { now }
    );
  }
  return line;
}

/**
 * His Undo of his answer to card `id`: an `answer-withdrawn` line voids it and the card is open again. Refused once
 * what it did can't be taken back here: an outcome line (an end, a run, a look, an event added unless Life removed it
 * first: `removed`, its id), or a send unless Life deleted that message first (`unsent`, its id). Host refuses it too
 * once the asker's turn took the answer.
 */
export function withdrawAnswer(
  id: string,
  { removed, unsent }: Pick<AnswerWithdrawn, "removed" | "unsent"> = {},
  now = clock()
) {
  const d = readAll().get(id);
  if (!d?.answer) {
    throw notDone(`${id} has no answer to undo.`);
  }
  const act = actDueOf(d);
  if (act && !actOutcomeOf(d, act)) {
    throw notDone(`the ${act} his answer started is still running.`);
  }
  const added = removed && d.added?.eventId === removed ? undefined : d.added;
  const done = d.end ?? added ?? d.ran ?? d.doneSeen;
  if (done) {
    throw notDone(
      `his answer already ${done.kind === "done-seen" ? "had Life look for the step" : `${done.kind} (${done.at})`}.`
    );
  }
  // Only its sent message, deleted, is undone.
  const { send } = d;
  if (send && !(unsent && send.eventId === unsent)) {
    throw notDone(
      "his answer sent the draft; only deleting that message undoes it."
    );
  }
  const line: AnswerWithdrawn = {
    at: now.toISOString(),
    id,
    kind: "answer-withdrawn",
    schemaVersion: DECISIONS_VERSION,
    ...(removed ? { removed } : {}),
    ...(unsent ? { unsent } : {}),
  };
  appendJsonl(DECISIONS, AnswerWithdrawn, [line]);
  log("decision.answered", {
    id,
    removed: Boolean(removed),
    undone: true,
    unsent: Boolean(unsent),
  });
  return line;
}

/** What his last answer's failed send left, for the app: when, why, and whether another tap could work (not when the card's deadline passed before it ended); null when nothing is left. */
export const notSentOf = (
  d: Pick<SubmittedRequestForOwner, "deadline" | "notSent">,
  n = d.notSent
) =>
  n
    ? {
        at: n.at,
        canRetry: n.canRetry !== false && n.at < d.deadline,
        reason: n.error,
        wrote: n.wrote ?? null,
      }
    : null;
