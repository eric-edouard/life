import { isDeepStrictEqual } from "node:util";

import {
  assignmentOf,
  assignmentOfOwnerRequest,
  eventHeard,
  readAgentServiceStore,
} from "../../agent-service-reads/agent-service-read";
import { clock, MIN } from "../../core/clock";
import { LIFE_ASKER, OWNER_ASKER } from "../../core/life-names";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { cardMoved, notDone } from "../../core/refused";
import { requestAnswerEventIdOf } from "../../events/events";
import { readAccessStatuses } from "../../memory/asks/access";
import type { ComputerHandoffSummary } from "../../memory/asks/computer-handoff";
import {
  ComputerHandoffSummarySchema,
  computerHandoffShownLine,
  handoffSummaryOf,
  readComputerHandoff,
} from "../../memory/asks/computer-handoff";
import type { StoredDraft } from "../../memory/asks/draft";
import { shownRecipientOf } from "../../memory/asks/draft";
import type { MatterStepNow } from "../../memory/matters/matter-steps";
import { readMatterBookAndRecords } from "../../memory/matters/matters";
import type {
  OwnerAnswer,
  StartAgent,
} from "../../memory/owner-requests/answer-owner-request";
import {
  answerRequestForOwner,
  LATER,
  liftLaterOf,
} from "../../memory/owner-requests/answer-owner-request";
import type { EndByHisWord } from "../../memory/owner-requests/answer-submitted-request";
import {
  STEP,
  sendLimitMs,
  sendStepsOf,
} from "../../memory/owner-requests/draft-send-parts";
import type { BubbleEdit } from "../../memory/owner-requests/hand-edit";
import { editDraftByHand } from "../../memory/owner-requests/hand-edit";
import { ADD_LIMIT_MS } from "../../memory/owner-requests/owner-request-add";
import { notSentOf } from "../../memory/owner-requests/owner-request-after-answer";
import { resolveOptionClosureOf } from "../../memory/owner-requests/owner-request-context";
import { askRevision } from "../../memory/owner-requests/owner-request-revision";
import { STALE_WORDS } from "../../memory/owner-requests/owner-request-version";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import type {
  Answered,
  SendFailed,
  SubmittedRequestForOwner,
} from "../../memory/owner-requests/submitted-request-events";
import {
  doneSeenByOf,
  doneSeenShownOf,
  eventIdsOf,
  isOwnerComposedMessage,
  sentIdsOf,
  shownOutcomeOf,
} from "../../memory/owner-requests/submitted-request-events";
import {
  actDueOf,
  actOf,
  actOutcomeOf,
  draftReplyOutcomeOf,
  LOOK_LIMIT_MS,
  readAll,
} from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionCheckOf } from "../../memory/owner-requests/submitted-request-summary";
import {
  readSubmittedRequestVersion,
  readVersionClosures,
} from "../../memory/owner-requests/submitted-request-version-reads";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { atOrganizationPairOf } from "../../memory/people/at-organization";
import { readPeople } from "../../memory/people/read-people";
import { samePersonPairOf } from "../../memory/people/same-person";
import { dayNow } from "../../memory/time/zone-store";
import {
  addDirectoryEntryByHisWord,
  addOrganizationPersonByHisWord,
} from "../acts/change-directory-entry";
import {
  changeRegisteredAgent,
  START_STAGES,
  WAIT_MS,
} from "../agents/change-registered-agent";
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
import { changeSetting } from "../settings/settings-gate";
import { clearComputerHandoff } from "../setup/computer-handoffs";
import {
  checkMessagesAutomation,
  showMessagesAutomationOnComputer,
} from "../setup/mac-access";
import { lookForDone } from "./done-seen";
import { readOpenRequestForOwner } from "./inbox";
import { addEventByHisWord } from "./owner-request-event-calendar";

/** An answer's call: `isHisPhone`, his phone's own app, alone runs what only his tap may (the Messages check). */
type AnswerCall = ToolCall & Pick<Caller, "isHisPhone">;

// Read proof from stored answers and events. Return after recording the outcome, without waiting
// for the requester or inbox. Report each step and its time limit before running it.

const POLL_MS = 500;

const at = () => clock().toISOString();

/** Whether the agent service has the answer of request `d` queued for its registered agent (one read, no wait), else why not. */
function askerOf(d: SubmittedRequestForOwner) {
  // Not answered: a `not sent:` outcome reopened the card, and the asker hears only once it really settles.
  if (!d.answer) {
    return { name: d.asker, told: "not_told" };
  }
  const act = actDueOf(d);
  if (act && !actOutcomeOf(d, act)) {
    return { name: d.asker, told: "not_yet", why: `the ${act} has not ended` };
  }
  // He asked it himself: his answer is all there is to tell.
  if (d.asker === OWNER_ASKER) {
    return { name: d.asker, told: "recorded" };
  }
  const { agent } = d;
  if (!agent) {
    return { name: d.asker, told: "on_its_next_poll" };
  }
  const read = readAgentServiceStore(
    (db) => {
      const s = assignmentOf(db, assignmentOfOwnerRequest(db, d) ?? "");
      const heard = eventHeard(db, s?.id ?? "", requestAnswerEventIdOf(d));
      // Told to the agent whose turn took it, else the one holding its card now (after a fold or a move), whoever asked it.
      return { holder: heard.by ?? s?.agent_id ?? agent, told: heard.told };
    },
    { holder: agent, told: "not_yet" as const }
  );
  if (read.state !== "ok") {
    return {
      agent,
      name: d.asker,
      told: "not_yet",
      why: read.state === "off" ? "Run agents is off" : read.why,
    };
  }
  return {
    agent: read.value.holder,
    at: at(),
    name: d.asker,
    told: read.value.told,
    ...(read.value.told === "not_yet"
      ? { why: "Life has not queued this answer for the agent yet" }
      : {}),
  };
}

/** The tap `key` made (the newest without a key): its answer, the outcome of its send or look, or the one that voided it. */
function tapOf(d: SubmittedRequestForOwner, key?: string) {
  if (d.answer && (!key || d.answer.answerKey === key)) {
    return {
      answer: d.answer,
      doneSeen: d.doneSeen,
      notSent: undefined,
      send: d.send,
    };
  }
  const v = key
    ? d.voided?.find((x) => x.answer.answerKey === key)
    : d.voided?.at(-1);
  return {
    answer: v?.answer,
    doneSeen: v?.doneSeen,
    notSent: v?.notSent,
    send: undefined,
  };
}

/** What a tap's send did, as the app shows it: none when it sends nothing. */
async function sendResultOf(
  d: SubmittedRequestForOwner,
  tap: ReturnType<typeof tapOf>
) {
  if (tap.notSent) {
    return { send: { ...notSentOf(d, tap.notSent), state: "not_sent" } };
  }
  if (!(tap.answer && d.draft && actDueOf(d) === "send")) {
    return { send: null };
  }
  return {
    send: draftSentOf(d.draft, tap.send),
    ...(tap.send?.kind === "send-failed" && tap.send.stopped
      ? { stopped: await stoppedOf(d.id, tap.send.stopped) }
      : {}),
  };
}

/**
 * A bubble run's stop as his phone reads it: `sent` of `of` bubbles went, `why` the rest stopped, and `remainder`, the
 * card holding the unsent ones (`remainderOf`), null when the next may have gone (no retry: he reads the chat first).
 */
async function stoppedOf(
  ref: string,
  { of, sent, why }: NonNullable<SendFailed["stopped"]>
) {
  const remainder = [...readAll().values()].find((x) => x.remainderOf === ref);
  return {
    of,
    remainder: remainder?.id ?? null,
    remainderCardVersion: remainder
      ? await readSubmittedRequestVersion(remainder)
      : null,
    sent,
    why,
  };
}

/** One request card by `ref` from the live list (including typed cards). */
const questionOf = (ref: string) =>
  agentQuestionsNow(clock(), { includeOwnerComposedMessages: true }).find(
    (x) => x.id === ref
  );

/** A draft's send as the app shows it: sent, may have gone, or pending while it runs. */
function draftSentOf(
  draft: StoredDraft,
  line?: SubmittedRequestForOwner["send"]
) {
  if (line?.kind === "sent") {
    return {
      at: line.at,
      channel: draft.channel,
      ...sentIdsOf(eventIdsOf(line)),
      state: "sent",
      to: shownRecipientOf(draft),
    };
  }
  if (!line) {
    return { state: "pending" };
  }
  // Each state a literal: the phone's contract test reads them (`LifesEnumsTests.swift`). A `not sent:` voids the answer (`tap.notSent`).
  return {
    at: line.at,
    canRetry: false,
    reason: line.error,
    state: "may_have_gone",
  };
}

/** The answer's proof for a request, composed from what is stored. */
async function ownerRequestResult(ref: string, key?: string) {
  let d = questionOf(ref) as SubmittedRequestForOwner;
  // A repeat arrives while the first call's send still runs or waits its turn in its chat (a dropped stream): wait for
  // its outcome, never send. The read times it (`withOutcomeOf`: from its `send-started`, or the sends ahead of it).
  while (actDueOf(d) === "send" && !actOutcomeOf(d, "send")) {
    await Bun.sleep(POLL_MS);
    d = questionOf(ref) as SubmittedRequestForOwner;
  }
  const tap = tapOf(d, key);
  // An end belongs to the answer that stands: one a `not sent:` outcome voided ended nothing.
  const ended = tap.answer === d.answer ? d.end : undefined;
  const added = tap.answer === d.answer ? d.added : undefined;
  const outcome = tap.answer === d.answer ? draftReplyOutcomeOf(d) : undefined;
  const handoff =
    doneSeenByOf(d) === "access" ? readComputerHandoff(ref) : undefined;
  const computerHandoff =
    handoff === undefined ? undefined : handoffSummaryOf(handoff);
  const rawDoneSeen = doneSeenShownOf(tap.doneSeen, d.needs);
  const doneSeen =
    rawDoneSeen !== null &&
    computerHandoff !== undefined &&
    rawDoneSeen.state === "not_found" &&
    tap.doneSeen?.error === undefined
      ? {
          ...rawDoneSeen,
          line:
            computerHandoff.state === "shown"
              ? computerHandoffShownLine()
              : "Waiting for your computer…",
        }
      : rawDoneSeen;
  return {
    asker: askerOf(d),
    changed: {
      added: shownOutcomeOf(added, "eventId"),
      ended: shownOutcomeOf(ended, null),
      options: tap.answer?.options ?? [],
      ...(outcome === undefined ? {} : { outcome }),
      requestForOwner: ref,
      state: d.state,
    },
    ...(computerHandoff === undefined ? {} : { computerHandoff }),
    done: [
      tap.answer,
      tap.notSent,
      tap.send,
      tap.doneSeen,
      ended,
      added,
    ].filter(Boolean),
    doneSeen,
    kind: "agent question",
    ref,
    ...(await sendResultOf(d, tap)),
    start: null,
  };
}

const VOICE_ANSWER: Record<string, string> = {
  "is-them": "named",
  media: "media",
  "not-anyone-i-know": "not_anyone",
  "not-relevant": "not_relevant",
  "this-is": "named",
};

const untilOfDone = (entry: unknown): string | undefined => {
  if (typeof entry !== "object" || entry === null) {
    return undefined;
  }
  if ("until" in entry && typeof entry.until === "string") {
    return entry.until;
  }
  if ("snoozedUntil" in entry && typeof entry.snoozedUntil === "string") {
    return entry.snoozedUntil;
  }
  return undefined;
};

const isStepNotYetDone = (
  entry: unknown
): entry is { kind: "step-not-yet"; until: string } =>
  typeof entry === "object" &&
  entry !== null &&
  "kind" in entry &&
  entry.kind === "step-not-yet" &&
  "until" in entry &&
  typeof entry.until === "string";

/** What each kind of check changed, from the check and his answer. */
function changedOf(c: RequestForOwner, a: OwnerAnswer, done: unknown[]) {
  if (a.options[0] === LATER) {
    return {
      answer: LATER,
      until: untilOfDone(done[0]),
    };
  }
  if (c.group === "ending") {
    const held = done.find(isStepNotYetDone);
    return {
      ending: a.options[0] === "outdated" ? "done" : "reopened",
      matter: c.matter,
      step: c.ref,
      ...(held === undefined ? {} : { until: held.until }),
    };
  }
  if (c.group === "new matter") {
    return {
      answer: a.options[0],
      matter: c.matter,
    };
  }
  if (c.group === "your move") {
    const until = a.options[0] === "not-yet" ? untilOfDone(done[0]) : undefined;
    return {
      answer: a.options[0],
      matter: c.matter,
      step: c.subject,
      ...(until === undefined ? {} : { until }),
    };
  }
  if (c.group === "fix") {
    return { answer: a.options[0] };
  }
  if (c.group === "at organization") {
    return { answer: a.options[0], ...atOrganizationPairOf(c.ref) };
  }
  if (c.group === "voice") {
    const answered = done[0] as { personId?: string } | undefined;
    return {
      answer: VOICE_ANSWER[a.options[0] ?? ""],
      person: answered?.personId ?? null,
    };
  }
  return {
    corrections: done.length,
    names: c.about,
    // A same person card's ref is the pair: its person is the other, whom the guess joins on "Same person".
    person:
      c.group === "same person"
        ? samePersonPairOf(c.ref).other
        : (a.person ?? c.ref),
  };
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

/** The steps an answer will report, in order: a request's (and its send's, or its end's ticks), a new matter's Start (the agent service's start stages), else Life's guesses' (a your move's ticks, or removals on Drop: `isDropped`). */
function planOf(
  known: SubmittedRequestForOwner | undefined,
  act: ReturnType<typeof actOf>,
  closing: readonly MatterStepNow[],
  starts: boolean,
  isDropped: boolean
): ProgressStep[] {
  if (known) {
    return [
      "recorded",
      ...(act === "send" ? sendStepsOf(known.draft) : []),
      ...(act === "end" && closing.some((s) => s.kind === "todo_item")
        ? [closedStepOf(isDropped)]
        : []),
      ...(act === "end" ? (["ended"] as const) : []),
      ...(act === "look" ? (["looking", "done_seen"] as const) : []),
      ...(act === "add" ? (["added"] as const) : []),
    ];
  }
  if (starts) {
    return [...START_STAGES, "recorded"];
  }
  // A your move's Mark step done or Drop: its ticks or removals, then the answer recorded.
  return [
    ...(closing.some((s) => s.kind === "todo_item")
      ? [closedStepOf(isDropped)]
      : []),
    "recorded",
  ];
}

/** Resolve the steps an option closes before planning, using the same `resolveOptionClosureOf` that populates pre-tap `closes` and `cardVersion`. */
async function closingOf(
  d: {
    group?: RequestForOwner["group"];
    hasDraft?: boolean;
    matter?: string;
    options?: readonly {
      closesReply?: true;
      ends?: "matter" | "step";
      icon?: string;
      id: string;
      label?: string;
      outgoing?: true;
      takesOver?: true;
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

/** What a your move card's Mark step done or Drop, or an ending card's Yes done, closes (`closingOf`). Its own function keeps `answer` under fallow's complexity limit. */
const moveClosingOf = (c: RequestForOwner, option: string | undefined) =>
  closingOf(
    {
      group: c.group,
      matter: c.matter?.id ?? (c.group === "ending" ? c.ref : undefined),
      options: c.options,
      subject: c.subject ?? undefined,
    },
    option ?? ""
  );

/** Plan the send or closure and include the affected steps in the time limit. */
async function ownerRequestActOf(
  known: SubmittedRequestForOwner | undefined,
  a: OwnerAnswer,
  report: ToolCall["report"]
) {
  const act =
    known?.state === "open" ? actOf(known, a.options, a.note) : undefined;
  const { closeWhole, closing, closure, matterId, problem } =
    known && act === "end"
      ? await closingOf(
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
  const sendMs = act === "send" && known ? sendLimitMs(known.draft) : 0;
  const lookMs = act === "look" ? LOOK_LIMIT_MS : 0;
  const addMs = act === "add" ? ADD_LIMIT_MS : 0;
  return {
    act,
    closing,
    end,
    isDropped,
    limitMs: sendMs + lookMs + addMs + ticksLimitMsOf(closing),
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
    OwnerAnswer,
    "cardVersion" | "name" | "note" | "options" | "person" | "until"
  >
) =>
  JSON.stringify([
    a.cardVersion ?? null,
    a.options,
    a.note || null,
    a.person ?? null,
    a.name ?? null,
    a.until ?? null,
  ]);

/** The open request `ref` his answer goes to: his open typed card from the card itself (it is in no inbox, `agentQuestionsNow`'s default), any other from his inbox. */
const readRequestForAnswer = (ref: string, known?: SubmittedRequestForOwner) =>
  known && isOwnerComposedMessage(known) && known.state === "open"
    ? {
        ...agentQuestionCheckOf(known, readAccessStatuses()),
        confirm: [],
        lifeLinks: [],
        matter: null,
      }
    : readOpenRequestForOwner(ref);

/** The stored result of a repeat, or undefined: the same answer again to an answered request (under any key: nothing written, nothing sent; another answer is refused as before), or a tap a `not sent:` outcome voided. */
function repeatOf(
  known: SubmittedRequestForOwner | undefined,
  ref: string,
  a: OwnerAnswer,
  answerKey?: string
) {
  if (known?.answer && saidOf(known.answer) === saidOf(a)) {
    return ownerRequestResult(ref, known.answer.answerKey);
  }
  return answerKey &&
    known?.voided?.some((v) => v.answer.answerKey === answerKey)
    ? ownerRequestResult(ref, answerKey)
    : undefined;
}

async function answer(
  ref: string,
  a: OwnerAnswer,
  call: AnswerCall,
  via: Extract<Answered["via"], "ask" | "connector">
) {
  const { answerKey, report } = call;
  // This answer's id, minted before anything can throw: its send's parts, and their end, are this answer's alone (never
  // a newer answer's), even when it throws.
  const answerId = Symbol(ref);
  const known = questionOf(ref);
  const repeated = repeatOf(known, ref, a, answerKey);
  if (repeated) {
    return repeated;
  }
  // One press is its key when his app gives one (a fresh press on a card that came back is a new answer), else what it says.
  const tapKey = `${ref}|${answerKey ?? saidOf(a)}`;
  const remembered = rememberedTap(tapKey);
  if (remembered) {
    return remembered;
  }
  // Before its words are read: a deletion from here on hides them on his settled card.
  const wordsReadAt = at();
  const open = await readRequestForAnswer(ref, known);
  const {
    act,
    closing,
    end,
    isDropped: requestIsDropped,
    limitMs,
  } = await ownerRequestActOf(known, a, report);
  const starts =
    (open.group === "new matter" || open.group === "your move") &&
    a.options[0] === "start";
  // A your move's Mark step done or Drop, or an ending's Yes done, closes its steps/matter, read before the plan so its limit counts the ticks.
  const isDropped = open.group === "your move" && a.options[0] === "drop";
  const isEndingDone = open.group === "ending" && a.options[0] === "outdated";
  const noMoveClosing: MatterStepNow[] = [];
  const {
    closeWhole: moveClosesWhole,
    closing: moveClosing,
    matterId: moveMatterId,
    problem: moveProblem,
  } = (open.group === "your move" && (a.options[0] === "done" || isDropped)) ||
  isEndingDone
    ? await moveClosingOf(open, a.options[0])
    : {
        closeWhole: true,
        closing: noMoveClosing,
        matterId: undefined,
        problem: undefined,
      };
  report({
    limitSeconds: Math.ceil(
      (limitMs +
        ticksLimitMsOf(moveClosing) +
        (starts ? WAIT_MS : 0) +
        QUICK_MS) /
        1000
    ),
    plan: planOf(
      known,
      act,
      known ? closing : moveClosing,
      starts,
      known ? requestIsDropped : isDropped
    ),
  });
  // A new matter's Start: the agent service's start, as `change_registered_agent` asks it; its own plan is in this one.
  let start: Awaited<ReturnType<typeof changeRegisteredAgent>> | null = null;
  const startAgent: StartAgent = async (c, goal) => {
    start = await changeRegisteredAgent(
      // The matter's id: a new matter's ref, a your move card's matter.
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
  const {
    answer: asRead,
    check,
    done,
    item,
    recordedAs,
  } = await answerRequestForOwner(open, a, via, {
    // Each part handed or confirmed names its card on its chat page at once (`card-sends-in-flight.ts`), until the
    // send line does.
    onStep: (step, detail) => {
      if (
        (step === STEP.handed || step === STEP.confirmed) &&
        known?.draft &&
        detail
      ) {
        noteCardPartSent(ref, known.draft, eventIdsOf(detail), answerId);
      }
      report({ at: at(), step, ...detail });
    },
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
    checkMessagesAutomation: call.isHisPhone
      ? checkMessagesAutomation
      : undefined,
    showMessagesAutomationOnComputer: call.isHisPhone
      ? showMessagesAutomationOnComputer
      : undefined,
    end,
    endEnding:
      isEndingDone && moveClosing.length > 0
        ? async () => {
            const targetId = moveMatterId ?? open.matter?.id ?? open.ref;
            const ended = await endByHisWord(
              moveClosing,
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
        : undefined,
    endYourMove: () => {
      // As a request's end: a step neither open nor ended is refused, never "recorded" with nothing closed.
      if (moveProblem) {
        throw new Error(moveProblem);
      }
      return endByHisWord(
        moveClosing,
        `"${isDropped ? "Drop" : "Mark step done"}" on "${open.title}" (${open.ref})`,
        (closed, of, key) =>
          report({
            at: at(),
            done: closed,
            key,
            of,
            step: closedStepOf(isDropped),
          }),
        isDropped,
        open.matter?.id,
        moveClosesWhole,
        {
          context: open.context,
          ref: open.ref,
          said: open.said,
          title: open.title,
          wordsReadAt,
        }
      );
    },
    freshen: freshenChannel,
    isOwnerVerified:
      via === "connector" &&
      call.isHisPhone === true &&
      a.ownerVerified === true
        ? true
        : undefined,
    look: lookForDone,
    startAgent,
  }).finally(() => endCardSendInFlight(ref, answerId));
  if (isNonDeferredSubmittedRequestAnswer(check, asRead)) {
    if (
      known !== undefined &&
      doneSeenByOf(known) === "access" &&
      act !== "look"
    ) {
      clearComputerHandoff(ref);
    }
    return ownerRequestResult(ref, answerKey);
  }
  const computerHandoff = computerHandoffOfLines(done);
  const result = {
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

/** A Life check's look on his computer (`CheckMessagesAutomation`, `showMessagesAutomationOnComputer`), as an agent's card gives it: what it saw and Life's words; null when it looked for nothing. */
function doneSeenOfLines(done: unknown[]) {
  const seen = done.find(
    (l): l is { line: string; state: string } =>
      (l as { kind?: string } | null)?.kind === "done-seen"
  );
  return seen ? { line: seen.line, state: seen.state } : null;
}

/** Extracts the computer handoff acknowledgement from a fix answer's `done` lines, when present. */
function computerHandoffOfLines(
  done: unknown[]
): ComputerHandoffSummary | undefined {
  for (const entry of done) {
    if (
      typeof entry === "object" &&
      entry !== null &&
      "computerHandoff" in entry
    ) {
      const parsed = ComputerHandoffSummarySchema.safeParse(
        entry.computerHandoff
      );
      if (parsed.success) {
        return parsed.data;
      }
    }
  }
  return undefined;
}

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
  a: OwnerAnswer,
  call: AnswerCall,
  // `ask`: the main session's own card sent at once on his explicit ask (`sendOnHisAsk`), its one caller.
  via: Extract<Answered["via"], "ask" | "connector"> = "connector"
) => oneAnswerAtATime(ref, saidOf(a), () => answer(ref, a, call, via));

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
  return askRevision(ref, words, clock(), { closures, named: cardVersion });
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
    const open = await readRequestForAnswer(ref, known);
    if (!cardVersion || cardVersion !== open.cardVersion) {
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
      changed: { state: "open" },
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
