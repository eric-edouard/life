import type { z } from "zod";

import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { OWNER_ASKER } from "../../core/life-names";
import { log } from "../../core/log";
import { notDone } from "../../core/refused";
import { recordMatterControl } from "../matters/matter-controls";
import { readMergedInto } from "../matters/matter-index-reads";
import { localDate } from "../time/zone-store";
import {
  inOwnerRequestsTurn,
  OWNER_REQUESTS_BUSY,
} from "./owner-requests-lock";
import type {
  Answered,
  MARKS,
  SubmittedRequestForOwner,
} from "./submitted-request-events";
import {
  AnswerWithdrawn,
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  PartsDeleted,
  Rated,
  SendFailed,
  SendUnscheduled,
} from "./submitted-request-events";
import { actDueOf, actOutcomeOf, readAll } from "./submitted-request-state";

/**
 * The cards "How am I doing?" asks about, with his mark so far (null: none): sampled by code, at most one a day, the first
 * agent's card he answered in Life's app that local day (`via` connector: the app open, so a free moment), never one the
 * gate read as sensitive (`silent`). Worked out from the requests for the owner; nothing is stored, so dismiss and silence write nothing.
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
    schemaVersion: OWNER_REQUESTS_VERSION,
  };
  appendJsonl(OWNER_REQUESTS, Rated, [line]);
  // On the matter it was folded into, if it was.
  const matter =
    typeof d.matter === "string" && d.matter !== ""
      ? readMergedInto()(d.matter)
      : undefined;
  if (typeof matter === "string" && matter !== "") {
    recordMatterControl(
      matter,
      { feedback: mark && FEEDBACK_OF_MARK[mark], kind: "feedback" },
      { now }
    );
  }
  return line;
}

/**
 * Whether the act `act` his answer to `d` started is still running, so no Undo: a send only once its turn came
 * (`send-started`, no outcome yet; one waiting its turn is undone, and never goes), any other act until its outcome.
 */
export const isActRunningOf = (
  d: Pick<SubmittedRequestForOwner, "send" | "sendStarted"> &
    Parameters<typeof actOutcomeOf>[0],
  act: ReturnType<typeof actDueOf>
) =>
  act === "send"
    ? Boolean(d.sendStarted && !d.send)
    : act !== undefined && !actOutcomeOf(d, act);

/**
 * His Undo of his answer to card `id`: an `answer-withdrawn` line voids it and the card is open again. Refused once
 * what it did can't be taken back here: an outcome line (an end, a look, an event added unless Life removed it
 * first: `removed`, its id), or a send unless Life deleted that message first (`unsent`, its id). Host refuses it too
 * once the asker's turn took the answer.
 */
export function withdrawAnswer(
  id: string,
  { removed, unsent }: Pick<AnswerWithdrawn, "removed" | "unsent"> = {},
  now = clock(),
  onCommitted?: (withdrawn: Answered) => void
) {
  // Read, check and append in one turn: a send can't start between his Undo's check and its line. `onCommitted` runs
  // in that turn, once the line is written, with the answer it withdrew (host: that answer's in-flight call forgotten
  // before anything else can run).
  return inOwnerRequestsTurn(() => {
    const withdrawn = readAll().get(id)?.answer;
    const line = withdrawAnswerInTurn(id, { removed, unsent }, now);
    if (withdrawn) {
      onCommitted?.(withdrawn);
    }
    return line;
  });
}

/** Records the messages `deleted` of card `id`'s send his Undo deleted before it stopped (`parts-deleted`): a retry skips them. */
export const recordPartsDeleted = (
  id: string,
  deleted: readonly string[],
  now = clock()
) =>
  inOwnerRequestsTurn(() => {
    const line: z.infer<typeof PartsDeleted> = {
      at: now.toISOString(),
      deleted: [...deleted],
      id,
      kind: "parts-deleted",
      schemaVersion: OWNER_REQUESTS_VERSION,
    };
    appendJsonl(OWNER_REQUESTS, PartsDeleted, [line]);
    return line;
  });

/** `withdrawAnswer`'s read, checks and line, in its turn. */
function withdrawAnswerInTurn(
  id: string,
  { removed, unsent }: Pick<AnswerWithdrawn, "removed" | "unsent">,
  now: Date
) {
  const d = readAll().get(id);
  if (!d?.answer) {
    throw notDone(`${id} has no answer to undo.`);
  }
  if (d.answer.purchase || d.answer.purchaseReport)
    throw notDone("A purchase answer cannot be undone.");
  const act = actDueOf(d);
  if (isActRunningOf(d, act)) {
    throw notDone(`the ${act} his answer started is still running.`);
  }
  const added =
    typeof removed === "string" &&
    removed !== "" &&
    d.added?.eventId === removed
      ? undefined
      : d.added;
  const done = d.end ?? added ?? d.doneSeen;
  if (done) {
    throw notDone(
      `his answer already ${done.kind === "done-seen" ? "had Life look for the step" : `${done.kind} (${done.at})`}.`
    );
  }
  // Only its sent message, deleted, is undone.
  const { send } = d;
  if (
    send &&
    !(typeof unsent === "string" && unsent !== "" && send.eventId === unsent)
  ) {
    throw notDone(
      "his answer sent the draft; only deleting that message undoes it."
    );
  }
  const line: AnswerWithdrawn = {
    at: now.toISOString(),
    id,
    kind: "answer-withdrawn",
    schemaVersion: OWNER_REQUESTS_VERSION,
    ...(typeof removed === "string" && removed !== "" ? { removed } : {}),
    ...(typeof unsent === "string" && unsent !== "" ? { unsent } : {}),
  };
  appendJsonl(OWNER_REQUESTS, AnswerWithdrawn, [line]);
  log("requestForOwner.answered", {
    id,
    removed: Boolean(removed),
    undone: true,
    unsent: Boolean(unsent),
  });
  return line;
}

export {
  recordHandOver,
  recordPurchaseResult,
  settleInterruptedPurchases,
} from "./purchase-attempts";
/** Why a Send waits for his newer one still running into the same chat. */
export const NEWER_STILL_GOING =
  "a newer message he sent into its chat is still going: answer again only if it ends not sent.";

/** Whether a scheduled send refused with `words` may still go at a later tick: his other send running there, or the cards' lock taken. */
export const isPassingHold = (words: string | undefined) =>
  words === NEWER_STILL_GOING || words === OWNER_REQUESTS_BUSY;

/** Cancels a scheduled send (`send-unscheduled`), reopening the draft. Refused once answered or no longer scheduled. */
export function unscheduleSubmittedRequest(
  id: string,
  now = clock(),
  onCommitted?: () => void
) {
  return inOwnerRequestsTurn(() => {
    const d = readAll().get(id);
    if (!d) {
      throw notDone(`no request ${id}.`);
    }
    if (d.answer || d.withdrawn || !d.schedule) {
      throw notDone(`${id} is not scheduled.`);
    }
    const line: z.infer<typeof SendUnscheduled> = {
      at: now.toISOString(),
      id,
      kind: "send-unscheduled",
      schemaVersion: OWNER_REQUESTS_VERSION,
    };
    appendJsonl(OWNER_REQUESTS, SendUnscheduled, [line]);
    onCommitted?.();
    log("requestForOwner.unscheduled", { id });
    return line;
  });
}

/** Appends one durable `not sent:` line for a scheduled card whose due window passed while the computer was off, if still scheduled. */
export function failMissedScheduledSend(
  id: string,
  error: string,
  now = clock()
): Promise<SendFailed | undefined> {
  return inOwnerRequestsTurn(() => {
    const stored = readAll().get(id);
    if (!stored?.schedule || stored.answer || stored.withdrawn) {
      return undefined;
    }
    const line: SendFailed = {
      at: now.toISOString(),
      error,
      id,
      kind: "send-failed",
      schemaVersion: OWNER_REQUESTS_VERSION,
    };
    appendJsonl(OWNER_REQUESTS, SendFailed, [line]);
    return line;
  });
}
