import { z } from "zod";
import { clock } from "../core/clock";
import { LATER, liftLaterOf } from "../memory/answer-check";
import { rateDecision, withdrawAnswer } from "../memory/decision-after-answer";
import { type Decision, eventIdsOf, MARKS } from "../memory/decision-lines";
import { actDueOf, actOutcomeOf } from "../memory/decision-state";
import { decisionsNow } from "../memory/decisions";
import { isBatchOf } from "../memory/draft";
import { unsendDraft, unsendLineOf } from "../memory/draft-send";
import { forgetTaps, running } from "./answer-result";
import { readDesk } from "./desk-read";
import { decisionAnswerEventIdOf } from "./events";

// After his answer to a card (`answer_check`'s `undo` and `rate`): his Undo, which takes the answer back while it did
// nothing outside Life, and his mark on how Life did. One answer or Undo on a card at a time (`answerWithResult`'s `running`).

/** Whether the asker's turn took his answer to `d` (its `decision.answered` handed to a turn): then Undo can't stop it. */
const isTakenOf = (d: Decision) => {
  const r = readDesk(
    (db) =>
      db
        .query<{ n: number }, [string]>(
          "select count(*) as n from event where event_id = ? and handed > 0"
        )
        .get(decisionAnswerEventIdOf(d))?.n ?? 0,
    0
  );
  return r.state === "ok" && r.value > 0;
};

/**
 * What his Undo of his answer to `d` would do now, or null when there is none: an answered card whose answer did nothing
 * outside Life yet (no end, event, run or look), or whose send its chat lets Life delete for everyone now (`line`, what
 * the other side will see), while the asker's turn has not taken it.
 */
export function undoOf(d: Decision, now = clock()) {
  const act = actDueOf(d);
  // An act still running (its outcome line not in yet) holds the card: an Undo now would let it send or end twice.
  const isRunning = act !== undefined && !actOutcomeOf(d, act);
  if (
    d.state !== "answered" ||
    isRunning ||
    d.end ||
    d.added ||
    d.ran ||
    d.doneSeen
  ) {
    return null;
  }
  const [send] = d.sends;
  if (send) {
    // A batch's sends are never undone: only a one-draft card's message (or the parts of it that went), deleted.
    const [draft] = d.drafts;
    const line =
      send.eventId && draft && !isBatchOf(d)
        ? unsendLineOf(draft, send.at, now)
        : undefined;
    return line && !isTakenOf(d) ? { line } : null;
  }
  return isTakenOf(d) ? null : { line: null };
}

/** `answer_check`'s arguments on a card he answered: his Undo, or his mark ("How am I doing?", `rateOffersOf`). */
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
    .describe("Undo his answer to this card (its `undo` in `read_thread`)"),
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
        done: [rateDecision(ref, rate)],
        kind: "decision",
        ref,
      });
}

/**
 * His Undo of his answer to card `ref` (`answer_check` with `undo`): a sent draft deleted for everyone first, where its
 * chat allows it (reported only once its network confirmed), then the answer withdrawn and the card open again. Refused,
 * with what was done, once the asker's turn took it or the answer did something outside Life; the desk's tick stops a
 * turn queued on it (`stopWithdrawn`).
 */
export function undoAnswer(ref: string) {
  // One answer or Undo on a card at a time, with the answers (`running`).
  if (running.has(ref)) {
    return Promise.reject(
      new Error(`Not done: another answer to ${ref} is being recorded.`)
    );
  }
  const result = undo(ref).finally(() => running.delete(ref));
  running.set(ref, { call: { report: () => undefined }, result, said: "undo" });
  return result;
}

async function undo(ref: string) {
  const d = decisionsNow().find((x) => x.id === ref);
  if (!d?.answer) {
    // His Later is the one answer to a check that isn't a decision Undo takes back.
    const lifted = await liftLaterOf(ref, d?.matter ?? undefined);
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
  if (!undoOf(d)) {
    throw new Error(
      d.sends.length > 0
        ? "Not done: the message went, and its chat doesn't let Life delete it now."
        : "Not done: what your answer started is under way, or its agent already acted on it."
    );
  }
  let unsent: string | undefined;
  const [send] = d.sends;
  const [draft] = d.drafts;
  if (send?.eventId && draft && !isBatchOf(d)) {
    await unsendDraft(draft, eventIdsOf(send), send.at);
    unsent = send.eventId;
  }
  const line = withdrawAnswer(ref, unsent);
  return {
    changed: { decision: ref, deleted: Boolean(unsent), state: "open" },
    done: [line],
    kind: "decision",
    ref,
  };
}
