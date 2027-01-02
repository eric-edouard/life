import { z } from "zod";

import { isEventHandedToTurn } from "../../agent-service-reads/agent-reads";
import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { checkHostTakeover } from "../../core/host-lease";
import { notDone } from "../../core/refused";
import { requestAnswerEventIdOf } from "../../events/events";
import { browserNeedOf } from "../../memory/asks/needs";
import {
  LATER,
  liftLaterOf,
} from "../../memory/needs-owner/answer-owner-request";
import {
  isActRunningOf,
  rateSubmittedRequest,
  recordPartsDeleted,
  withdrawAnswer,
} from "../../memory/owner-requests/owner-request-after-answer";
import type { OptionMarkUndoPolicy } from "../../memory/owner-requests/request-submission";
import {
  OPTION_MARK_RULES,
  optionMarksOf,
} from "../../memory/owner-requests/request-submission";
import {
  actUndoRefusalOf,
  unsendDraft,
  unsendLineOf,
} from "../../memory/owner-requests/requests-for-owner";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  eventIdsOf,
  MARKS,
} from "../../memory/owner-requests/submitted-request-events";
import { actDueOf } from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { undoMoveEnd } from "../matters/correct-matter";
import { closeSignInSession } from "../site-sign-in/sign-in-by-his-word";
import {
  forgetTaps,
  forgetWithdrawnInFlight,
  oneAnswerAtATime,
} from "./answer-result";
import { removeEventByHisWord } from "./owner-request-event-calendar";

// After his answer to a card (`answer_request_for_owner`'s `undo` and `rate`): his Undo, which takes the answer back while it did
// nothing outside Life, and his mark on how Life did. One answer or Undo on a card at a time (`oneAnswerAtATime`).

/** Whether the asker's turn took his answer to `d` (its `requestForOwner.answered` handed to a turn): then Undo can't stop it. */
const isTakenOf = (d: SubmittedRequestForOwner) => {
  const r = readAgentServiceStore(
    (db) => isEventHandedToTurn(db, requestAnswerEventIdOf(d)),
    false
  );
  return r.state === "ok" && r.value;
};

/** When `d`'s send began, its first message's time at the latest (`send-started`): a chat's delete window counts from it, never from the outcome after its last part. */
export const firstSentAtOf = (
  d: Pick<SubmittedRequestForOwner, "sendStarted"> & {
    send: { at: string };
  }
) => d.sendStarted?.at ?? d.send.at;

/** Whether `d`'s answer added an event Life can remove: written, in a calendar its `added` line names. */
const isRemovableOf = ({ added }: SubmittedRequestForOwner) =>
  added !== undefined &&
  added.eventId !== undefined &&
  added.eventId !== "" &&
  added.calendar !== undefined &&
  added.calendar !== "" &&
  added.account !== undefined &&
  added.account !== "" &&
  (added.error === undefined || added.error === "");

type UndoDecision = { line: string | null } | null;

/** One evaluator per `OptionMarkUndoPolicy`: every policy in `OPTION_MARK_RULES` is handled explicitly. */
const UNDO_POLICY_HANDLERS: Record<
  OptionMarkUndoPolicy,
  (
    d: SubmittedRequestForOwner,
    now: Date,
    isTaken: () => boolean
  ) => UndoDecision
> = {
  before_outcome: (d, _now, isTaken) =>
    d.end !== undefined || d.doneSeen !== undefined || isTaken()
      ? null
      : { line: null },
  before_taken: (_d, _now, isTaken) => (isTaken() ? null : { line: null }),
  // His sign-in started nothing outside Life: its Undo closes the browser whenever, even once the worker took the answer.
  even_after_taken: () => ({ line: null }),
  if_removable: (d, _now, isTaken) =>
    (d.added !== undefined && !isRemovableOf(d)) || isTaken()
      ? null
      : { line: null },
  if_unsent: (d, now, isTaken) => {
    const { draft, send } = d;
    if (send === undefined) {
      return isTaken() ? null : { line: null };
    }
    // Only its message (or the parts of it that went), deleted.
    const line =
      send.eventId !== undefined && send.eventId !== "" && draft !== undefined
        ? unsendLineOf(draft, firstSentAtOf({ ...d, send }), now)
        : undefined;
    return line !== undefined && line !== "" && !isTaken() ? { line } : null;
  },
  never: () => null,
};

/** The `undoPolicy` rules that govern an answered card: every mark on its picked option(s), plus any stored outcome or act. */
function undoPoliciesOf(
  d: SubmittedRequestForOwner,
  act: ReturnType<typeof actDueOf>
): OptionMarkUndoPolicy[] {
  const { answer } = d;
  const picked = answer
    ? d.options.filter((o) => answer.options.includes(o.id))
    : [];
  const policies = new Set<OptionMarkUndoPolicy>(
    picked.flatMap((o) =>
      optionMarksOf(o).map((m) => OPTION_MARK_RULES[m].undoPolicy)
    )
  );
  // A browser card's browser was returned to its worker (CAPTCHA) or destroyed (page) with the answer.
  if (act === "run" || browserNeedOf(d.needs) !== undefined) {
    policies.add("never");
  }
  if (d.end !== undefined || d.doneSeen !== undefined) {
    policies.add("before_outcome");
  }
  if (d.added !== undefined) {
    policies.add("if_removable");
  }
  if (d.send !== undefined) {
    policies.add("if_unsent");
  }
  if (policies.size === 0) {
    policies.add("before_taken");
  }
  return [...policies];
}

/**
 * What his Undo of his answer to `d` would do now, or null when there is none: an answered card whose answer did nothing
 * outside Life yet (no end or look; an event only where Life can remove it), or whose send its chat lets Life
 * delete for everyone now (`line`, what the other side will see), while the asker's turn has not taken it; a sign-in
 * (its `signsIn` option) at any time, its Undo closing the browser.
 */
export function undoOf(d: SubmittedRequestForOwner, now = clock()) {
  const act = actDueOf(d);
  // An act still running (its outcome line not in yet) holds the card: an Undo now would let it send or end twice. A
  // send runs only once its turn came (`send-started`): one still waiting its turn is undone, and never goes.
  if (d.state !== "answered" || isActRunningOf(d, act)) {
    return null;
  }
  let taken: boolean | undefined;
  const isTaken = () => {
    taken ??= isTakenOf(d);
    return taken;
  };
  let line: string | null = null;
  for (const policy of undoPoliciesOf(d, act)) {
    const decision = UNDO_POLICY_HANDLERS[policy](d, now, isTaken);
    if (decision === null) {
      return null;
    }
    if (decision.line !== null) {
      line = decision.line;
    }
  }
  return { line };
}

/** `answer_request_for_owner`'s arguments on a card he answered: his Undo, or his mark ("How am I doing?", `rateOffersOf`). */
export const AFTER_ANSWER = {
  rate: z
    .enum(MARKS)
    .nullable()
    .optional()
    .describe(
      "{{owner}}'s mark on how Life did on this answered card (its `rate` in `read_life_conversation`); null takes {{owner}}'s mark back"
    ),
  undo: z
    .literal(true)
    .optional()
    .describe(
      "Undo {{owner}}'s answer to this card (its `undo` in `read_life_conversation`), or {{owner}}'s Mark step done or Drop on a your move card (`move:…`, while its `undo` shows)"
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
 * His Undo of his answer to card `ref` (`answer_request_for_owner` with `undo`): its calendar event removed, or a sent draft deleted for everyone first, where its
 * chat allows it (reported only once its network confirmed), then the answer withdrawn and the card open again. Refused,
 * with what was done, once the asker's turn took it or the answer did something outside Life; the agent service's tick stops a
 * turn queued on it (`stopWithdrawn`).
 */
export const undoAnswer = (ref: string, remove = removeEventByHisWord) =>
  oneAnswerAtATime(ref, UNDO_SAID, () => undo(ref, remove));
/** What his Undo says, to share a retry of it. */
const UNDO_SAID = "undo";

/** His answer withdrawn; on a sign-in card, its signed-in browser closes too as the card opens again. */
const withdrawAndClose = async (
  ref: string,
  done: Parameters<typeof withdrawAnswer>[1]
): ReturnType<typeof withdrawAnswer> => {
  // The answer it withdrew shares no result any more, from the instant its line is written and before the browser
  // closes: the same tap again (a send waiting its turn's) is a new answer. Nothing else in flight is touched.
  const line = await withdrawAnswer(ref, done, undefined, (withdrawn) =>
    forgetWithdrawnInFlight(ref, withdrawn)
  );
  await closeSignInSession(ref, { signOut: true });
  return line;
};

async function undo(ref: string, remove: typeof removeEventByHisWord) {
  if (checkHostTakeover().stopped) {
    throw notDone("Another computer took over Life.");
  }
  const d = agentQuestionsNow(clock(), {
    includeOwnerComposedMessages: true,
  }).find((x) => x.id === ref);
  if (!d?.answer) {
    // His Mark step done or Drop on a your move card: what it closed opens again.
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
    // His Later is the one answer to a check that isn't a request Undo takes back.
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
    throw notDone(`${ref} has no answer of his to undo.`);
  }
  const refusal = d.send && d.draft && actUndoRefusalOf(d.draft);
  if (refusal) {
    throw new Error(refusal);
  }
  if (!undoOf(d)) {
    throw notDone(
      d.send
        ? "the message went, and its chat doesn't let Life delete it now."
        : "what your answer started is under way, or its agent already acted on it."
    );
  }
  let unsent: string | undefined;
  const { added, draft, send } = d;
  if (
    send?.eventId !== undefined &&
    send.eventId !== "" &&
    draft !== undefined
  ) {
    await unsendDraft(draft, {
      deleted: d.partsDeleted?.deleted,
      eventIds: eventIdsOf(send),
      onDeleted: (deleted) => recordPartsDeleted(ref, deleted),
      sentAt: firstSentAtOf({ ...d, send }),
    });
    unsent = send.eventId;
  }
  // Its calendar event removed first: the card opens only once it is gone.
  const removed = added ? await remove(added) : undefined;
  const line = await withdrawAndClose(ref, { removed, unsent });
  return {
    changed: {
      deleted: unsent !== undefined,
      requestForOwner: ref,
      state: "open",
      ...(removed !== undefined && removed !== "" ? { removed: true } : {}),
    },
    done: [line],
    kind: "agent question",
    ref,
  };
}
