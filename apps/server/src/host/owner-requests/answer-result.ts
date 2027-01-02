import { isDeepStrictEqual } from "node:util";

import { clock, MIN } from "../../core/clock";
import { LIFE_ASKER } from "../../core/life-names";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { cardMoved, notDone } from "../../core/refused";
import { readAccessStatuses } from "../../memory/asks/access";
import type { SentFrom } from "../../memory/asks/draft";
import { browserNeedOf } from "../../memory/asks/needs";
import type { MatterStepNow } from "../../memory/matters/matter-steps";
import { readMatterBookAndRecords } from "../../memory/matters/matters";
import type {
  BubbleEdit,
  EndByHisWord,
  OwnerAnswer,
  StartAgent,
} from "../../memory/needs-owner/answer-owner-request";
import {
  LATER,
  answerRequestForOwner,
  askRevision,
  editDraftByHand,
  liftLaterOf,
  resolveOptionClosureOf,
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
import { STEP } from "../../memory/owner-requests/owner-request-delivery";
import type { HeldNow } from "../../memory/owner-requests/owner-request-delivery";
import { hasOptionMarkWhere } from "../../memory/owner-requests/request-submission";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import type {
  Answered,
  SubmittedRequestForOwner,
} from "../../memory/owner-requests/submitted-request-events";
import {
  doneSeenByOf,
  eventIdsOf,
  isOwnerComposedMessage,
} from "../../memory/owner-requests/submitted-request-events";
import {
  ACT_RULES,
  actDueOf,
  actOf,
  actOutcomeOf,
  readAll,
} from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { readPeople } from "../../memory/people/read-people";
import { dayNow } from "../../memory/time/zone-store";
import { notifyPluginEvent } from "../../plugins/loader";
import {
  isPendingPluginAction,
  settlePluginAction,
} from "../../plugins/plugin-actions";
import {
  isPendingPluginApproval,
  settlePluginApproval,
} from "../../plugins/plugin-state";
import {
  addDirectoryEntryByHisWord,
  addOrganizationPersonByHisWord,
} from "../acts/change-directory-entry";
import {
  isPendingDeletion,
  settlePendingDeletion,
} from "../acts/pending-deletions";
import {
  changeRegisteredAgent,
  WAIT_MS,
} from "../agents/change-registered-agent";
import { isOwnersApp } from "../connector/tool-call";
import type { Caller, ProgressStep, ToolCall } from "../connector/tool-call";
import {
  closedStepOf,
  endByHisWord,
  QUICK_MS,
  ticksLimitMsOf,
} from "../matters/correct-matter";
import {
  endCardSendInFlight,
  noteCardPartSent,
} from "../messaging/card-sends-in-flight";
import { freshenChannel } from "../messaging/chat-sync";
import { readOpenRequestForOwner } from "../open-requests/open-requests";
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
import {
  changedOf,
  computerHandoffOfLines,
  doneSeenOfLines,
  planOf,
  readOwnerRequestResult,
} from "./answer-result-view";
import { lookForDone } from "./done-seen";
import { addEventByHisWord } from "./owner-request-event-calendar";

/** An answer with what only his paired Life app says beside it (`answer_request_for_owner`). */
type PhoneAnswer = OwnerAnswer & {
  /** The sent message whose edit he approved, as his phone showed it. */
  approvedEdit?: string;
  /** Owner apps only: send a scheduled draft now instead of waiting for `scheduledFor`. */
  sendAtOnce?: true;
};

type AnswerCall = ToolCall &
  Pick<Caller, "isHisPhone" | "isMacApp"> & {
    /** The `send-on-schedule` instruction id authorizing `via: "standing"`. */
    grant?: string;
    deliver?: Parameters<typeof answerRequestForOwner>[3] extends
      | { deliver?: infer D }
      | undefined
      ? D
      : never;
    expectedDraftVersion?: string;
    fromScheduled?: "fire" | "send_at_once";
    /** Read again as the send's turn comes: why it waits for his own Send after all (`sendCardOnHisAsk`, `sendCardOnStandingGrant`, scheduled sends). */
    heldNow?: HeldNow;
    scheduledAt?: string;
  };

// Read proof from stored answers and events. Return after recording the outcome, without waiting
// for the requester. Report each step and its time limit before running it.

const POLL_MS = 500;

const at = () => clock().toISOString();

/** One request card by `ref` from the live list (including typed cards). */
const questionOf = (ref: string) =>
  agentQuestionsNow(clock(), { includeOwnerComposedMessages: true }).find(
    (x) => x.id === ref
  );

/** The answer's proof for a request, composed from what is stored. */
async function ownerRequestResult(ref: string, key?: string) {
  let d = questionOf(ref) as SubmittedRequestForOwner;
  // A repeat arrives while the first call's send still runs or waits its turn in its chat (a dropped stream): wait for
  // its outcome, never send. The read times it (`withOutcomeOf`: from its `send-started`, or the sends ahead of it).
  while (actDueOf(d) === "send" && !actOutcomeOf(d, "send")) {
    await Bun.sleep(POLL_MS);
    d = questionOf(ref) as SubmittedRequestForOwner;
  }
  return await readOwnerRequestResult(d, ref, key);
}

/** A non-request answer's result by check and answer, kept in memory a while: a repeat after a dropped connection gets it, not "no open check". */
const TAP_MEMORY_MS = 10 * MIN;
const taps = new Map<string, { at: number; result: Record<string, unknown> }>();

function rememberedTap(key: string) {
  const tap = taps.get(key);
  return tap && !(clock().getTime() - tap.at > TAP_MEMORY_MS)
    ? tap.result
    : undefined;
}

export function forgetTaps(ref: string) {
  for (const k of taps.keys()) {
    if (k.startsWith(`${ref}|`)) {
      taps.delete(k);
    }
  }
}

function rememberTap(key: string, result: Record<string, unknown>) {
  const t = clock().getTime();
  for (const [k, v] of taps) {
    if (t - v.at > TAP_MEMORY_MS) {
      taps.delete(k);
    }
  }
  taps.set(key, { at: t, result });
}

/** Resolve the steps an option closes before planning, using the same `resolveOptionClosureOf` that populates pre-tap `closes` and `cardVersion`. */
async function readClosingSummary(
  d: {
    group?: RequestForOwner["group"];
    hasDraft?: boolean;
    matter?: string;
    options?: readonly {
      closesReply?: true;
      discards?: true;
      ends?: "matter" | "step";
      icon?: string;
      id: string;
      label?: string;
      outgoing?: true;
    }[];
    subject?: string;
  },
  option: string
) {
  const { book, ownerSteps } = await readMatterBookAndRecords(
    await readPeople(),
    dayNow()
  );
  const resolved = resolveOptionClosureOf(
    {
      group: d.group,
      hasDraft: d.hasDraft,
      matter: d.matter,
      options: d.options ?? [],
      subject: d.subject,
    },
    option,
    book,
    ownerSteps
  );
  const emptyClosing: MatterStepNow[] = [];
  return (
    resolved ?? {
      closeWhole: true,
      closing: emptyClosing,
      closure: undefined,
      matterId: undefined,
      problem: undefined,
    }
  );
}

/** What a your move card's Mark step done or Drop, or an ending card's Yes done, closes (`readClosingSummary`). Its own function keeps `answer` under fallow's complexity limit. */
const moveClosingOf = (c: RequestForOwner, option: string | undefined) =>
  readClosingSummary(
    {
      group: c.group,
      matter: c.matter?.id ?? (c.group === "ending" ? c.ref : undefined),
      options: c.options,
      subject: c.subject ?? undefined,
    },
    option ?? ""
  );

/** Plan the send or closure and include the affected steps in the time limit. */
async function resolveOwnerRequestAct(
  known: SubmittedRequestForOwner | undefined,
  a: OwnerAnswer,
  report: ToolCall["report"]
) {
  const act =
    known?.state === "open" || known?.state === "scheduled"
      ? actOf(known, a.options, a.note)
      : undefined;
  const { closeWhole, closing, closure, matterId, problem } =
    known && act === "end"
      ? await readClosingSummary(
          {
            ...known,
            hasDraft:
              known.draft !== undefined && !isOwnerComposedMessage(known),
          },
          a.options[0] ?? ""
        )
      : {
          closeWhole: true,
          closing: [],
          closure: undefined,
          matterId: undefined,
          problem: undefined,
        };
  const isDropped = closure?.action === "drop";
  const end: EndByHisWord = async (d) => {
    if (problem) {
      throw new Error(problem);
    }
    if (closing.length === 0 && matterId === undefined) {
      return [];
    }
    return await endByHisWord(
      closing,
      `"${d.options.find((o) => o.id === a.options[0])?.label}" on "${d.title}" (${d.id})`,
      (ticked, of, key) =>
        report({
          at: at(),
          done: ticked,
          key,
          of,
          step: closedStepOf(isDropped),
        }),
      isDropped,
      matterId,
      closeWhole
    );
  };
  // An end takes what its ticks take.
  const actMs =
    known && act !== undefined && act !== "end"
      ? ACT_RULES[act].limitMs(known)
      : 0;
  return {
    act,
    closing,
    end,
    isDropped,
    limitMs: actMs + ticksLimitMsOf(closing),
  };
}

/** Only a submitted request answered without Later has a stored result to look up. */
const isNonDeferredSubmittedRequestAnswer = (
  c: RequestForOwner,
  a: OwnerAnswer
) => c.group === "agent question" && a.options[0] !== LATER;

/** What an answer says, and the card's version it named, to tell a repeat of it from another answer: a tap from another read of the card is another answer. */
const saidOf = (
  a: Pick<
    PhoneAnswer,
    | "cardVersion"
    | "name"
    | "note"
    | "options"
    | "person"
    | "sendAtOnce"
    | "until"
  >,
  fromScheduled?: "fire" | "send_at_once"
) =>
  JSON.stringify([
    a.cardVersion ?? null,
    a.options,
    a.note || null,
    a.person ?? null,
    a.name ?? null,
    a.until ?? null,
    ...(a.sendAtOnce === true ? ["sendAtOnce"] : []),
    ...(fromScheduled !== undefined ? [fromScheduled] : []),
  ]);

/**
 * The open request `ref` his answer goes to: his open typed card, a scheduled card (for `sendAtOnce`, firing or hand edit),
 * and a Face ID check (held off the open requests while his phone's Ask Life confirms it inline) from the card itself,
 * any other from the open requests.
 */
const readRequestForAnswer = async (
  ref: string,
  known?: SubmittedRequestForOwner,
  allowScheduled = false
) => {
  if (
    known &&
    ((isOwnerComposedMessage(known) && known.state === "open") ||
      (allowScheduled && known.state === "scheduled") ||
      (hasOptionMarkWhere(known.options, (rule) => rule.allowsHeldAnswer) &&
        (known.state === "open" || known.state === "held")))
  ) {
    const closures =
      allowScheduled && known.state === "scheduled"
        ? await readVersionClosures(known)
        : undefined;
    return {
      ...agentQuestionCheckOf(
        known,
        readAccessStatuses(),
        undefined,
        [],
        closures
      ),
      confirm: [],
      lifeLinks: [],
      matter: null,
    };
  }
  return await readOpenRequestForOwner(ref);
};

/** The stored result of a repeat, or undefined: the same answer again to an answered request (under any key: nothing written, nothing sent; another answer is refused as before), a repeat of a scheduling tap (never for `sendAtOnce`), or a tap a `not sent:` outcome voided. */
function repeatOf(
  known: SubmittedRequestForOwner | undefined,
  ref: string,
  a: PhoneAnswer,
  answerKey?: string,
  fromScheduled?: "fire" | "send_at_once"
) {
  if (fromScheduled === "fire") {
    return undefined;
  }
  if (
    known?.state === "scheduled" &&
    known.schedule !== undefined &&
    a.sendAtOnce !== true &&
    known.schedule.option === a.options[0] &&
    a.options.length === 1 &&
    (a.note ?? "") === "" &&
    (answerKey === undefined || known.schedule.answerKey === answerKey)
  ) {
    return ownerRequestResult(ref, known.schedule.answerKey);
  }
  const baseAnswer = { ...a, sendAtOnce: undefined };
  if (known?.answer && saidOf(known.answer) === saidOf(baseAnswer)) {
    return ownerRequestResult(ref, known.answer.answerKey);
  }
  return answerKey &&
    known?.voided?.some((v) => v.answer.answerKey === answerKey)
    ? ownerRequestResult(ref, answerKey)
    : undefined;
}

async function resolveMoveClosure(
  open: RequestForOwner,
  option: string | undefined
) {
  const isDropped = open.group === "your move" && option === "drop";
  const isEndingDone = open.group === "ending" && option === "outdated";
  const shouldClose =
    (open.group === "your move" && (option === "done" || isDropped)) ||
    isEndingDone;
  if (!shouldClose) {
    return {
      closeWhole: true,
      closing: [] as MatterStepNow[],
      isDropped,
      isEndingDone,
      matterId: undefined as string | undefined,
      problem: undefined as string | undefined,
    };
  }
  const resolved = await moveClosingOf(open, option);
  return { ...resolved, isDropped, isEndingDone };
}

function buildMoveEndHandlers(
  open: RequestForOwner,
  move: Awaited<ReturnType<typeof resolveMoveClosure>>,
  wordsReadAt: string,
  report: ToolCall["report"]
) {
  const endEnding =
    move.isEndingDone && move.closing.length > 0
      ? async () => {
          const targetId = move.matterId ?? open.matter?.id ?? open.ref;
          const ended = await endByHisWord(
            move.closing,
            `"Yes, done" on "${open.title}" (${open.ref})`,
            (closed, of, key) =>
              report({
                at: at(),
                done: closed,
                key,
                of,
                step: closedStepOf(false),
              }),
            false,
            targetId,
            true
          );
          if (ended.length === 0) {
            throw notDone(`no open ending question ${open.ref}.`);
          }
          return ended;
        }
      : undefined;
  const endYourMove = () => {
    // As a request's end: a step neither open nor ended is refused, never "recorded" with nothing closed.
    if (move.problem) {
      throw new Error(move.problem);
    }
    return endByHisWord(
      move.closing,
      `"${move.isDropped ? "Drop" : "Mark step done"}" on "${open.title}" (${open.ref})`,
      (closed, of, key) =>
        report({
          at: at(),
          done: closed,
          key,
          of,
          step: closedStepOf(move.isDropped),
        }),
      move.isDropped,
      open.matter?.id,
      move.closeWhole,
      {
        context: open.context,
        ref: open.ref,
        said: open.said,
        title: open.title,
        wordsReadAt,
      }
    );
  };
  return { endEnding, endYourMove };
}

function buildLifeAnswerResult(
  ref: string,
  check: RequestForOwner,
  asRead: OwnerAnswer,
  done: unknown[],
  item: { voices: readonly { jobId: string }[] } | undefined,
  recordedAs: string | undefined,
  start: Awaited<ReturnType<typeof changeRegisteredAgent>> | null
) {
  const computerHandoff = computerHandoffOfLines(done);
  return {
    asker: { name: LIFE_ASKER, told: "recorded" },
    changed: {
      ...changedOf(check, asRead, done),
      ...(recordedAs ? { recordedAs } : {}),
      ...(item
        ? {
            conversations: new Set(item.voices.map((v) => v.jobId)).size,
            voices: item.voices.length,
          }
        : {}),
    },
    ...(computerHandoff === undefined ? {} : { computerHandoff }),
    done,
    doneSeen: doneSeenOfLines(done),
    kind: check.group,
    ref,
    send: null,
    start,
  };
}

function createAnswerStepReporter(
  ref: string,
  known: SubmittedRequestForOwner | undefined,
  answerId: symbol,
  report: ToolCall["report"]
) {
  return (step: ProgressStep, detail?: Record<string, unknown>) => {
    if (
      (step === STEP.handed || step === STEP.confirmed) &&
      known?.draft &&
      detail
    ) {
      noteCardPartSent(ref, known.draft, eventIdsOf(detail), answerId);
    }
    report({ at: at(), step, ...detail });
  };
}

async function settlePluginApprovalSafe(
  ref: string,
  options: readonly string[],
  via: Extract<Answered["via"], "ask" | "connector" | "standing">,
  isOwnerApp: boolean
) {
  if (via !== "connector" || !isOwnerApp) {
    return;
  }
  try {
    await settlePluginApproval(ref, options);
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "plugins.settle-approval" });
  }
}

async function settlePluginActionSafe(
  ref: string,
  options: readonly string[],
  via: Extract<Answered["via"], "ask" | "connector" | "standing">,
  isOwnerApp: boolean
) {
  if (via !== "connector" || !isOwnerApp) {
    return;
  }
  try {
    await settlePluginAction(ref, options);
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "plugins.settle-action" });
  }
}

async function settlePendingDeletionSafe(
  ref: string,
  options: readonly string[],
  via: Extract<Answered["via"], "ask" | "connector" | "standing">,
  isOwnerApp: boolean
) {
  if (via !== "connector" || !isOwnerApp) {
    return;
  }
  try {
    await settlePendingDeletion(ref, options);
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "deletion.settle-pending" });
  }
}

/** Where his paired phone sent its answer from; none for any other client, whatever it says. */
const sentFromOf = (
  call: AnswerCall,
  via: Answered["via"]
): SentFrom | undefined => {
  if (via !== "connector" || call.isHisPhone !== true) {
    return undefined;
  }
  return call.isFromChat === true ? "chat" : "phone";
};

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
  const known = questionOf(ref);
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
  const wordsReadAt = at();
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
    isOwnerVerified:
      via === "connector" && isOwnersApp(call) && a.ownerVerified === true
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
      at: at(),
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
      answerKey ||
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
  entry.result.then(forget, forget);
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
  if (!cardVersion) {
    throw cardMoved(STALE_WORDS);
  }
  const known = questionOf(ref);
  const closures =
    known === undefined ? undefined : await readVersionClosures(known);
  return await askRevision(ref, words, undefined, {
    closures,
    named: cardVersion,
  });
};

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
    const known = questionOf(ref);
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

/** What his edit says, and the card's version it named: two edits from different reads never share a result. */
const editSaidOf = (
  edit: { bubbles: readonly BubbleEdit[] },
  cardVersion: string | undefined
) => JSON.stringify(["edit", edit, cardVersion ?? null]);
