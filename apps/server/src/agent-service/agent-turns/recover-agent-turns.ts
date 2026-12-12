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
  lastTurns,
  openTurn,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { requestAnswerEventIdOf } from "../../events/events";
import { answerRevisionOf } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { endAssignment, stopOpenRun } from "../assignments/assignment-writes";
import { withdrawOrphanedRequests } from "../owner-requests/owner-request-asks";
import type { RunEnd, Runtime } from "../runtimes/contract";
import { runtimeFor } from "../runtimes/runtime-fallback";
import type { AgentService } from "../store/agent-service-writes";
import {
  deleteStaleRequestAnswers,
  runAgentServiceTransaction,
} from "../store/agent-service-writes";
import {
  BEGIN_WITHIN_MS,
  failuresOf,
  isBeginLate,
  isHoldingHisWords,
  RETRIES,
} from "../wakes/wake-rule";
import { activeTurnOf, isWatchedTurn } from "./active-turns";
import {
  closeTurnInTx,
  logTurnEnded,
  settleAgentTurn,
} from "./settle-agent-turn";
import { CUT_ALWAYS_CAUSES, turnRuleOf } from "./turn-modes";

// Recovery and fencing for open agent service turns: startup cut recovery (`endTurnsCutByRestart`), unwatched lost-turn cleanup
// (`endLostTurns`), unbegun launch timeouts (`endUnbegunTurns`), Undo withdrawal (`stopWithdrawn`), and move/stop
// fencing (`fenceOpenTurn`, `cancelOpenTurn`). Every durable transition goes through `settle-agent-turn.ts`.

/** The uncounted interval of a recovered turn; a reminder already recorded its first run. */
const readRecoveredUsage = (
  agentService: AgentService,
  turn: TurnRow,
  runtime: string | null | undefined
): RunEnd["usage"] => {
  const read =
    typeof runtime === "string"
      ? runtimeFor(agentService, runtime)?.readSpentSince
      : undefined;
  return turn.ended_at === null &&
    typeof turn.session === "string" &&
    read !== undefined
    ? read(turn.session, turn.reminded_at ?? turn.started_at)
    : undefined;
};

/** Recovery has no Run.end usage: read the same interval the restart cut accounts for. */
const settleRecoveredTurn = (
  agentService: AgentService,
  id: number,
  end: RunEnd
) => {
  const turn = turnOf(agentService.db, id);
  const agent =
    turn && !turn.ended_at
      ? agentOf(agentService.db, turn.agent_id)
      : undefined;
  const usage =
    end.usage ??
    (turn ? readRecoveredUsage(agentService, turn, agent?.runtime) : undefined);
  return settleAgentTurn(agentService, id, { ...end, usage });
};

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
  await activeTurnOf(agentService.db, turn.id)?.cancel?.();
  await stopOpenRun(agentService, agentId, turn);
}

/**
 * Cancels any in-process handle, settles `agentId`'s open turn (`turn`, read before whatever closes it) with `end`
 * atomically, then stops its runtime run (`stopOpenRun` after settlement so `runtime.stop` triggering `watchTurnRun`
 * cannot beat the caller's `end`): shared by `fenceOpenTurn`, `closeAssignment`, `endUnbegunTurns`, and
 * `agent-changes.ts` (agent `stop`).
 */
export async function stopAndSettleOpenTurn(
  agentService: AgentService,
  agentId: string,
  end: RunEnd,
  turn = openTurn(agentService.db, agentId)
) {
  if (!turn) {
    return;
  }
  await activeTurnOf(agentService.db, turn.id)?.cancel?.();
  await settleRecoveredTurn(agentService, turn.id, end);
  await stopOpenRun(agentService, agentId, turn);
}

/**
 * Closes assignment `id` as `finish_assignment` does, then cancels, stops, and settles its open turn (if any) via
 * `stopAndSettleOpenTurn` with `ok: true` (preserving `finished` / `notes` outcome and event consumption): the one way
 * the tick closes an assignment. Not while its active agent, its retries not spent, holds his words unread
 * (`isHoldingHisWords`): a later tick closes it, once a turn of its read them.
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
  if (
    agentOf(agentService.db, s.agent_id)?.status === "active" &&
    failuresOf(lastTurns(agentService.db, s.id)) <= RETRIES.length &&
    isHoldingHisWords(agentService.db, s)
  ) {
    log("desk.close_deferred", { assignment: id, outcome });
    return;
  }
  const open = openTurn(agentService.db, s.agent_id);
  await endAssignment(agentService, s, outcome);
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
  if (activeTurnOf(db, t.id)?.isReminding) {
    return null;
  }
  const watched = isWatchedTurn(db, t.id);
  // Watched unbegun turns belong to `endUnbegunTurns`; watched turns its caller limits to that caller (`turnRuleOf`).
  if (
    watched &&
    !(
      typeof t.begun_at === "string" &&
      typeof t.session === "string" &&
      !turnRuleOf(t.cause).isLimitedByCaller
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
    if (turnOf(agentService.db, t.id)?.ended_at) {
      return;
    }
    await activeTurnOf(agentService.db, t.id)?.cancel?.();
  }
  await settleRecoveredTurn(agentService, t.id, {
    ok:
      turnRuleOf(t.cause).endsAs === undefined && typeof t.outcome === "string",
    ...(watched && !t.outcome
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
    t.session && runtime
      ? await runtime.state(t.session).catch(() => null)
      : "gone";
  if (
    activeTurnOf(agentService.db, t.id)?.isReminding ||
    (!check.watched && isWatchedTurn(agentService.db, t.id)) ||
    !(state === "idle" || state === "gone")
  ) {
    return;
  }
  await settleLostTurn(agentService, a, t, check.watched);
}

/**
 * Ends agent service turns whose runtime runs nothing now: unwatched turns (after a restart or `SessionLive` reminder park),
 * and watched, already-begun turns no caller limits that lost their transport while their completion remained unresolved
 * (leaving healthy quiet background turns whose runtime reports `"running"` or `null` untouched). Settles by outcome
 * when it set a wait or finished, else failed and retried (never `ok: true` for a turn whose mode names its end, `turnRuleOf`).
 */
export async function endLostTurns(agentService: AgentService) {
  await Promise.all(
    unsettledInactiveAgentTurns(agentService.db)
      .filter(({ id }) => !isWatchedTurn(agentService.db, id))
      .map(({ cause, id }) =>
        settleRecoveredTurn(agentService, id, { ok: !turnRuleOf(cause).endsAs })
      )
  );
  await eachOpenTurn(agentService, (a, t, runtime) =>
    reconcileOpenTurn(agentService, a, t, runtime)
  );
}

/**
 * At the agent service helper's start, before its first tick, when it watches and runs nothing: closes every open turn with no
 * outcome (and any open turn whose mode names its end, `CUT_ALWAYS_CAUSES`, including legacy stores where `outcome` was pre-filled) as `cut`. Leaves
 * `thread_entry.turn_id` intact and `answered_at` unset so `spoken-and-told-ask-intake.ts` sends `thread.failed` and Ask Life
 * retries refuse auto-replay. A cut turn keeps what its session's file says it spent since it started
 * (`readSpentSince`), so a later read of his own run starts after it and nothing counts twice; a reminded turn reads
 * from its reminder, its first run already counted by `tryRemind`.
 */
export function endTurnsCutByRestart(agentService: AgentService) {
  for (const t of recoverableAgentTurns(agentService.db, CUT_ALWAYS_CAUSES)) {
    const usage = readRecoveredUsage(agentService, t, t.runtime);
    if (
      runAgentServiceTransaction(agentService.db, () =>
        closeTurnInTx(agentService.db, t, "cut", usage)
      )
    ) {
      logTurnEnded(t, "cut", usage);
    }
  }
}

/**
 * The agent service helper's one reconciliation at its start, before its first tick: the turns a restart cut ended
 * (`endTurnsCutByRestart`), then what a crash left undone after an assignment ended or an agent stopped, derived from
 * the store and never queued: his pending cards whose assignment is closed or whose agent is stopped withdrawn
 * (`withdrawOrphanedRequests`). Each write is checked first, so a second run writes nothing. Bounded by his pending
 * cards. A matter's watch is never swept here: the log keeps no writer for it, so a sweep would also clear the matter
 * observer's watch on an unworked matter and a stopped agent's; a watch a crash left wakes like any unleased one.
 */
export const reconcileAgentService = async (
  agentService: AgentService
): Promise<void> => {
  endTurnsCutByRestart(agentService);
  await withdrawOrphanedRequests(agentService.db);
};

/**
 * Ends each agent service turn launched and not begun within `BEGIN_WITHIN_MS` (`isBeginLate`): cancels any in-process handle,
 * settles the turn first (first turn closes assignment not started; later one failed, retried), then stops its run.
 */
export async function endUnbegunTurns(agentService: AgentService) {
  const at = clock().getTime();
  await eachOpenTurn(agentService, async (a, t, runtime) => {
    // Watched turns its caller limits end by that limit (his ask's `MAIN_TURN_LIMIT`, so `thread_entry` settles atomically).
    if (
      !(runtime && isBeginLate(t, at)) ||
      (turnRuleOf(t.cause).isLimitedByCaller &&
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
 * later answered or seen (`state === "seen"`) before the tick — whose superseded `decision.answered` the agent service queued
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
      // biome-ignore lint/performance/noAwaitInLoops: one stop at a time, few cards
      await (t && t.assignment_id === id && !t.begun_at
        ? cancelOpenTurn(agentService, t.agent_id, t)
        : undefined);
    }
    if (rows.length > 0) {
      reached.push(d.id);
      log("decision.withdrawn", { by: "undo", id: d.id });
    }
  }
  return reached;
}
