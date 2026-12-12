import { z } from "zod";
import { clock } from "../../core/clock";
import { isEventHandedToTurn } from "../../desk-reads/agent-reads";
import { readDesk } from "../../desk-reads/desk-read";
import { decisionAnswerEventIdOf } from "../../events/events";
import type { AgentQuestion } from "../../memory/decisions/agent-question-lines";
import { eventIdsOf, MARKS } from "../../memory/decisions/agent-question-lines";
import {
  actDueOf,
  actOutcomeOf,
} from "../../memory/decisions/agent-question-state";
import { agentQuestionsNow } from "../../memory/decisions/agent-questions";
import { LATER, liftLaterOf } from "../../memory/decisions/answer-decision";
import {
  rateSubmittedRequest,
  withdrawAnswer,
} from "../../memory/decisions/decision-after-answer";
import {
  actUndoRefusalOf,
  unsendDraft,
  unsendLineOf,
} from "../../memory/decisions/draft-unsend";
import { undoMoveEnd } from "../matters/correct-matter";
import { forgetTaps, oneAnswerAtATime } from "./answer-result";
import { removeEventByHisWord } from "./decision-event-calendar";

// After his answer to a card (`answer_decision`'s `undo` and `rate`): his Undo, which takes the answer back while it did
// nothing outside Life, and his mark on how Life did. One answer or Undo on a card at a time (`oneAnswerAtATime`).

/** Whether the asker's turn took his answer to `d` (its `decision.answered` handed to a turn): then Undo can't stop it. */
const isTakenOf = (d: AgentQuestion) => {
  const r = readDesk(
    (db) => isEventHandedToTurn(db, decisionAnswerEventIdOf(d)),
    false
  );
  return r.state === "ok" && r.value;
};

/** Whether `d`'s answer added an event Life can remove: written, in a calendar its `added` line names. */
const isRemovableOf = ({ added }: AgentQuestion) =>
  Boolean(added?.eventId && added.calendar && added.account && !added.error);

/**
 * What his Undo of his answer to `d` would do now, or null when there is none: an answered card whose answer did nothing
 * outside Life yet (no end, run or look; an event only where Life can remove it), or whose send its chat lets Life
 * delete for everyone now (`line`, what the other side will see), while the asker's turn has not taken it.
 */
export function undoOf(d: AgentQuestion, now = clock()) {
  const act = actDueOf(d);
  // An act still running (its outcome line not in yet) holds the card: an Undo now would let it send or end twice.
  const isRunning = act !== undefined && !actOutcomeOf(d, act);
  if (
    d.state !== "answered" ||
    isRunning ||
    d.end ||
    (d.added && !isRemovableOf(d)) ||
    d.ran ||
    d.doneSeen
  ) {
    return null;
  }
  const { draft, send } = d;
  if (send) {
    // Only its message (or the parts of it that went), deleted.
    const line =
      send.eventId && draft ? unsendLineOf(draft, send.at, now) : undefined;
    return line && !isTakenOf(d) ? { line } : null;
  }
  return isTakenOf(d) ? null : { line: null };
}

/** `answer_decision`'s arguments on a card he answered: his Undo, or his mark ("How am I doing?", `rateOffersOf`). */
export const AFTER_ANSWER = {
  rate: z
    .enum(MARKS)
    .nullable()
    .optional()
    .describe(
      "His mark on how Life did on this answered card (its `rate` in `read_thread`); null takes his mark back"
    ),
  undo: z
    .literal(true)
    .optional()
    .describe(
      "Undo his answer to this card (its `undo` in `read_thread`), or his Mark as done or Drop on a your move card (`move:…`, while its `undo` shows)"
    ),
};

/** His mark on card `ref` (one `rated` line, nothing else changes), or his Undo of his answer (`undoAnswer`); never both at once. */
export function afterAnswer(
  ref: string,
  { rate, undo: isUndo }: { rate?: (typeof MARKS)[number] | null; undo?: true }
) {
  if (rate !== undefined && isUndo) {
    return Promise.reject(
      new Error("Not done: `undo` and `rate` are two answers; send one.")
    );
  }
  return rate === undefined
    ? undoAnswer(ref)
    : Promise.resolve({
        done: [rateSubmittedRequest(ref, rate)],
        kind: "agent question",
        ref,
      });
}

/**
 * His Undo of his answer to card `ref` (`answer_decision` with `undo`): its calendar event removed, or a sent draft deleted for everyone first, where its
 * chat allows it (reported only once its network confirmed), then the answer withdrawn and the card open again. Refused,
 * with what was done, once the asker's turn took it or the answer did something outside Life; the desk's tick stops a
 * turn queued on it (`stopWithdrawn`).
 */
export const undoAnswer = (ref: string, remove = removeEventByHisWord) =>
  oneAnswerAtATime(ref, "undo", () => undo(ref, remove));

async function undo(ref: string, remove: typeof removeEventByHisWord) {
  const d = agentQuestionsNow(clock(), {
    includeOwnerComposedMessages: true,
  }).find((x) => x.id === ref);
  if (!d?.answer) {
    // His Mark as done or Drop on a your move card: what it closed opens again.
    const reopened = ref.startsWith("move:")
      ? await undoMoveEnd(ref)
      : undefined;
    if (reopened) {
      forgetTaps(ref);
      return {
        changed: { state: "open" },
        done: reopened,
        kind: "your move",
        ref,
      };
    }
    // His Later is the one answer to a check that isn't a decision Undo takes back.
    const lifted = await liftLaterOf(ref);
    if (lifted) {
      forgetTaps(ref);
      return {
        changed: { answer: LATER, state: "open" },
        done: lifted,
        kind: "later",
        ref,
      };
    }
    throw new Error(`Not done: ${ref} has no answer of his to undo.`);
  }
  const refusal = d.send && d.draft && actUndoRefusalOf(d.draft);
  if (refusal) {
    throw new Error(refusal);
  }
  if (!undoOf(d)) {
    throw new Error(
      d.send
        ? "Not done: the message went, and its chat doesn't let Life delete it now."
        : "Not done: what your answer started is under way, or its agent already acted on it."
    );
  }
  let unsent: string | undefined;
  const { added, draft, send } = d;
  if (send?.eventId && draft) {
    await unsendDraft(draft, eventIdsOf(send), send.at);
    unsent = send.eventId;
  }
  // Its calendar event removed first: the card opens only once it is gone.
  const removed = added ? await remove(added) : undefined;
  const line = withdrawAnswer(ref, { removed, unsent });
  return {
    changed: {
      decision: ref,
      deleted: Boolean(unsent),
      state: "open",
      ...(removed ? { removed: true } : {}),
    },
    done: [line],
    kind: "agent question",
    ref,
  };
}
