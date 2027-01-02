import {
  assignmentOf,
  assignmentOfOwnerRequest,
  eventHeard,
  readAgentServiceStore,
} from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import { requestAnswerEventIdOf } from "../../events/events";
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
import type { OwnerAnswer } from "../../memory/needs-owner/answer-owner-request";
import {
  atOrganizationPairOf,
  LATER,
} from "../../memory/needs-owner/answer-owner-request";
import { readSubmittedRequestVersion } from "../../memory/needs-owner/owner-request-model";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import type {
  SendFailed,
  SubmittedRequestForOwner,
} from "../../memory/owner-requests/submitted-request-events";
import {
  doneSeenByOf,
  doneSeenShownOf,
  eventIdsOf,
  sentIdsOf,
  shownOutcomeOf,
} from "../../memory/owner-requests/submitted-request-events";
import type { actOf } from "../../memory/owner-requests/submitted-request-state";
import {
  ACT_RULES,
  actDueOf,
  actOutcomeOf,
  draftReplyOutcomeOf,
  notSentOf,
  readAll,
} from "../../memory/owner-requests/submitted-request-state";
import { samePersonPairOf } from "../../memory/people/read-people";
import { START_STAGES } from "../agents/change-registered-agent";
import type { ProgressStep } from "../connector/tool-call";
import { closedStepOf } from "../matters/correct-matter";

const at = () => clock().toISOString();

/** Whether the agent service has the answer of request `d` queued for its registered agent (one read, no wait), else why not. */
function askerOf(d: SubmittedRequestForOwner) {
  // Not answered: a `not sent:` outcome reopened the card, and the asker hears only once it really settles.
  if (d.answer === undefined) {
    return { name: d.asker, told: "not_told" };
  }
  const act = actDueOf(d);
  if (act !== undefined && actOutcomeOf(d, act) === undefined) {
    return { name: d.asker, told: "not_yet", why: `the ${act} has not ended` };
  }
  // He asked it himself: his answer is all there is to tell.
  if (d.asker === OWNER_ASKER) {
    return { name: d.asker, told: "recorded" };
  }
  const { agent } = d;
  if (agent === undefined || agent.length === 0) {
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
  if (
    d.answer !== undefined &&
    (key === undefined || key.length === 0 || d.answer.answerKey === key)
  ) {
    return {
      answer: d.answer,
      doneSeen: d.doneSeen,
      notSent: undefined,
      send: d.send,
    };
  }
  const v =
    key !== undefined && key.length > 0
      ? d.voided?.find((x) => x.answer.answerKey === key)
      : d.voided?.at(-1);
  return {
    answer: v?.answer,
    doneSeen: v?.doneSeen,
    notSent: v?.notSent,
    send: undefined,
  };
}

/**
 * A bubble run's stop as his phone reads it: `sent` of `of` bubbles went, `why` the rest stopped, and `remainder`, the
 * card holding the unsent ones (`remainderOf`), null when the next may have gone (no retry: he reads the chat first).
 */
async function readStopped(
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
      state: "sent" as const,
      to: shownRecipientOf(draft),
    };
  }
  if (line === undefined) {
    return { state: "pending" as const };
  }
  // A `not sent:` voids the answer (`tap.notSent`).
  return {
    at: line.at,
    canRetry: false,
    reason: line.error,
    state: "may_have_gone" as const,
  };
}

/** What a tap's send did, as the app shows it: none when it sends nothing. */
async function readSendResult(
  d: SubmittedRequestForOwner,
  tap: ReturnType<typeof tapOf>
) {
  if (tap.notSent !== undefined) {
    return {
      send: { ...notSentOf(d, tap.notSent), state: "not_sent" as const },
    };
  }
  if (
    tap.answer === undefined ||
    d.draft === undefined ||
    actDueOf(d) !== "send"
  ) {
    return { send: null };
  }
  return {
    send: draftSentOf(d.draft, tap.send),
    ...(tap.send?.kind === "send-failed" && tap.send.stopped !== undefined
      ? { stopped: await readStopped(d.id, tap.send.stopped) }
      : {}),
  };
}

/** The answer's proof for a settled request, composed from what is stored. */
export async function readOwnerRequestResult(
  d: SubmittedRequestForOwner,
  ref: string,
  key?: string
) {
  if (d.state === "scheduled" && d.schedule !== undefined) {
    return {
      asker: askerOf(d),
      changed: {
        added: undefined,
        ended: undefined,
        options: [d.schedule.option],
        requestForOwner: ref,
        state: d.state,
      },
      done: [d.schedule],
      doneSeen: null,
      kind: "agent question",
      ref,
      scheduledFor: d.schedule.sendAt,
      send: null,
      start: null,
    };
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
    ...(await readSendResult(d, tap)),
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

const personIdOfDone = (entry: unknown): string | null =>
  typeof entry === "object" &&
  entry !== null &&
  "personId" in entry &&
  typeof entry.personId === "string"
    ? entry.personId
    : null;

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
export function changedOf(c: RequestForOwner, a: OwnerAnswer, done: unknown[]) {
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
  if (c.group === "your move") {
    const until = a.options[0] === "not-yet" ? untilOfDone(done[0]) : undefined;
    return {
      answer: a.options[0],
      matter: c.matter,
      ...(c.subject === null ? {} : { step: c.subject }),
      ...(until === undefined ? {} : { until }),
    };
  }
  if (c.group === "fix") {
    return { answer: a.options[0] };
  }
  if (c.group === "at organization") {
    return { answer: a.options[0], ...atOrganizationPairOf(c.ref) };
  }
  if (
    c.group === "voice" ||
    (c.group === "same person" && c.kind === "voice")
  ) {
    return {
      answer:
        c.group === "voice"
          ? VOICE_ANSWER[a.options[0] ?? ""]
          : a.options[0] === "same-person"
            ? "same_person"
            : "different_people",
      person: personIdOfDone(done[0]),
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

/** The steps an answer will report, in order: a request's (and its send's, or its end's ticks), a your move's Start (the agent service's start stages), else Life's guesses' (a your move's ticks, or removals on Drop: `isDropped`). */
export function planOf(
  known: SubmittedRequestForOwner | undefined,
  act: ReturnType<typeof actOf>,
  closing: readonly MatterStepNow[],
  starts: boolean,
  isDropped: boolean
): ProgressStep[] {
  if (known !== undefined) {
    return [
      "recorded",
      ...(act === "end" && closing.some((s) => s.kind === "todo_item")
        ? [closedStepOf(isDropped)]
        : []),
      ...(act === undefined ? [] : ACT_RULES[act].steps(known)),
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

const isDoneSeenLine = (
  l: unknown
): l is { kind: "done-seen"; line: string; state: string } =>
  typeof l === "object" &&
  l !== null &&
  "kind" in l &&
  l.kind === "done-seen" &&
  "line" in l &&
  typeof l.line === "string" &&
  "state" in l &&
  typeof l.state === "string";

/** A Life check's look on his computer (`CheckMessagesAutomation`, `showMessagesAutomationOnComputer`), as an agent's card gives it: what it saw and Life's words; null when it looked for nothing. */
export function doneSeenOfLines(done: unknown[]) {
  const seen = done.find(isDoneSeenLine);
  return seen === undefined ? null : { line: seen.line, state: seen.state };
}

/** Extracts the computer handoff acknowledgement from a fix answer's `done` lines, when present. */
export function computerHandoffOfLines(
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
