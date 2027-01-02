import {
  recoverableAgentTurns,
  unsettledInactiveAgentTurns,
} from "../../agent-service-reads/agent-reads";
import type {
  AgentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  activeAgents,
  agentOf,
  assignmentOf,
  openTurn,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { isClosedSubject } from "../../agent-service-reads/requested-work";
import { lastTurns } from "../../agent-service-reads/turn-event-reads";
import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { requestAnswerEventIdOf } from "../../events/events";
import { answerRevisionOf } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { CUT_BY_RESTART } from "../../wire/main-session-wire";
import { endAssignment, stopOpenRun } from "../assignments/assignment-writes";
import type { RunEnd, Runtime } from "../contracts/contract";
import {
  BEGIN_WITHIN_MS,
  failuresOf,
  isBeginLate,
  isHoldingHisWords,
  RETRIES,
} from "../contracts/wake-rule";
import { withdrawOrphanedRequests } from "../owner-requests/owner-request-asks";
import { runtimeFor } from "../runtimes/runtime-for";
import { deleteStaleRequestAnswers } from "../store/agent-event-writes";
import type { AgentService } from "../store/agent-service-writes";
import { runAgentServiceTransaction } from "../store/agent-service-writes";
import { deliverHandedWork, openCardsAtEndOf } from "../store/handed-results";
import { endWaitingNotificationAsks } from "../store/thread-writes";
import {
  activeTurnOf,
  closeTurnToolAccess,
  isWatchedTurn,
} from "./active-turns";
import {
  closeTurnInTx,
  logTurnEnded,
  settleAgentTurn,
} from "./settle-agent-turn";
import { CUT_ALWAYS_CAUSES, turnRuleOf } from "./turn-modes";

// Recovery and fencing for open agent service turns: startup cut recovery (`endTurnsCutByRestart`), unwatched lost-turn cleanup
// (`endLostTurns`), unbegun launch timeouts (`endUnbegunTurns`), Undo withdrawal (`stopWithdrawn`), and move/stop
// fencing (`fenceOpenTurn`, `cancelOpenTurn`). Every durable transition goes through `settle-agent-turn.ts`.

/** Runs `f` on each active agent's open agent service turn, with its runtime, all at once. */
const eachOpenTurn = (
  agentService: AgentService,
  f: (a: AgentRow, t: TurnRow, runtime: Runtime | undefined) => Promise<void>
) =>
  Promise.all(
    activeAgents(agentService.db).flatMap((a) => {
      const t = openTurn(agentService.db, a.id);
      return t ? [f(a, t, runtimeFor(agentService, a.runtime))] : [];
    })
  );

/**
 * Cancels any in-process opening/running handle for `turn` and stops its runtime run (`stopOpenRun`), covering turns
 * that have not yet recorded `turn.session`.
 */
export async function cancelOpenTurn(
  agentService: AgentService,
  agentId: string,
  turn = openTurn(agentService.db, agentId)
) {
  if (!turn) {
    return;
  }
  closeTurnToolAccess(agentService.db, turn.id);
  await activeTurnOf(agentService.db, turn.id)?.cancel?.();
  await stopOpenRun(agentService, agentId, turn);
}

/**
 * Cancels any in-process handle, settles `agentId`'s open turn (`turn`, read before whatever closes it) with `end`
 * atomically, then stops its runtime run (`stopOpenRun` after settlement so `runtime.stop` triggering `watchTurnRun`
 * cannot beat the caller's `end`): shared by `fenceOpenTurn`, `closeAssignment`, `endUnbegunTurns`, and
 * `agent-changes.ts` (agent `stop`). "cut" keeps the turn's events for the next one. False when there was no turn, or it
 * had already ended before a cut.
 */
export async function stopAndSettleOpenTurn(
  agentService: AgentService,
  agentId: string,
  end: RunEnd | "cut",
  turn = openTurn(agentService.db, agentId)
) {
  if (!turn) {
    return false;
  }
  closeTurnToolAccess(agentService.db, turn.id);
  await activeTurnOf(agentService.db, turn.id)?.cancel?.();
  if (end === "cut") {
    // Already ended by itself: a newer turn may hold the agent's session and credentials, so nothing is stopped.
    if (
      !runAgentServiceTransaction(agentService.db, () =>
        closeTurnInTx(agentService.db, turn, "cut", {})
      )
    ) {
      return false;
    }
    logTurnEnded(turn, "cut", undefined);
  } else {
    await settleAgentTurn(agentService, turn.id, end);
  }
  await stopOpenRun(agentService, agentId, turn);
  return true;
}

/**
 * Closes assignment `id` as `finish_assignment` does, then cancels, stops, and settles its open turn (if any) via
 * `stopAndSettleOpenTurn` with `ok: true` (preserving `finished` / `notes` outcome and event consumption): the one way
 * the tick closes an assignment. Not while its active agent, its retries not spent, holds his words unread
 * (`isHoldingHisWords`), unless the subject is closed and another turn can never read them.
 */
export async function closeAssignment(
  agentService: AgentService,
  id: string,
  outcome: string
) {
  const s = assignmentOf(agentService.db, id);
  if (!s) {
    return;
  }
  const closed = isClosedSubject(s);
  if (
    !closed &&
    agentOf(agentService.db, s.agent_id)?.status === "active" &&
    failuresOf(lastTurns(agentService.db, s.id)) <= RETRIES.length &&
    isHoldingHisWords(agentService.db, s)
  ) {
    log("agent-service.close_deferred", { assignment: id, outcome });
    return;
  }
  const open = openTurn(agentService.db, s.agent_id);
  await endAssignment(agentService, s, outcome, (db) => {
    deliverHandedWork(db, s.id, {
      includeUnstarted: closed,
      isFailure: true,
      // Nothing failed and nothing is asked of him: the line stands in his thread, with no notification.
      isQuiet: true,
      openCards: openCardsAtEndOf(s),
      refs: [],
      text: "This was closed, so Life stopped working on it.",
    });
  });
  if (open?.assignment_id === id) {
    await stopAndSettleOpenTurn(agentService, s.agent_id, { ok: true }, open);
  }
}

/**
 * The fence before a move commit or rollback: cancels, stops, and settles `agent`'s open turn on what moves
 * (`isMoving`) through the unified lifecycle before transferring its assignment.
 */
export async function fenceOpenTurn(
  agentService: AgentService,
  agent: string,
  isMoving: (assignment: string) => boolean,
  why: string
) {
  const open = openTurn(agentService.db, agent);
  if (open && isMoving(open.assignment_id)) {
    await stopAndSettleOpenTurn(agentService, agent, { ok: false, why }, open);
  }
}

/** Whether open turn `t` can be reconciled against its runtime state (`endLostTurns`). */
function canReconcileTurn(db: AgentService["db"], t: TurnRow) {
  if (activeTurnOf(db, t.id)?.isReminding === true) {
    return null;
  }
  const watched = isWatchedTurn(db, t.id);
  // Watched unbegun turns belong to `endUnbegunTurns`; watched turns its caller ends to that caller (`turnRuleOf`).
  if (
    watched &&
    !(
      typeof t.begun_at === "string" &&
      typeof t.session === "string" &&
      !turnRuleOf(t.cause).isEndedByCaller
    )
  ) {
    return null;
  }
  return { watched };
}

/** Settles an open turn whose runtime reported `"idle"` or `"gone"`, cancelling first when watched. */
async function settleLostTurn(
  agentService: AgentService,
  a: AgentRow,
  t: TurnRow,
  watched: boolean
) {
  if (watched) {
    // Yield once so a normally-finishing turn whose `live.delete` just ran settles via `watchTurnRun` with usage.
    await Promise.resolve();
    if ((turnOf(agentService.db, t.id)?.ended_at ?? "") !== "") {
      return;
    }
    await activeTurnOf(agentService.db, t.id)?.cancel?.();
  }
  await settleAgentTurn(agentService, t.id, {
    ok:
      turnRuleOf(t.cause).endsAs === undefined && typeof t.outcome === "string",
    ...(watched && t.outcome === null
      ? { why: "the runtime session ended before the turn settled" }
      : {}),
  });
  // A reminder sent just now runs on: it is watched again.
  if (!isWatchedTurn(agentService.db, t.id)) {
    await stopOpenRun(agentService, a.id, t);
  }
}

/** Reconciles one active agent's open turn against its runtime state (`endLostTurns`). */
async function reconcileOpenTurn(
  agentService: AgentService,
  a: AgentRow,
  t: TurnRow,
  runtime: Runtime | undefined
) {
  const check = canReconcileTurn(agentService.db, t);
  if (!check) {
    return;
  }
  const state =
    t.session !== null && t.session !== "" && runtime !== undefined
      ? await runtime.state(t.session).catch(() => null)
      : "gone";
  if (
    activeTurnOf(agentService.db, t.id)?.isReminding === true ||
    (!check.watched && isWatchedTurn(agentService.db, t.id)) ||
    !(state === "idle" || state === "gone")
  ) {
    return;
  }
  await settleLostTurn(agentService, a, t, check.watched);
}

/**
 * Ends agent service turns whose runtime runs nothing now: unwatched turns (after a restart or `SessionLive` reminder park),
 * and watched, already-begun turns no caller ends that lost their transport while their completion remained unresolved
 * (leaving healthy quiet background turns whose runtime reports `"running"` or `null` untouched). Settles by outcome
 * when it set a wait or finished, else failed and retried (never `ok: true` for a turn whose mode names its end, `turnRuleOf`).
 */
export async function endLostTurns(agentService: AgentService) {
  await Promise.all(
    unsettledInactiveAgentTurns(agentService.db)
      .filter(({ id }) => !isWatchedTurn(agentService.db, id))
      .map(({ cause, id }) =>
        settleAgentTurn(agentService, id, { ok: !turnRuleOf(cause).endsAs })
      )
  );
  await eachOpenTurn(agentService, (a, t, runtime) =>
    reconcileOpenTurn(agentService, a, t, runtime)
  );
}

/**
 * At the agent service helper's start, before its first tick, when it watches and runs nothing: closes every open turn with no
 * outcome (and any open turn whose mode names its end, `CUT_ALWAYS_CAUSES`) as `cut`, its unanswered asks ended in the same
 * write (`CUT_BY_RESTART`, `closeTurnInTx`): never asked again on their own. A cut turn settles with no usage.
 */
export function endTurnsCutByRestart(agentService: AgentService) {
  for (const t of recoverableAgentTurns(agentService.db, CUT_ALWAYS_CAUSES)) {
    if (
      runAgentServiceTransaction(agentService.db, () =>
        closeTurnInTx(agentService.db, t, "cut", {})
      )
    ) {
      logTurnEnded(t, "cut", undefined);
    }
  }
}

/**
 * The agent service helper's one reconciliation at its start, before its first tick: the turns a restart cut ended
 * (`endTurnsCutByRestart`), his asks from a notification no turn had taken yet too, then what a crash left undone after an assignment ended or an agent stopped, derived from
 * the store and never queued: his pending cards whose assignment is closed or whose agent is stopped withdrawn
 * (`withdrawOrphanedRequests`). Each write is checked first, so a second run writes nothing. Bounded by his pending
 * cards. A matter's watch is never swept here: the log keeps no writer for it, so a sweep would also clear the matter
 * observer's watch on an unworked matter and a stopped agent's; a watch a crash left wakes like any unleased one.
 */
export const reconcileAgentService = async (
  agentService: AgentService
): Promise<void> => {
  endTurnsCutByRestart(agentService);
  endWaitingNotificationAsks(
    agentService.db,
    CUT_BY_RESTART,
    clock().toISOString()
  );
  await withdrawOrphanedRequests(agentService.db);
};

/**
 * Ends each agent service turn launched and not begun within `BEGIN_WITHIN_MS` (`isBeginLate`): cancels any in-process handle,
 * settles the turn first (first turn closes assignment not started; later one failed, retried), then stops its run.
 */
export async function endUnbegunTurns(agentService: AgentService) {
  const at = clock().getTime();
  await eachOpenTurn(agentService, async (a, t, runtime) => {
    // A watched turn its caller ends is bounded there (his ask's `endOfMainTurn`), so `thread_entry` settles with it.
    if (
      !(runtime && isBeginLate(t, at)) ||
      (turnRuleOf(t.cause).isEndedByCaller &&
        isWatchedTurn(agentService.db, t.id))
    ) {
      return;
    }
    await stopAndSettleOpenTurn(
      agentService,
      a.id,
      {
        ok: false,
        why: `it did not begin within ${BEGIN_WITHIN_MS / MIN} minutes`,
      },
      t
    );
  });
}

/**
 * What his Undo took back (an `answer-withdrawn` line, `undoAnswer`), stopped: each card still undone — or undone and
 * later answered or seen (`state === "seen"`) before the tick — whose superseded `requestForOwner.answered` the agent service queued
 * and no turn ended on yet has that stale event removed (so a later or newer answer queues cleanly), and a turn
 * launched on it that has not begun is cancelled/stopped. Returns the cards it reached.
 */
export async function stopWithdrawn(agentService: AgentService, at = clock()) {
  const candidates = agentQuestionsNow(at).filter((d) =>
    d.answer || d.state === "seen"
      ? answerRevisionOf(d) > 0
      : Boolean(d.voided?.at(-1)?.undone)
  );
  const reached: string[] = [];
  for (const d of candidates) {
    const keepEventId =
      d.answer || d.state === "seen" ? requestAnswerEventIdOf(d) : "";
    const rows = deleteStaleRequestAnswers(agentService.db, d.id, keepEventId);
    for (const { assignment_id: id } of rows) {
      const s = assignmentOf(agentService.db, id);
      const t = s && openTurn(agentService.db, s.agent_id);
      await (t && t.assignment_id === id && (t.begun_at ?? "") === ""
        ? cancelOpenTurn(agentService, t.agent_id, t)
        : undefined);
    }
    if (!(rows.length > 0)) {
      continue;
    }
    reached.push(d.id);
    log("requestForOwner.withdrawn", { by: "undo", id: d.id });
  }
  return reached;
}
