import {
  readAgentChoices,
  subscriptionReserveOf,
} from "../../agent-service-reads/agent-choices";
import { runSelectionOf } from "../../agent-service-reads/agent-selection-read";
import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  openAssignments,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import {
  assignmentSessionOf,
  isReadsSession,
} from "../../agent-service-reads/agent-service-turn-reads";
import {
  messageRefOfEvent,
  readAssignmentPower,
} from "../../agent-service-reads/assignment-power";
import { isOwnAssignmentOf } from "../../agent-service-reads/assignment-reads";
import { isSessionClearOfDeletions } from "../../agent-service-reads/deleted-content-sessions";
import { runtimeBlocksOf } from "../../agent-service-reads/move-read";
import {
  assignmentForTurn,
  canResumeWork,
  isStandingAskEvent,
  readStandingAskOf,
  readIsHeld,
} from "../../agent-service-reads/requested-work";
import { isIsolatedThread } from "../../agent-service-reads/t3-thread-class";
import type {
  EventRow,
  SelectedEvent,
} from "../../agent-service-reads/turn-event-reads";
import {
  lastSweptEnd,
  SPENDING_STOP,
} from "../../agent-service-reads/turn-event-reads";
import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { isOwnLife } from "../../core/platform";
import { isScopedPrePromptRefusal } from "../../core/pre-prompt-refusal";
import {
  initiativeSince,
  readPreferences,
  readSettings,
  requestedWorkSince,
  settings,
} from "../../core/settings";
import { monthBudgetOf } from "../../host/health/spending";
import { readIsDirect } from "../../memory/matters/matter-direct";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { isMatterAuthorizedForUnattendedWork } from "../../memory/matters/matter-subject";
import { readPeople } from "../../memory/people/read-people";
import {
  workerSkillLines,
  skillContextOf,
  readSkillSelections,
} from "../../memory/reads/memory-holdings";
import { isReplyMatterKeyOf } from "../../memory/replies/reply-matter";
import { isWokenOnlyByHisWords } from "../../records/registered-agent";
import {
  recordRefusedStart,
  retryHeldAgents,
  TELL_AFTER,
} from "../agent-turns/cannot-run-notices";
import { runAgentTurn } from "../agent-turns/run-agent-turn";
import { readAgentTurnContext } from "../assignments/agent-packet";
import { forwardedWordsOf } from "../assignments/forwarded-ask";
import { resumedRecordOf } from "../assignments/packet-records";
import {
  followRemindersRuntime,
  tellUnchecked,
} from "../assignments/reminder-assignment";
import { readReminderPacket } from "../assignments/reminder-packet";
import { isUnaskedReplyOf } from "../assignments/reply-assignment";
import { sessionAgentFor } from "../assignments/session-agent";
import { PrePromptCancelled, SessionLive } from "../contracts/contract";
import type { WakeCause } from "../contracts/wake-rule";
import {
  assignmentWakeOf,
  eventsDataOf,
  STARTS_PER_TICK,
} from "../contracts/wake-rule";
import { movedLinesOf } from "../moves/moved-lines";
import { spendingGateOf } from "../owner-requests/spending-stop";
import { runtimeFor, runtimeRefusalOf } from "../runtimes/runtime-for";
import { activeTurnCredentialOf } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import {
  bindResumedSession,
  upsertRuntimeBlock,
} from "../store/agent-session-writes";
import { unreadLinesOf } from "./agent-service-polls";

// The due wakes (the agent service spec, section 6): which turns the wake rule (`assignmentWakeOf`) says are due now, and what
// each one starts: a fresh session's packet, or the message that wakes a resumed one.

/** A deadline wake of an agent's own assignment: since when to sweep (`since`: when its last turn ended); none for another cause or a first turn. A matter's wake carries its record instead (`resumedRecordOf`). */
const sinceLineOf = (since?: string): string[] => {
  if (since === undefined) {
    return [];
  }
  const start = initiativeSince();
  if (start !== undefined && Date.parse(since) < Date.parse(start)) {
    return [
      `Sweep what happened on your subject since initiative began at ${start} (read_memory_changes with that since, read_matters, read_chat_history).`,
    ];
  }
  return [
    `Your last turn ended at ${since}: sweep what happened since then on your subject (\`read_memory_changes\` with \`since\`, \`read_matters\`, \`read_chat_history\`).`,
  ];
};

/** The message that wakes a session: why, what it is woken on (its matter's record, or `sinceLineOf` and handoff notes on a switched own wake), the channels it waits on that cannot be read (`unreadLinesOf`), and each queued event's facts (who, where, when, the id to read). */
const wakeMessageOf = (
  cause: WakeCause,
  events: readonly Pick<EventRow, "name" | "payload">[],
  on: string[],
  unread: string[]
) =>
  [
    `Woken by the agent service: ${cause}.`,
    ...on,
    ...unread,
    ...eventsDataOf(events),
  ].join("\n");

/**
 * When assignment `s` of agent `a` is next due (`assignmentWakeOf`), or null unless `a` is active and holds `s`, `s` is
 * open and `a` runs no agent service turn (its session takes one at a time). The tick's choice (`wakeDue`) and the turn's write
 * (`wake`) both read it.
 */
function dueOf(
  db: AgentService["db"],
  agent: string,
  assignment: string | AssignmentRow,
  isHeld = readIsHeld(),
  isDirect = readIsDirect()
) {
  const a = agentOf(db, agent);
  const s =
    typeof assignment === "string" ? assignmentOf(db, assignment) : assignment;
  if (
    !(a?.status === "active" && s?.closed_at === null && s.agent_id === a.id) ||
    isWokenOnlyByHisWords(a.role) ||
    openTurn(db, a.id)
  ) {
    return null;
  }
  const d = assignmentWakeOf(db, s, isHeld, isDirect);
  return d && { ...d, a };
}

/**
 * Whether a due wake's inferred matter refuses unattended work (read here, at dispatch):
 * - A reply matter's worker runs only on his standing ask: a wake queued before he turned Draft my replies off is not
 *   delivered (`isUnaskedReplyOf`). Asked reply matters from unknown senders are admitted here and run read-only:
 *   the turn's power is `readAssignmentPower`'s, set on its credential as it is claimed (`runAgentTurn`) and read by
 *   `dispatchWake` below.
 * - Other inferred matters still check the trust boundary (`isMatterAuthorizedForUnattendedWork`) unless opened by the
 *   owner, woken by an explicit owner ask/answer, matched by an explicitly authorized wait filter, or brought by his
 *   standing ask (`isStandingAskOf`), which `readAssignmentPower` weighs with it.
 */
async function isRefusedOnItsMatter(
  db: AgentService["db"],
  found: NonNullable<ReturnType<typeof dueOf>>
): Promise<boolean> {
  if (
    found.s.matter_id === null ||
    found.s.matter_id === "" ||
    found.s.opened_by === "owner" ||
    found.rank === 0
  ) {
    return false;
  }
  const matter = readMatterById(readMergedInto()(found.s.matter_id));
  if (!matter) {
    return false;
  }
  const isExplicitWaitMatch =
    found.cause === "event" &&
    found.selectedEvents.some(
      (e) => e.name === "message.received" || e.name === "call.ended"
    );
  let why: string | undefined;
  if (isUnaskedReplyOf(matter)) {
    why = "reply_not_asked";
  } else if (
    !(
      isReplyMatterKeyOf(matter.matterKey) ||
      isExplicitWaitMatch ||
      // His standing ask has its turn even beside a stranger's event, as does its worker's own deadline after one: the turn
      // is then read-only. A stranger's event alone gets none.
      found.selectedEvents.some((e) => isStandingAskEvent(found.s, e)) ||
      (found.selectedEvents.every((e) => messageRefOfEvent(e) === undefined) &&
        readStandingAskOf(db, found.s) === "inForce") ||
      isMatterAuthorizedForUnattendedWork(matter, await readPeople()) ||
      (await readAssignmentPower(db, found.s, found.selectedEvents)) === "full"
    )
  ) {
    why = "stranger_inferred_matter";
  }
  if (typeof why === "string" && why !== "") {
    log("agent-service.trust_boundary", {
      assignment: found.s.id,
      cause: found.cause,
      matter: matter.id,
      why,
    });
  }
  return why !== undefined;
}

/**
 * Starts a turn of `a` on its assignment `s`, or leaves a busy T3 session alone (false: the wake comes
 * after the active turn finishes). Claim, frozen event selection/revalidation, dispatch, fresh-session recording, and settlement all go
 * through `runAgentTurn`.
 */
async function wake(
  agentService: AgentService,
  a: AgentRow,
  s: AssignmentRow,
  recordBlock: (runtime: string, why: string | null) => void
) {
  const { db } = agentService;
  // Read again right before claiming: since the tick listed it, the agent may have finished, set a later wait or been
  // woken (a runtime's start can take 30 s); its session takes one turn at a time.
  const found = dueOf(db, a.id, s.id);
  if (!found || found.at > clock().getTime()) {
    return false;
  }
  if (await isRefusedOnItsMatter(db, found)) {
    return false;
  }
  // Only an automatic sweep has no explicit deadline, pending event or continuation.
  // Leave the durable wait untouched so a new event or the next poll can release it.
  if (
    found.cause === "deadline" &&
    found.rank === 2 &&
    found.s.wait_is_default === 1 &&
    found.selectedEvents.length === 0 &&
    isOwnAssignmentOf(db, found.s) &&
    subscriptionReserveOf(
      runSelectionOf(found.a),
      readAgentChoices(),
      settings().subscriptionReservePercent ?? 75,
      clock().getTime()
    )?.over === true
  ) {
    return false;
  }
  // Read here, not at the tick (a cap or month's amount changed while a runtime was asked counts); his answer landing
  // meanwhile wins the claim (`canClaim`, pinned by stop-loses-to-answer).
  const gate = await Promise.resolve(
    spendingGateOf(db, found.s, {
      cause: found.cause,
      isHisAnswer: found.rank === 0,
    })
  );
  if (s.reminder_id !== null && gate !== null && gate !== "exempt") {
    // It can ask no card: he is told once, and it waits.
    tellUnchecked(db, s, "spending");
    return false;
  }
  if (gate === "waits") {
    return false;
  }
  const stop = gate === "exempt" ? undefined : gate;
  const cause = stop ? SPENDING_STOP : found.cause;
  const due = { ...found, cause };
  const result = await runAgentTurn(agentService, {
    agent: due.a,
    assignmentId: s.id,
    cause: due.cause,
    context: {
      // His answer landing while the stop was read outranks this wake: the next tick wakes on it.
      canClaim: () => {
        const again = dueOf(db, a.id, s.id);
        return Boolean(
          again &&
          again.at <= clock().getTime() &&
          again.rank === found.rank &&
          again.cause === found.cause &&
          found.selectedEvents.every((event) =>
            again.selectedEvents.some((next) => next.rowid === event.rowid)
          ) &&
          again.s.matter_id === found.s.matter_id
        );
      },
      mode: "wake",
      selectedEvents: due.selectedEvents,
    },
    dispatch: async ({ events, signal, turn }) =>
      await dispatchWake(agentService, {
        a: due.a,
        cause: due.cause,
        events,
        move: due.move,
        s: due.s,
        said: due.cause === SPENDING_STOP ? stop?.line : undefined,
        signal,
        turn,
      }),
    move: due.move,
  });
  if (
    result.kind === "refused" &&
    result.reason === "cancelled" &&
    result.isMoot !== true &&
    result.why !== "cancelled"
  ) {
    if (
      result.refusal !== undefined &&
      !isScopedPrePromptRefusal(result.refusal.reason)
    ) {
      recordBlock(due.a.runtime, result.why);
    }
    recordRefusedStart(db, due.a, s, result);
  }
  return result.kind === "started" || result.kind === "settled";
}

const isIsolatedAccess = (): boolean =>
  readSettings().agentAccess === "isolated";

/**
 * The open session of assignment `s` that turn `turn` may resume, or null when it starts a fresh one: judged reminders
 * always start fresh (`readReminderPacket`), isolated turns and prior `life-isolated-` sessions never natively resume
 * across grants or modes, a full turn never resumes a `reads` session and a `reads` turn never resumes a full one
 * (power flips rotate to a fresh session), and a session holding words he deleted is never resumed.
 */
const resumedSessionOf = (
  db: AgentService["db"],
  {
    a,
    s,
  }: {
    a: Pick<AgentRow, "id" | "runtime">;
    s: AssignmentRow;
  },
  turn: number
): { link: string; ref: string } | null => {
  if (s.reminder_id !== null || isIsolatedAccess()) {
    return null;
  }
  const power = activeTurnCredentialOf(db, turn)?.power ?? "reads";
  const isReads = power === "reads";
  const candidate = assignmentSessionOf(
    db,
    s.agent_id,
    s.id,
    a.runtime,
    isReads
  );
  return candidate &&
    !isIsolatedThread(candidate.ref) &&
    canResumeWork(db, s, candidate.ref, turn) &&
    isReadsSession(db, s.agent_id, candidate.ref) === isReads &&
    isSessionClearOfDeletions(db, s.agent_id, candidate.ref)
    ? candidate
    : null;
};

/** Dispatches a wake turn in its runtime using the frozen, revalidated `events`. */
function optionalWorkerSkillLines(matterIdRaw: string | null): string[] {
  if (matterIdRaw === null || matterIdRaw === "") {
    return [];
  }
  try {
    const matterId = readMergedInto()(matterIdRaw);
    const selected = readSkillSelections()[matterId];
    if (selected === undefined || selected.length === 0) {
      return [];
    }
    const context = readMatterById(matterId);
    return context ? workerSkillLines([skillContextOf(context)], selected) : [];
  } catch {
    // Optional skill guidance never blocks a worker wake.
    return [];
  }
}

async function dispatchWake(
  agentService: AgentService,
  {
    a,
    cause,
    events,
    move,
    s: held,
    said,
    signal,
    turn,
  }: {
    a: AgentRow;
    cause: WakeCause;
    events: SelectedEvent[];
    move: string | null;
    s: AssignmentRow;
    /** A line the agent service says on this wake (the spending stop's). */
    said?: string;
    signal: AbortSignal;
    turn: number;
  }
) {
  if (signal.aborted) {
    throw new PrePromptCancelled("cancelled");
  }
  const { db } = agentService;
  const runtime = runtimeFor(agentService, a.runtime);
  if (!runtime) {
    throw new Error(`no runtime ${a.runtime}`);
  }
  const s = assignmentForTurn(db, held);
  const isOwn = isOwnAssignmentOf(db, s);
  const since =
    requestedWorkSince() === undefined &&
    isOwn &&
    s.reminder_id === null &&
    cause === "deadline"
      ? lastSweptEnd(db, s.id, turn)
      : undefined;
  const candidate = resumedSessionOf(db, { a, s }, turn);
  let resumed: { link: string; ref: string } | null = null;
  if (candidate !== null) {
    const candidateState = await runtime.state(candidate.ref).catch(() => null);
    if (candidateState === "running") {
      throw new SessionLive("session running");
    }
    if (candidateState !== "gone") {
      resumed = candidate;
    }
  }
  const session = resumed?.ref ?? null;
  const grant = activeTurnCredentialOf(db, turn);
  const power = grant?.power;
  const computerNow =
    a.role === null && power === "full" && grant?.isolated !== true
      ? await agentService.computerNow?.()
      : undefined;
  const moved = [
    ...optionalWorkerSkillLines(s.matter_id),
    ...(requestedWorkSince() === undefined
      ? movedLinesOf(agentService, move)
      : []),
    ...(typeof said === "string" && said !== "" ? [said] : []),
    ...(computerNow === undefined ? [] : [computerNow]),
  ];
  const isAborted = (): boolean => signal.aborted;
  const record =
    resumed === null
      ? null
      : await resumedRecordOf(agentService, {
          a,
          isOwn,
          move,
          power,
          s,
          session: resumed.ref,
          turn,
        });
  if (isAborted()) {
    throw new PrePromptCancelled("cancelled");
  }
  const agent = sessionAgentFor(db, a, {
    assignmentId: s.id,
    cause,
    session,
    turnId: turn,
  });
  if (resumed === null) {
    const packet = [
      s.reminder_id === null
        ? await readAgentTurnContext(
            agentService,
            s,
            isOwnLife(),
            turn,
            events,
            undefined,
            power
          )
        : await readReminderPacket(db, s, events),
      ...moved,
      ...sinceLineOf(since),
      ...unreadLinesOf(db, s),
    ].join("\n\n");
    if (isAborted()) {
      throw new PrePromptCancelled("cancelled");
    }
    const started = await runtime.start(agent, packet);
    return {
      isFresh: true,
      run: started,
      session: { link: started.link, ref: started.ref },
    };
  }
  const msg = wakeMessageOf(
    cause,
    events,
    [
      ...sinceLineOf(since),
      ...(typeof record === "string" && record !== "" ? [record] : []),
      ...moved,
      ...forwardedWordsOf(agentService, s, events),
    ],
    unreadLinesOf(db, s)
  );
  bindResumedSession(agentService, a, turn, resumed);
  return {
    run: await runtime.send(agent, resumed.ref, msg),
    session: resumed,
  };
}

/** Past the month's amount, how much later background work wakes (his `pastMonthWakeDelayMinutes`); his answers never wait. */
export const pastMonthDelayOf = (isPassed = false) =>
  isPassed ? readPreferences().pastMonthWakeDelayMinutes * MIN : 0;

/**
 * Starts the turns due now: his answers and new assignments' first turns first, then the oldest deadline, until 3 have
 * started this tick (an agent whose session runs a turn, of the agent service's or his, or whose runtime is blocked, takes no
 * place, its block shown, never run elsewhere). Each is read again as its turn is written.
 */
export async function wakeDue(agentService: AgentService) {
  const t = clock().getTime();
  followRemindersRuntime(agentService.db);
  const month = monthBudgetOf();
  const slowBy = pastMonthDelayOf(month?.isPassed);
  const isHeld = readIsHeld();
  const isDirect = readIsDirect();
  const due = openAssignments(agentService.db)
    .flatMap((s) => {
      const d = dueOf(agentService.db, s.agent_id, s, isHeld, isDirect);
      return d && d.at + (d.rank > 0 ? slowBy : 0) <= t ? [d] : [];
    })
    .toSorted((x, y) => x.rank - y.rank || x.at - y.at);
  // Each runtime asked once a tick, and only when a turn of it is due: a blocked one starts nothing, so no try is spent.
  let knownBlocks: Record<string, string | null> | undefined;
  const recordBlock = (runtime: string, why: string | null): void => {
    knownBlocks ??= runtimeBlocksOf(agentService.db);
    if ((knownBlocks[runtime] ?? null) !== why) {
      upsertRuntimeBlock(agentService.db, runtime, why, clock().toISOString());
      knownBlocks[runtime] = why;
    }
  };
  const refusals = new Map<
    string,
    Promise<Awaited<ReturnType<typeof runtimeRefusalOf>>>
  >();
  const refusalOnce = (runtime: string) => {
    let r = refusals.get(runtime);
    if (r === undefined) {
      r = runtimeRefusalOf(agentService, runtime)
        .catch(() => ({
          detail: "Runtime availability check failed",
          refusal: { reason: "check_unavailable" as const },
        }))
        .then((blocked) => {
          if (!blocked) {
            recordBlock(runtime, null);
          } else if (!isScopedPrePromptRefusal(blocked.refusal.reason)) {
            recordBlock(runtime, blocked.detail);
          }
          return blocked;
        });
      refusals.set(runtime, r);
    }
    return r;
  };
  // Read once a tick: each assignment of an agent tried again is tried, so none stays untold behind another.
  const held = retryHeldAgents(agentService.db);
  let started = 0;
  for (const d of due) {
    if (started === STARTS_PER_TICK) {
      break;
    }
    const { a } = d;
    if (held.has(a.id)) {
      continue;
    }
    const blocked = await refusalOnce(a.runtime);
    if (!blocked) {
      started += (await wake(agentService, a, d.s, recordBlock)) ? 1 : 0;
    } else if (d.s.reminder_id !== null) {
      if (t - d.at > TELL_AFTER) {
        tellUnchecked(agentService.db, d.s, "ai");
      }
    } else {
      recordRefusedStart(agentService.db, a, d.s, {
        refusal: blocked.refusal,
        why: blocked.detail,
      });
    }
  }
}
