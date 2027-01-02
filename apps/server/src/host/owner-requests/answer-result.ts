import { isDeepStrictEqual } from "node:util";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { cardMoved, notDone } from "../../core/refused";
import { readAccessStatuses } from "../../memory/asks/access";
import { browserNeedOf } from "../../memory/asks/needs";
import type {
  BubbleEdit,
  StartAgent,
} from "../../memory/needs-owner/answer-owner-request";
import {
  answerRequestForOwner,
  askRevision,
  editDraftByHand,
  liftLaterOf,
} from "../../memory/needs-owner/answer-owner-request";
import {
  agentQuestionCheckOf,
  readVersionClosures,
} from "../../memory/needs-owner/owner-request-model";
import {
  isStaleVersion,
  STALE_WORDS,
} from "../../memory/owner-requests/defer-owner-request";
import { unscheduleSubmittedRequest } from "../../memory/owner-requests/owner-request-after-answer";
import type { Answered } from "../../memory/owner-requests/submitted-request-events";
import {
  doneSeenByOf,
  isOwnerComposedMessage,
} from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { notifyPluginEvent } from "../../plugins/loader";
import { isPendingPluginAction } from "../../plugins/plugin-actions";
import { isPendingPluginApproval } from "../../plugins/plugin-state";
import {
  addDirectoryEntryByHisWord,
  addOrganizationPersonByHisWord,
} from "../acts/change-directory-entry";
import { isPendingDeletion } from "../acts/pending-deletions";
import {
  changeRegisteredAgent,
  WAIT_MS,
} from "../agents/change-registered-agent";
import { isOwnersApp } from "../connector/tool-call";
import { QUICK_MS, ticksLimitMsOf } from "../matters/correct-matter";
import { endCardSendInFlight } from "../messaging/card-sends-in-flight";
import { freshenChannel } from "../messaging/chat-sync";
import {
  closeOwnerBrowser,
  isBrowserPopupOpen,
  releaseOwnerBrowser,
} from "../platform/browser-sessions";
import { clearComputerHandoff } from "../platform/computer-handoffs";
import {
  checkMessagesAutomation,
  showMessagesAutomationOnComputer,
} from "../platform/mac-access";
import { changeSetting } from "../settings/settings-gate";
import type { AnswerCall, PhoneAnswer } from "./answer-result-helpers";
import {
  answerNowIso,
  buildLifeAnswerResult,
  buildMoveEndHandlers,
  createAnswerStepReporter,
  forgetTaps,
  isNonDeferredSubmittedRequestAnswer,
  liveOwnerQuestionOf,
  ownerRequestResult,
  readRequestForAnswer,
  rememberedTap,
  rememberTap,
  repeatOf,
  resolveMoveClosure,
  resolveOwnerRequestAct,
  saidOf,
  sentFromOf,
  settlePendingDeletionSafe,
  settlePluginActionSafe,
  settlePluginApprovalSafe,
} from "./answer-result-helpers";
import { planOf } from "./answer-result-view";
import { lookForDone } from "./done-seen";
import { addEventByHisWord } from "./owner-request-event-calendar";
import { ALREADY_UNLOCKED_WHY } from "./unlock-host-ask";

export { forgetTaps } from "./answer-result-helpers";

// Read proof from stored answers and events. Return after recording the outcome, without waiting
// for the requester. Report each step and its time limit before running it.

async function answer(
  ref: string,
  a: PhoneAnswer,
  call: AnswerCall,
  via: Extract<Answered["via"], "ask" | "connector" | "standing">
) {
  const { answerKey, report } = call;
  // This answer's id, minted before anything can throw: its send's parts, and their end, are this answer's alone (never
  // a newer answer's), even when it throws.
  const answerId = Symbol(ref);
  const known = liveOwnerQuestionOf(ref);
  const proposed = known ?? readAll().get(ref);
  const ownerApp = via === "connector" && isOwnersApp(call);
  if (
    !ownerApp &&
    (isPendingPluginApproval(ref) || isPendingPluginAction(ref))
  ) {
    throw notDone("Approve or deny this plugin in Life on your phone or Mac.");
  }
  if (!ownerApp && isPendingDeletion(ref)) {
    throw notDone(
      "Confirm or cancel this deletion in Life on your phone or Mac."
    );
  }
  if (
    proposed?.draft?.replacesMessage !== undefined &&
    !isOwnerComposedMessage(proposed) &&
    proposed.options.some(
      (o) => o.outgoing === true && a.options.includes(o.id)
    ) &&
    (via !== "connector" ||
      !isOwnersApp(call) ||
      a.approvedEdit !== proposed.draft.replacesMessage)
  ) {
    throw notDone(
      "Review the original and approve this edit in Life on your phone or Mac."
    );
  }
  const fromScheduled =
    call.fromScheduled ?? (a.sendAtOnce === true ? "send_at_once" : undefined);
  const repeated = repeatOf(known, ref, a, answerKey, fromScheduled);
  if (repeated) {
    return await repeated;
  }
  // If the watcher or unlock wait already withdrew this unlock card as already unlocked in the gap after his phone
  // finished unlocking, return its settled result idempotently instead of failing his tap with `no_longer_open`.
  if (
    via === "connector" &&
    call.isHisPhone === true &&
    a.ownerVerified === true &&
    a.options.length === 1 &&
    (a.note ?? "") === "" &&
    known?.state === "withdrawn" &&
    known.withdrawn?.why === ALREADY_UNLOCKED_WHY &&
    known.options.some(
      (o) => o.unlocksHost === true && a.options.includes(o.id)
    )
  ) {
    return await ownerRequestResult(ref, answerKey);
  }
  if (fromScheduled !== undefined && known?.state !== "scheduled") {
    throw notDone(`${ref} is not scheduled.`);
  }
  // One press is its key when his app gives one (a fresh press on a card that came back is a new answer), else what it says.
  const tapKey = `${ref}|${fromScheduled === undefined ? "" : `${fromScheduled}|`}${answerKey ?? saidOf(a, fromScheduled)}`;
  const remembered = rememberedTap(tapKey);
  if (remembered) {
    return remembered;
  }
  // Before its words are read: a deletion from here on hides them on his settled card.
  const wordsReadAt = answerNowIso();
  const stored = readAll().get(ref);
  if (
    stored?.runtimeApproval !== undefined &&
    (stored.withdrawn !== undefined ||
      Date.parse(stored.deadline) <= Date.parse(wordsReadAt))
  ) {
    throw notDone(
      "This approval request expired. Use Continue task to resume."
    );
  }
  const open = await readRequestForAnswer(
    ref,
    known,
    fromScheduled !== undefined
  );
  const {
    act,
    closing,
    end,
    isDropped: requestIsDropped,
    limitMs,
  } = await resolveOwnerRequestAct(known, a, report);
  const starts = open.group === "your move" && a.options[0] === "start";
  // A your move's Mark step done or Drop, or an ending's Yes done, closes its steps/matter, read before the plan so its limit counts the ticks.
  const move = await resolveMoveClosure(open, a.options[0]);
  report({
    limitSeconds: Math.ceil(
      (limitMs +
        ticksLimitMsOf(move.closing) +
        (starts ? WAIT_MS : 0) +
        QUICK_MS) /
        1000
    ),
    plan: planOf(
      known,
      act,
      known ? closing : move.closing,
      starts,
      known ? requestIsDropped : move.isDropped
    ),
  });
  // A your move's Start: the agent service's start, as `change_registered_agent` asks it; its own plan is in this one.
  let start: Awaited<ReturnType<typeof changeRegisteredAgent>> | null = null;
  const startAgent: StartAgent = async (c, goal) => {
    start = await changeRegisteredAgent(
      // The card's matter.
      { action: "start", said: goal, step: c.matter?.id ?? c.ref },
      {
        ...call,
        report: (s) => {
          if (!Object.hasOwn(s, "plan")) {
            report(s);
          }
        },
      }
    );
    return { ask: "ask" in start ? start.ask : "" };
  };
  const { endEnding, endYourMove } = buildMoveEndHandlers(
    open,
    move,
    wordsReadAt,
    report
  );
  const browserNeed =
    known === undefined ? undefined : browserNeedOf(known.needs);
  if (browserNeed?.mode === "page" && isBrowserPopupOpen(browserNeed.browser)) {
    throw notDone("close the new window first before answering this card.");
  }
  const {
    answer: asRead,
    check,
    done,
    item,
    recordedAs,
  } = await answerRequestForOwner(open, a, via, {
    // Each part handed or confirmed names its card on its chat page at once (`card-sends-in-flight.ts`), until the
    // send line does.
    onStep: createAnswerStepReporter(ref, known, answerId, report),
    add: addEventByHisWord,
    addDirectoryEntry: (kind, name, fields) =>
      addDirectoryEntryByHisWord(kind, name, `New ${kind}: ${name}`, fields),
    addOrganizationPerson: (organization, person, role) =>
      addOrganizationPersonByHisWord(
        organization,
        person,
        role,
        `"Yes" to "${open.question}" (${open.ref})`
      ),
    answerKey,
    changeSetting: (changes, allowedBy) =>
      changeSetting(changes, allowedBy, "card", { by: "card" }),
    // His tap alone runs the live test (`run-check`) or places a step in Life's desktop surface: never a model on his token.
    checkMessagesAutomation: isOwnersApp(call)
      ? checkMessagesAutomation
      : undefined,
    showMessagesAutomationOnComputer: isOwnersApp(call)
      ? showMessagesAutomationOnComputer
      : undefined,
    deliver: call.deliver,
    end,
    endEnding,
    endYourMove,
    expectedDraftVersion: call.expectedDraftVersion,
    freshen: freshenChannel,
    grant: call.grant,
    fromScheduled,
    heldNow: call.heldNow,
    isOwnerApp: via === "connector" && isOwnersApp(call),
    isOwnerVerified:
      via === "connector" &&
      a.ownerVerified === true &&
      (proposed?.options.some(
        (o) => o.unlocksHost === true && a.options.includes(o.id)
      ) === true
        ? call.isHisPhone === true
        : isOwnersApp(call))
        ? true
        : undefined,
    look: lookForDone,
    scheduledAt: call.scheduledAt,
    sentFrom: sentFromOf(call, via),
    startAgent,
  }).finally(() => endCardSendInFlight(ref, answerId));
  if (isNonDeferredSubmittedRequestAnswer(check, asRead)) {
    await settlePluginApprovalSafe(ref, asRead.options, via, isOwnersApp(call));
    await settlePluginActionSafe(ref, asRead.options, via, isOwnersApp(call));
    await settlePendingDeletionSafe(
      ref,
      asRead.options,
      via,
      isOwnersApp(call)
    );
    void notifyPluginEvent({
      at: answerNowIso(),
      entityId: ref,
      meta: {
        option: asRead.options[0] ?? "",
        via,
      },
      summary: check.title,
      type: "exchange.settled",
    }).catch((error: unknown) =>
      log("run.error", { ...errorOf(error), step: "plugins.exchange-settled" })
    );
    if (
      known !== undefined &&
      doneSeenByOf(known) === "access" &&
      act !== "look"
    ) {
      clearComputerHandoff(ref);
    }
    if (browserNeed?.mode === "page") {
      await closeOwnerBrowser(browserNeed.browser);
    } else if (browserNeed?.mode === "captcha") {
      await releaseOwnerBrowser(browserNeed.browser);
    }
    return await ownerRequestResult(ref, answerKey);
  }
  const result = buildLifeAnswerResult(
    ref,
    check,
    asRead,
    done,
    item,
    recordedAs,
    start
  );
  // A, B, A are three answers. A failed Start stays open. Only a retry with the same tap key reuses the result.
  // A late end of an answer his Undo or edit already replaced remembers nothing: the card's taps are the newer one's.
  if (isCurrentAnswerOf(ref, done)) {
    forgetTaps(ref);
    if (
      (answerKey !== undefined && answerKey !== "") ||
      (start as { state?: string } | null)?.state !== "not_started"
    ) {
      rememberTap(tapKey, result);
    }
  }
  return result;
}

/** Whether the answer line among `done` (an agent's card's) is still card `ref`'s standing answer; true for a check with no such line (Life's own). */
const isCurrentAnswerOf = (ref: string, done: unknown[]) => {
  const line = done.find(
    (l) =>
      typeof l === "object" &&
      l !== null &&
      "kind" in l &&
      l.kind === "answered"
  );
  return (
    line === undefined || isDeepStrictEqual(readAll().get(ref)?.answer, line)
  );
};

/** The answers, edits and Undos being recorded now: an agent's card's by check and what each says, any other check's by check alone. */
const running = new Map<
  string,
  { result: Promise<Record<string, unknown>>; said: string }
>();
/** An agent's card (`dec_…`) is written under `owner-requests.lock`, each answer checked against the card as stored: its answers share by what they say. Life's own checks share by check. */
const runningKeyOf = (ref: string, said: string) =>
  ref.startsWith("dec_") ? `${ref}\u0000${said}` : ref;

/**
 * Share the in-flight result of identical answers, edits or Undos on one request (a retry of the same tap). On an
 * agent's card, different ones run each in turn: `owner-requests.lock` serializes their writes, each checked against
 * the card as stored then, so an Undo or an edit is never blocked by a send waiting its turn. On any other check, a
 * different answer while one is recorded is refused.
 */
export function oneAnswerAtATime(
  ref: string,
  said: string,
  run: () => Promise<Record<string, unknown>>
) {
  const key = runningKeyOf(ref, said);
  const first = running.get(key);
  if (first) {
    return first.said === said
      ? first.result
      : Promise.reject(
          new Error(`Not done: another answer to ${ref} is being recorded.`)
        );
  }
  const entry = { result: Promise.try(run), said };
  running.set(key, entry);
  // Only its own entry: a later call's under the same key (after an Undo forgot this one) is never dropped.
  const forget = () => {
    if (running.get(key) === entry) {
      running.delete(key);
    }
  };
  // Its caller observes its rejection; this end only forgets it.
  void entry.result.then(forget).catch(forget);
  return entry.result;
}

/** Forgets the in-flight call of the answer his Undo just withdrew (`withdrawn`, its stored line), and that one only: the same tap again is a new answer, checked against the card as it is now. */
export const forgetWithdrawnInFlight = (ref: string, withdrawn: Answered) => {
  const key = runningKeyOf(ref, saidOf(withdrawn));
  running.delete(key);
};

/** Forgets every other in-flight sharing on card `ref` once his Undo or his edit committed (`except`, the committing call's own `said`, stays): the same tap again is a new answer, checked against the card as it is now. Each call's own end still clears only its own entry. */
export const forgetInFlight = (ref: string, except: string) => {
  const kept = runningKeyOf(ref, except);
  for (const key of [...running.keys()]) {
    if (key !== kept && (key === ref || key.startsWith(`${ref}\u0000`))) {
      running.delete(key);
    }
  }
};

/**
 * Records his answer to the open check `ref` (`answerRequestForOwner`) and returns the proof: `done` (the lines written),
 * `changed`, `send`, `asker`. A repeat of an answered request's answer, under any key, returns its first result and
 * writes and sends nothing (`call.answerKey` finds the tap of a send a `not sent:` outcome voided). A second call on the
 * same check while one runs is `oneAnswerAtATime`'s, whatever its key (none, or the same tap's).
 */
export const answerWithResult = (
  ref: string,
  a: PhoneAnswer,
  call: AnswerCall,
  // `ask`: the main session's own card sent at once on his explicit ask (`sendOnHisAsk`), or fired from a `via: "ask"` schedule (`scheduled-sends.ts`).
  // `standing`: a worker's card sent on a scheduled wake under his `send-on-schedule` grant (`sendCardOnStandingGrant`), its one caller.
  via: Extract<Answered["via"], "ask" | "connector" | "standing"> = "connector"
) =>
  oneAnswerAtATime(
    ref,
    saidOf(
      a,
      call.fromScheduled ?? (a.sendAtOnce === true ? "send_at_once" : undefined)
    ),
    () => answer(ref, a, call, via)
  );

/** Cancels a scheduled send (`send-unscheduled`) inside `oneAnswerAtATime`, reopening the draft. */
export const unscheduleWithResult = (ref: string) =>
  oneAnswerAtATime(ref, "unschedule", async () => {
    const line = await unscheduleSubmittedRequest(ref, undefined, () => {
      forgetTaps(ref);
      forgetInFlight(ref, "unschedule");
    });
    const committed = readAll().get(ref);
    const closures =
      committed === undefined
        ? undefined
        : await readVersionClosures(committed);
    return {
      cardVersion:
        committed === undefined
          ? ""
          : agentQuestionCheckOf(
              committed,
              readAccessStatuses(),
              undefined,
              [],
              closures
            ).cardVersion,
      changed: { requestForOwner: ref, state: "open" },
      done: [line],
      kind: "agent question",
      ref,
    };
  });

/**
 * His change to card `ref`'s draft (`revise`), checked against the `cardVersion` he saw in the change's own turn
 * (`askRevision`); none named is refused, never asked to change words he may not have seen.
 */
export const reviseDraftWithVersion = async (
  ref: string,
  words: string,
  cardVersion: string | undefined
) => {
  if (cardVersion === undefined || cardVersion === "") {
    throw cardMoved(STALE_WORDS);
  }
  const known = liveOwnerQuestionOf(ref);
  const closures =
    known === undefined ? undefined : await readVersionClosures(known);
  return await askRevision(ref, words, undefined, {
    closures,
    named: cardVersion,
  });
};

/** What his edit says, and the card's version it named: two edits from different reads never share a result. */
const editSaidOf = (
  edit: { bubbles: readonly BubbleEdit[] },
  cardVersion: string | undefined
) => JSON.stringify(["edit", edit, cardVersion ?? null]);

/**
 * Hand edit of card `ref`'s draft inside `oneAnswerAtATime`: verifies `cardVersion` against the re-read open card,
 * writes his words on the same card (ending any Later on it), and returns its `ref` and new `cardVersion`.
 */
export const editDraftWithVersion = (
  ref: string,
  edit: { bubbles: readonly BubbleEdit[] },
  cardVersion: string | undefined
) => {
  const said = editSaidOf(edit, cardVersion);
  return oneAnswerAtATime(ref, said, async () => {
    const known = liveOwnerQuestionOf(ref);
    const open = await readRequestForAnswer(ref, known, true);
    if (isStaleVersion(cardVersion, open.cardVersion, Boolean(open.draft))) {
      throw cardMoved(STALE_WORDS);
    }
    // Checked again in the edit's own turn, against the card as stored then; what it committed comes from that turn.
    const next = await editDraftByHand(
      ref,
      edit,
      undefined,
      {
        closures:
          known === undefined ? undefined : await readVersionClosures(known),
        named: cardVersion,
      },
      () => {
        // From the instant his edit is written: a retry of a tap from before it neither returns its result nor shares one running.
        forgetTaps(ref);
        forgetInFlight(ref, said);
      }
    );
    // His edit ends a Later on it: the card is his to answer now. Side work: a failure leaves the edit standing.
    await liftLaterOf(ref).catch((error: unknown) =>
      log("run.error", { ...errorOf(error), step: "edit.lift-later" })
    );
    return {
      cardVersion: next.cardVersion,
      changed: { state: next.state },
      kind: "edited",
      ref: next.id,
    };
  });
};
