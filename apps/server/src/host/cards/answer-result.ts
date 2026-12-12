import { clock, MIN } from "../../core/clock";
import { LIFE_ASKER, OWNER_ASKER } from "../../core/life-names";
import { cardMoved } from "../../core/refused";
import {
  assignmentOf,
  assignmentOfDecision,
  eventHeard,
  readDesk,
} from "../../desk-reads/desk-read";
import { decisionAnswerEventIdOf } from "../../events/events";
import { readAccessStatuses } from "../../memory/asks/access";
import type { StoredDraft } from "../../memory/asks/draft";
import { shownRecipientOf } from "../../memory/asks/draft";
import {
  agentQuestionCheckOf,
  agentQuestionVersionOf,
} from "../../memory/decisions/agent-question-card";
import type {
  AgentQuestion,
  SendFailed,
} from "../../memory/decisions/agent-question-lines";
import {
  doneSeenShownOf,
  eventIdsOf,
  isOwnerComposedMessage,
  sentIdsOf,
  shownOutcomeOf,
} from "../../memory/decisions/agent-question-lines";
import {
  actDueOf,
  actOf,
  actOutcomeOf,
  LOOK_LIMIT_MS,
  readAll,
} from "../../memory/decisions/agent-question-state";
import { agentQuestionsNow } from "../../memory/decisions/agent-questions";
import type { EndByHisWord } from "../../memory/decisions/answer-agent-question";
import type {
  OwnerAnswer,
  StartAgent,
} from "../../memory/decisions/answer-decision";
import {
  answerRequestForOwner,
  LATER,
} from "../../memory/decisions/answer-decision";
import { STALE_WORDS } from "../../memory/decisions/card-version";
import {
  ADD_LIMIT_MS,
  RUN_LIMIT_MS,
} from "../../memory/decisions/decision-add";
import { notSentOf } from "../../memory/decisions/decision-after-answer";
import { closingStepsForVersion } from "../../memory/decisions/decision-context";
import {
  sendLimitMs,
  sendStepsOf,
} from "../../memory/decisions/draft-send-parts";
import type { BubbleEdit } from "../../memory/decisions/hand-edit";
import { editDraftByHand } from "../../memory/decisions/hand-edit";
import type { RequestForOwner } from "../../memory/decisions/life-decisions";
import type { MatterStepNow } from "../../memory/matters/matter-steps";
import {
  isAwaitingHisWord,
  matterOfSteps,
  openStepsOf,
} from "../../memory/matters/matter-steps";
import { readMatterBookAndRecords } from "../../memory/matters/matters";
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
import { freshenChannel } from "../messaging/chat-sync";
import { changeSetting } from "../settings/settings-gate";
import { checkMessagesAutomation } from "../setup/mac-access";
import { runApifyByHisWord } from "./decision-apify-run";
import { addEventByHisWord } from "./decision-event-calendar";
import { lookForDone } from "./done-seen";
import { readOpenRequestForOwner } from "./inbox";

/** An answer's call: `isHisPhone`, his phone's own app, alone runs what only his tap may (the Messages check). */
type AnswerCall = ToolCall & Pick<Caller, "isHisPhone">;

// His answer to a check, with proof (`answer_decision`): what was written, what changed, what a send did, whether the
// asker was told. Nothing is stored here: each fact is read again from the store that owns it (the decisions' lines,
// the desk's event rows), so this only composes them. It returns once the answer line, and its act's outcome if any
// (a send's, or an end's: an `ends` option picked alone closes its step or matter by his word, `endByHisWord`), is stored: nothing waits for the asker or the inbox (the app reads its inbox again after every answer). Steps go out
// as they pass (`report`, `mcp-tool.ts`) after the plan: the steps to come and the most seconds they may take.

const POLL_MS = 500;

const at = () => clock().toISOString();

/** Whether the desk has the answer of decision `d` queued for its registered agent (one read, no wait), else why not. */
function askerOf(d: AgentQuestion) {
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
  const read = readDesk(
    (db) => {
      const s = assignmentOf(db, assignmentOfDecision(db, d) ?? "");
      const heard = eventHeard(db, s?.id ?? "", decisionAnswerEventIdOf(d));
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
      why: read.state === "off" ? "the desk is off" : read.why,
    };
  }
  return {
    agent: read.value.holder,
    at: at(),
    name: d.asker,
    told: read.value.told,
    ...(read.value.told === "not_yet"
      ? { why: "the desk has not queued it yet" }
      : {}),
  };
}

/** The tap `key` made (the newest without a key): its answer, the outcome of its send or look, or the one that voided it. */
function tapOf(d: AgentQuestion, key?: string) {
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
async function sendResultOf(d: AgentQuestion, tap: ReturnType<typeof tapOf>) {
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

/** `cardVersion` of an open `AgentQuestion` (reads matters only when an option has `ends: "matter"`). */
async function readSubmittedRequestVersion(d: Omit<AgentQuestion, "state">) {
  let closingSteps: string[] | undefined;
  if (d.options.some((o) => o.ends === "matter")) {
    const { book, ownerSteps } = await readMatterBookAndRecords(
      await readPeople(),
      dayNow()
    );
    closingSteps = closingStepsForVersion(
      {
        group: "agent question",
        matter: d.matter,
        options: d.options,
        subject: d.subject,
      },
      book,
      ownerSteps
    );
  }
  return agentQuestionVersionOf(d, closingSteps);
}

/** One decision card by `ref` from the live list (including typed cards). */
const questionOf = (ref: string) =>
  agentQuestionsNow(clock(), { includeOwnerComposedMessages: true }).find(
    (x) => x.id === ref
  );

/** A draft's send as the app shows it: sent, may have gone, or pending while it runs. */
function draftSentOf(draft: StoredDraft, line?: AgentQuestion["send"]) {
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

/** The answer's proof for a decision, composed from what is stored. */
async function decisionResult(ref: string, key?: string) {
  let d = questionOf(ref) as AgentQuestion;
  // A repeat arrives while the first call's send still runs or waits its turn in its chat (a dropped stream): wait for
  // its outcome, never send. The read times it (`withOutcomeOf`: from its `send-started`, or the sends ahead of it).
  while (actDueOf(d) === "send" && !actOutcomeOf(d, "send")) {
    // biome-ignore lint/performance/noAwaitInLoops: polling the decisions' lines
    await Bun.sleep(POLL_MS);
    d = questionOf(ref) as AgentQuestion;
  }
  const tap = tapOf(d, key);
  // An end belongs to the answer that stands: one a `not sent:` outcome voided ended nothing.
  const ended = tap.answer === d.answer ? d.end : undefined;
  const added = tap.answer === d.answer ? d.added : undefined;
  const ran = tap.answer === d.answer ? d.ran : undefined;
  return {
    asker: askerOf(d),
    changed: {
      added: shownOutcomeOf(added, "eventId"),
      decision: ref,
      ended: shownOutcomeOf(ended, null),
      options: tap.answer?.options ?? [],
      ran: shownOutcomeOf(ran, "runId"),
      state: d.state,
    },
    done: [
      tap.answer,
      tap.notSent,
      tap.send,
      tap.doneSeen,
      ended,
      added,
      ran,
    ].filter(Boolean),
    doneSeen: doneSeenShownOf(tap.doneSeen, d.needs),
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

/** What each kind of check changed, from the check and his answer. */
function changedOf(c: RequestForOwner, a: OwnerAnswer, done: unknown[]) {
  if (a.options[0] === LATER || a.options[0] === "not-now") {
    return {
      answer: LATER,
      until: (done[0] as { until?: string } | undefined)?.until,
    };
  }
  if (c.group === "ending") {
    return {
      ending: a.options[0] === "outdated" ? "done" : "reopened",
      matter: c.matter,
      step: c.ref,
    };
  }
  if (c.group === "new matter") {
    return {
      answer: a.options[0],
      matter: c.matter,
    };
  }
  if (c.group === "your move") {
    return { answer: a.options[0], matter: c.matter, step: c.subject };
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

/** A non-decision answer's result by check and answer, kept in memory a while: a repeat after a dropped connection gets it, not "no open check". */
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

/** The steps an answer will report, in order: a decision's (and its send's, or its end's ticks), a new matter's Start (the desk's start stages), else Life's guesses' (a your move's ticks, or removals on Drop: `isDropped`). */
function planOf(
  known: AgentQuestion | undefined,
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
        ? [closedStepOf(false)]
        : []),
      ...(act === "end" ? (["ended"] as const) : []),
      ...(act === "look" ? (["looking", "done_seen"] as const) : []),
      ...(act === "add" ? (["added"] as const) : []),
      ...(act === "run" ? (["ran"] as const) : []),
    ];
  }
  if (starts) {
    return [...START_STAGES, "recorded"];
  }
  // A your move's Mark as done or Drop: its ticks or removals, then the answer recorded.
  return [
    ...(closing.some((s) => s.kind === "todo_item")
      ? [closedStepOf(isDropped)]
      : []),
    "recorded",
  ];
}

/**
 * What his pick of card `d`'s `ends` option `option` closes (`openStepsOf`): the open steps of the matter it was asked on
 * (`matter`; none once that matter ended), else of the open matter its subject rides on (`matterOfSteps`); only the
 * subject when the option ends a `step`. An agent's decision and a your move card alike (his Mark as done or Drop
 * ends the step its title names). Read before the plan, so its limit counts the ticks.
 * `problem`: a step's card whose step is neither open nor ended (no open matter holds it), so closing would close
 * nothing; a step already ended by another route is no problem.
 */
async function closingOf(
  d: {
    matter?: string;
    options: readonly { ends?: "matter" | "step"; id: string }[];
    subject?: string;
  },
  option: string
) {
  const { book, ownerSteps } = await readMatterBookAndRecords(
    await readPeople(),
    dayNow()
  );
  const step = d.options.find((o) => o.id === option)?.ends === "step";
  // The matter it was asked on, found in the whole book first: one with no step left for his word closes nothing, never
  // another sharing its step; a card from before it was kept, or a matter re-grouped away, by its subject among the matters
  // with such steps (a matter Life reads over, or a link ended, still waits on his word).
  const asked = book.find((m) => m.id === d.matter);
  const v =
    asked && !isAwaitingHisWord(asked)
      ? undefined
      : (asked ??
        (d.subject &&
          matterOfSteps(
            book.filter(isAwaitingHisWord),
            [d.subject],
            d.matter
          )));
  // An owner step's card is on no matter: his word ends the step alone.
  const own =
    v || !d.subject
      ? undefined
      : ownerSteps.find((o) => o.steps.some((s) => s.ref === d.subject));
  const of = v ?? own;
  const allOpen = of ? openStepsOf(of) : [];
  const closing = of ? openStepsOf(of, step ? d.subject : undefined) : [];
  const closeWhole =
    !step || (closing.length > 0 && closing.length === allOpen.length);
  const isEnded = book.some((m) =>
    m.steps.some((s) => s.ref === d.subject && s.ending)
  );
  return {
    closeWhole,
    closing,
    matterId: v ? v.id : undefined,
    problem:
      step && closing.length === 0 && !isEnded
        ? `Not done: no open matter holds ${d.subject} open; nothing was closed.`
        : undefined,
  };
}

/** What a your move card's Mark as done or Drop closes: its step, and the matter with it when it was the last open one (`closingOf`). Its own function keeps `answer` under fallow's complexity limit. */
const moveClosingOf = (c: RequestForOwner, option: string | undefined) =>
  closingOf(
    {
      matter: c.matter?.id,
      options: c.options,
      subject: c.subject ?? undefined,
    },
    option ?? ""
  );

/**
 * What his answer to the decision `known` does besides being recorded (`actOf`), and the most it may take: a send's
 * path's limit, or an end's ticks; with the steps an `ends` option closes (read now, so the limit counts their ticks)
 * and the `end` that closes them by his word, with Life's words naming the card.
 */
async function decisionActOf(
  known: AgentQuestion | undefined,
  a: OwnerAnswer,
  report: ToolCall["report"]
) {
  const act =
    known?.state === "open" ? actOf(known, a.options, a.note) : undefined;
  const { closeWhole, closing, matterId, problem } =
    known && act === "end"
      ? await closingOf(known, a.options[0] ?? "")
      : {
          closeWhole: true,
          closing: [],
          matterId: undefined,
          problem: undefined,
        };
  const end: EndByHisWord = async (d) => {
    if (problem) {
      throw new Error(problem);
    }
    return await endByHisWord(
      closing,
      `"${d.options.find((o) => o.id === a.options[0])?.label}" on "${d.title}" (${d.id})`,
      (ticked, of, key) =>
        report({ at: at(), done: ticked, key, of, step: closedStepOf(false) }),
      false,
      matterId,
      closeWhole
    );
  };
  const sendMs = act === "send" && known ? sendLimitMs(known.draft) : 0;
  const lookMs = act === "look" ? LOOK_LIMIT_MS : 0;
  const addMs = act === "add" ? ADD_LIMIT_MS : 0;
  const runMs = act === "run" ? RUN_LIMIT_MS : 0;
  return {
    act,
    closing,
    end,
    limitMs: sendMs + lookMs + addMs + runMs + ticksLimitMsOf(closing),
  };
}

/** Whether an answer to `c` is the decision's own (its proof is the decision's), not his Later on it. */
const isNonDeferredAnswer = (c: RequestForOwner, a: OwnerAnswer) =>
  c.group === "agent question" && a.options[0] !== LATER;

/** What an answer says, to tell a repeat of it from another answer. */
const saidOf = (a: OwnerAnswer) =>
  JSON.stringify([
    a.options,
    a.note || null,
    a.person ?? null,
    a.name ?? null,
    a.until ?? null,
  ]);

/** The open decision `ref` his answer goes to: his open typed card from the card itself (it is in no inbox, `agentQuestionsNow`'s default), any other from his inbox. */
const readRequestForAnswer = (ref: string, known?: AgentQuestion) =>
  known && isOwnerComposedMessage(known) && known.state === "open"
    ? {
        ...agentQuestionCheckOf(known, readAccessStatuses()),
        confirm: [],
        lifeLinks: [],
        matter: null,
      }
    : readOpenRequestForOwner(ref);

/** The stored result of a repeat, or undefined: the same answer again to an answered decision (under any key: nothing written, nothing sent; another answer is refused as before), or a tap a `not sent:` outcome voided. */
function repeatOf(
  known: AgentQuestion | undefined,
  ref: string,
  a: OwnerAnswer,
  answerKey?: string
) {
  if (known?.answer && saidOf(known.answer) === saidOf(a)) {
    return decisionResult(ref, known.answer.answerKey);
  }
  return answerKey &&
    known?.voided?.some((v) => v.answer.answerKey === answerKey)
    ? decisionResult(ref, answerKey)
    : undefined;
}

async function answer(ref: string, a: OwnerAnswer, call: AnswerCall) {
  const { answerKey, report } = call;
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
  const { act, closing, end, limitMs } = await decisionActOf(known, a, report);
  const starts =
    (open.group === "new matter" || open.group === "your move") &&
    a.options[0] === "start";
  // A your move's Mark as done or Drop ends its step, read before the plan so its limit counts the ticks.
  const isDropped = open.group === "your move" && a.options[0] === "drop";
  const {
    closeWhole: moveClosesWhole,
    closing: moveClosing,
    problem: moveProblem,
  } = open.group === "your move" && (a.options[0] === "done" || isDropped)
    ? await moveClosingOf(open, a.options[0])
    : { closeWhole: true, closing: [], problem: undefined };
  report({
    limitSeconds: Math.ceil(
      (limitMs +
        ticksLimitMsOf(moveClosing) +
        (starts ? WAIT_MS : 0) +
        QUICK_MS) /
        1000
    ),
    plan: planOf(known, act, known ? closing : moveClosing, starts, isDropped),
  });
  // A new matter's Start: the desk's start, as `change_registered_agent` asks it; its own plan is in this one.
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
  } = await answerRequestForOwner(open, a, "connector", {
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
    // His tap alone runs the live test: never a model on his token (claude.ai, ChatGPT).
    checkMessagesAutomation: call.isHisPhone
      ? checkMessagesAutomation
      : undefined,
    end,
    endYourMove: () => {
      // As a decision's end: a step neither open nor ended is refused, never "recorded" with nothing closed.
      if (moveProblem) {
        throw new Error(moveProblem);
      }
      return endByHisWord(
        moveClosing,
        `"${isDropped ? "Drop" : "Mark as done"}" on "${open.title}" (${open.ref})`,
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
    look: lookForDone,
    onStep: (step, detail) => report({ at: at(), step, ...detail }),
    run: runApifyByHisWord,
    startAgent,
  });
  if (isNonDeferredAnswer(check, asRead)) {
    return decisionResult(ref, answerKey);
  }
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
    done,
    doneSeen: doneSeenOfLines(done),
    kind: check.group,
    ref,
    send: null,
    start,
  };
  // A, B, A are three answers. A failed Start stays open. Only a retry with the same tap key reuses the result.
  forgetTaps(ref);
  if (
    answerKey ||
    (start as { state?: string } | null)?.state !== "not_started"
  ) {
    rememberTap(tapKey, result);
  }
  return result;
}

/** A Life check's look on his Mac (the Messages fix's At my Mac, `CheckMessagesAutomation`), as an agent's card gives it: what it saw and Life's words; null when it looked for nothing. */
function doneSeenOfLines(done: unknown[]) {
  const seen = done.find(
    (l): l is { line: string; state: string } =>
      (l as { kind?: string } | null)?.kind === "done-seen"
  );
  return seen ? { line: seen.line, state: seen.state } : null;
}

/** The answers and Undos being recorded now, by check, with what each was given. */
const running = new Map<
  string,
  { result: Promise<Record<string, unknown>>; said: string }
>();

/**
 * One answer or Undo on card `ref` at a time: a second call while one runs gets that one's result when it says the same
 * (`said`); another is refused.
 */
export function oneAnswerAtATime(
  ref: string,
  said: string,
  run: () => Promise<Record<string, unknown>>
) {
  const first = running.get(ref);
  if (first) {
    if (first.said !== said) {
      return Promise.reject(
        new Error(`Not done: another answer to ${ref} is being recorded.`)
      );
    }
    return first.result;
  }
  const result = run().finally(() => running.delete(ref));
  running.set(ref, { result, said });
  return result;
}

/**
 * Records his answer to the open check `ref` (`answerRequestForOwner`) and returns the proof: `done` (the lines written),
 * `changed`, `send`, `asker`. A repeat of an answered decision's answer, under any key, returns its first result and
 * writes and sends nothing (`call.answerKey` finds the tap of a send a `not sent:` outcome voided). A second call on the
 * same check while one runs is `oneAnswerAtATime`'s, whatever its key (none, or the same tap's).
 */
export const answerWithResult = (
  ref: string,
  a: OwnerAnswer,
  call: AnswerCall
) => oneAnswerAtATime(ref, saidOf(a), () => answer(ref, a, call));

/**
 * Hand edit of card `ref`'s draft inside `oneAnswerAtATime`: verifies `cardVersion` against the re-read open card
 * before replacing it, and returns the new card's `ref` and `cardVersion`.
 */
export const editDraftWithVersion = (
  ref: string,
  edit: { bubbles: readonly BubbleEdit[] },
  cardVersion: string | undefined
) =>
  oneAnswerAtATime(ref, JSON.stringify(["edit", edit]), async () => {
    const known = questionOf(ref);
    const open = await readRequestForAnswer(ref, known);
    if (!cardVersion || cardVersion !== open.cardVersion) {
      throw cardMoved(STALE_WORDS);
    }
    const next = editDraftByHand(ref, edit);
    const created = readAll().get(next);
    return {
      cardVersion: created ? await readSubmittedRequestVersion(created) : "",
      kind: "edited",
      ref: next,
    };
  });
