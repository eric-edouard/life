import { clock, MIN } from "../../core/clock";
import { LIFE_ASKER } from "../../core/life-names";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone } from "../../core/refused";
import { readAccessStatuses } from "../../memory/asks/access";
import type { SentFrom } from "../../memory/asks/draft";
import type { MatterStepNow } from "../../memory/matters/matter-steps";
import { readMatterBookAndRecords } from "../../memory/matters/matters";
import type {
  EndByHisWord,
  OwnerAnswer,
} from "../../memory/needs-owner/answer-owner-request";
import {
  LATER,
  answerRequestForOwner,
  resolveOptionClosureOf,
} from "../../memory/needs-owner/answer-owner-request";
import {
  agentQuestionCheckOf,
  readVersionClosures,
} from "../../memory/needs-owner/owner-request-model";
import { STEP } from "../../memory/owner-requests/owner-request-delivery";
import type { HeldNow } from "../../memory/owner-requests/owner-request-delivery";
import { hasOptionMarkWhere } from "../../memory/owner-requests/request-submission";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import type {
  Answered,
  SubmittedRequestForOwner,
} from "../../memory/owner-requests/submitted-request-events";
import {
  eventIdsOf,
  isOwnerComposedMessage,
} from "../../memory/owner-requests/submitted-request-events";
import {
  ACT_RULES,
  actDueOf,
  actOf,
  actOutcomeOf,
} from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { readPeople } from "../../memory/people/read-people";
import { dayNow } from "../../memory/time/zone-store";
import { settlePluginAction } from "../../plugins/plugin-actions";
import { settlePluginApproval } from "../../plugins/plugin-state";
import { settlePendingDeletion } from "../acts/pending-deletions";
import type { changeRegisteredAgent } from "../agents/change-registered-agent";
import type { Caller, ProgressStep, ToolCall } from "../connector/tool-call";
import {
  closedStepOf,
  endByHisWord,
  ticksLimitMsOf,
} from "../matters/correct-matter";
import { noteCardPartSent } from "../messaging/card-sends-in-flight";
import { readOpenRequestForOwner } from "../open-requests/open-requests";
import {
  changedOf,
  computerHandoffOfLines,
  doneSeenOfLines,
  readOwnerRequestResult,
} from "./answer-result-view";

/** An answer with what only his paired Life app says beside it (`answer_request_for_owner`). */
export type PhoneAnswer = OwnerAnswer & {
  /** The sent message whose edit he approved, as his phone showed it. */
  approvedEdit?: string;
  /** Owner apps only: send a scheduled draft now instead of waiting for `scheduledFor`. */
  sendAtOnce?: true;
};

export type AnswerCall = ToolCall &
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

const POLL_MS = 500;
const TAP_MEMORY_MS = 10 * MIN;
const taps = new Map<string, { at: number; result: Record<string, unknown> }>();

export const answerNowIso = () => clock().toISOString();

/** One request card by `ref` from the live list (including typed cards). */
export const liveOwnerQuestionOf = (ref: string) =>
  agentQuestionsNow(clock(), { includeOwnerComposedMessages: true }).find(
    (x) => x.id === ref
  );

/** The answer's proof for a request, composed from what is stored. */
export async function ownerRequestResult(ref: string, key?: string) {
  let d = liveOwnerQuestionOf(ref);
  if (!d) {
    throw notDone(`no request ${ref}.`);
  }
  // A repeat arrives while the first call's send still runs or waits its turn in its chat (a dropped stream): wait for
  // its outcome, never send. The read times it (`withOutcomeOf`: from its `send-started`, or the sends ahead of it).
  while (actDueOf(d) === "send" && !actOutcomeOf(d, "send")) {
    await Bun.sleep(POLL_MS);
    const next = liveOwnerQuestionOf(ref);
    if (!next) {
      throw notDone(`no request ${ref}.`);
    }
    d = next;
  }
  return await readOwnerRequestResult(d, ref, key);
}

export function rememberedTap(key: string) {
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

export function rememberTap(key: string, result: Record<string, unknown>) {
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

/** What a your move card's Mark step done or Drop, or an ending card's Yes done, closes (`readClosingSummary`). */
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
export async function resolveOwnerRequestAct(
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
    if (problem !== undefined && problem !== "") {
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
          at: answerNowIso(),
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
export const isNonDeferredSubmittedRequestAnswer = (
  c: RequestForOwner,
  a: OwnerAnswer
) => c.group === "agent question" && a.options[0] !== LATER;

/** What an answer says, and the card's version it named, to tell a repeat of it from another answer: a tap from another read of the card is another answer. */
export const saidOf = (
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
    a.note !== undefined && a.note !== "" ? a.note : null,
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
export const readRequestForAnswer = async (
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
export function repeatOf(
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
  return answerKey !== undefined &&
    answerKey !== "" &&
    known?.voided?.some((v) => v.answer.answerKey === answerKey) === true
    ? ownerRequestResult(ref, answerKey)
    : undefined;
}

export async function resolveMoveClosure(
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

export function buildMoveEndHandlers(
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
                at: answerNowIso(),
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
    if (move.problem !== undefined && move.problem !== "") {
      throw new Error(move.problem);
    }
    return endByHisWord(
      move.closing,
      `"${move.isDropped ? "Drop" : "Mark step done"}" on "${open.title}" (${open.ref})`,
      (closed, of, key) =>
        report({
          at: answerNowIso(),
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

export function buildLifeAnswerResult(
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
      ...(recordedAs !== undefined && recordedAs !== "" ? { recordedAs } : {}),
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

export function createAnswerStepReporter(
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
    report({ at: answerNowIso(), step, ...detail });
  };
}

export async function settlePluginApprovalSafe(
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

export async function settlePluginActionSafe(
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

export async function settlePendingDeletionSafe(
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
export const sentFromOf = (
  call: AnswerCall,
  via: Answered["via"]
): SentFrom | undefined => {
  if (via !== "connector" || call.isHisPhone !== true) {
    return undefined;
  }
  return call.isFromChat === true ? "chat" : "phone";
};
