import type { z } from "zod";

import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { OWNER_ASKER } from "../../core/life-names";
import { log } from "../../core/log";
import { notDone } from "../../core/refused";
import { sourceRefOf } from "../corrections/deletions";
import { recordMatterControl } from "../matters/matter-controls";
import { readMergedInto } from "../matters/matter-index-reads";
import { localDate } from "../time/zone-store";
import { SOURCES } from "../units/sources";
import { inOwnerRequestsTurn } from "./owner-requests-lock";
import type {
  Answered,
  MARKS,
  SubmittedRequestForOwner,
} from "./submitted-request-events";
import {
  AnswerWithdrawn,
  eventIdsOf,
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  PartsDeleted,
  Rated,
  SendUnscheduled,
} from "./submitted-request-events";
import { actDueOf, actOutcomeOf, readAll } from "./submitted-request-state";

/**
 * The messages `card`'s send made, each by the ref a deletion of it records: its receipt read back as its source reads
 * the message (`messageIdOf`; a mail sent from an Apple Mail account is Gmail's copy). `isTraced` is false when one
 * can't be told, so deleting it could not reach what was learned from the card.
 */
export function readSentRefsOf(
  card: Pick<SubmittedRequestForOwner, "draft" | "send">
): { isTraced: boolean; refs: string[] } {
  const channel = card.draft?.channel;
  const source = SOURCES.find((s) => s.name === channel);
  let isTraced = true;
  const refs = (card.send ? eventIdsOf(card.send) : []).map((receipt) => {
    const id =
      source?.send?.messageIdOf?.(card.draft?.chat ?? "", receipt) ?? receipt;
    if (id.startsWith("$") || (source?.kind === "mail" && id === receipt)) {
      isTraced = false;
    }
    const own = SOURCES.find((s) => id.startsWith(`${s.name}:`))?.name;
    return sourceRefOf(own ?? channel, id);
  });
  return { isTraced, refs };
}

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
  const act = actDueOf(d);
  if (isActRunningOf(d, act)) {
    throw notDone(`the ${act} his answer started is still running.`);
  }
  const added = removed && d.added?.eventId === removed ? undefined : d.added;
  const done = d.end ?? added ?? d.doneSeen;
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
    schemaVersion: OWNER_REQUESTS_VERSION,
    ...(removed ? { removed } : {}),
    ...(unsent ? { unsent } : {}),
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
