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
import { decisionAnswerEventIdOf } from "../../events/events";
import { answerRevisionOf } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { endAssignment, stopOpenRun } from "../assignments/assignment-writes";
import { withdrawOrphanedDecisions } from "../owner-requests/owner-request-asks";
import type { RunEnd, Runtime } from "../runtimes/contract";
import { runtimeFor } from "../runtimes/runtime-fallback";
import type { AgentService } from "../store/agent-service-writes";
import { deleteStaleDecisionAnswers } from "../store/agent-service-writes";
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

// Recovery and fencing for open desk turns: startup cut recovery (`endTurnsCutByRestart`), unwatched lost-turn cleanup
// (`endLostTurns`), unbegun launch timeouts (`endUnbegunTurns`), Undo withdrawal (`stopWithdrawn`), and move/stop
// fencing (`fenceOpenTurn`, `cancelOpenTurn`). Every durable transition goes through `settle-agent-turn.ts`.

/** The uncounted interval of a recovered turn; a reminder already recorded its first run. */
const readRecoveredUsage = (
  desk: AgentService,
  turn: TurnRow,
  runtime: string | null | undefined
): RunEnd["usage"] => {
  const read =
    typeof runtime === "string"
      ? runtimeFor(desk, runtime)?.readSpentSince
      : undefined;
  return turn.ended_at === null &&
    typeof turn.session === "string" &&
    read !== undefined
    ? read(turn.session, turn.reminded_at ?? turn.started_at)
    : undefined;
};

/** Recovery has no Run.end usage: read the same interval the restart cut accounts for. */
const settleRecoveredTurn = (desk: AgentService, id: number, end: RunEnd) => {
  const turn = turnOf(desk.db, id);
  const agent =
    turn && !turn.ended_at ? agentOf(desk.db, turn.agent_id) : undefined;
  const usage =
    end.usage ??
    (turn ? readRecoveredUsage(desk, turn, agent?.runtime) : undefined);
  return settleAgentTurn(desk, id, { ...end, usage });
};

/** Runs `f` on each active agent's open desk turn, with its runtime, all at once. */
const eachOpenTurn = (
  desk: AgentService,
  f: (a: AgentRow, t: TurnRow, runtime: Runtime | undefined) => Promise<void>
) =>
  Promise.all(
    activeAgents(desk.db).flatMap((a) => {
      const t = openTurn(desk.db, a.id);
      return t ? [f(a, t, runtimeFor(desk, a.runtime))] : [];
    })
  );

/**
 * Cancels any in-process opening/running handle for `turn` and stops its runtime run (`stopOpenRun`), covering turns
 * that have not yet recorded `turn.session`.
 */
export async function cancelOpenTurn(
  desk: AgentService,
  agentId: string,
  turn = openTurn(desk.db, agentId)
) {
  if (!turn) {
    return;
  }
  await activeTurnOf(desk.db, turn.id)?.cancel?.();
  await stopOpenRun(desk, agentId, turn);
}

/**
 * Cancels any in-process handle, settles `agentId`'s open turn (`turn`, read before whatever closes it) with `end`
 * atomically, then stops its runtime run (`stopOpenRun` after settlement so `runtime.stop` triggering `watchTurnRun`
 * cannot beat the caller's `end`): shared by `fenceOpenTurn`, `closeAssignment`, `endUnbegunTurns`, and
 * `agent-changes.ts` (agent `stop`).
 */
export async function stopAndSettleOpenTurn(
  desk: AgentService,
  agentId: string,
  end: RunEnd,
  turn = openTurn(desk.db, agentId)
) {
  if (!turn) {
    return;
  }
  await activeTurnOf(desk.db, turn.id)?.cancel?.();
  await settleRecoveredTurn(desk, turn.id, end);
  await stopOpenRun(desk, agentId, turn);
}

/**
 * Closes assignment `id` as `finish_assignment` does, then cancels, stops, and settles its open turn (if any) via
 * `stopAndSettleOpenTurn` with `ok: true` (preserving `finished` / `notes` outcome and event consumption): the one way
 * the tick closes an assignment. Not while its active agent, its retries not spent, holds his words unread
 * (`isHoldingHisWords`): a later tick closes it, once a turn of its read them.
 */
export async function closeAssignment(
  desk: AgentService,
  id: string,
  outcome: string
) {
  const s = assignmentOf(desk.db, id);
  if (!s) {
    return;
  }
  if (
    agentOf(desk.db, s.agent_id)?.status === "active" &&
    failuresOf(lastTurns(desk.db, s.id)) <= RETRIES.length &&
    isHoldingHisWords(desk.db, s)
  ) {
    log("desk.close_deferred", { assignment: id, outcome });
    return;
  }
  const open = openTurn(desk.db, s.agent_id);
  await endAssignment(desk, s, outcome);
  if (open?.assignment_id === id) {
    await stopAndSettleOpenTurn(desk, s.agent_id, { ok: true }, open);
  }
}

/**
 * The fence before a move commit or rollback: cancels, stops, and settles `agent`'s open turn on what moves
 * (`isMoving`) through the unified lifecycle before transferring its assignment.
 */
export async function fenceOpenTurn(
  desk: AgentService,
  agent: string,
  isMoving: (assignment: string) => boolean,
  why: string
) {
  const open = openTurn(desk.db, agent);
  if (open && isMoving(open.assignment_id)) {
    await stopAndSettleOpenTurn(desk, agent, { ok: false, why }, open);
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
  desk: AgentService,
  a: AgentRow,
  t: TurnRow,
  watched: boolean
) {
  if (watched) {
    // Yield once so a normally-finishing turn whose `live.delete` just ran settles via `watchTurnRun` with usage.
    await Promise.resolve();
    if (turnOf(desk.db, t.id)?.ended_at) {
      return;
    }
    await activeTurnOf(desk.db, t.id)?.cancel?.();
  }
  await settleRecoveredTurn(desk, t.id, {
    ok:
      turnRuleOf(t.cause).endsAs === undefined && typeof t.outcome === "string",
    ...(watched && !t.outcome
      ? { why: "the runtime session ended before the turn settled" }
      : {}),
  });
  // A reminder sent just now runs on: it is watched again.
  if (!isWatchedTurn(desk.db, t.id)) {
    await stopOpenRun(desk, a.id, t);
  }
}

/** Reconciles one active agent's open turn against its runtime state (`endLostTurns`). */
async function reconcileOpenTurn(
  desk: AgentService,
  a: AgentRow,
  t: TurnRow,
  runtime: Runtime | undefined
) {
  const check = canReconcileTurn(desk.db, t);
  if (!check) {
    return;
  }
  const state =
    t.session && runtime
      ? await runtime.state(t.session).catch(() => null)
      : "gone";
  if (
    activeTurnOf(desk.db, t.id)?.isReminding ||
    (!check.watched && isWatchedTurn(desk.db, t.id)) ||
    !(state === "idle" || state === "gone")
  ) {
    return;
  }
  await settleLostTurn(desk, a, t, check.watched);
}

/**
 * Ends desk turns whose runtime runs nothing now: unwatched turns (after a restart or `SessionLive` reminder park),
 * and watched, already-begun turns no caller limits that lost their transport while their completion remained unresolved
 * (leaving healthy quiet background turns whose runtime reports `"running"` or `null` untouched). Settles by outcome
 * when it set a wait or finished, else failed and retried (never `ok: true` for a turn whose mode names its end, `turnRuleOf`).
 */
export async function endLostTurns(desk: AgentService) {
  await Promise.all(
    desk.db
      .query<{ cause: string; id: number }, []>(
        "select t.id, t.cause from turn t join agent a on a.id = t.agent_id where t.ended_at is null and t.outcome is not null and a.status <> 'active'"
      )
      .all()
      .filter(({ id }) => !isWatchedTurn(desk.db, id))
      .map(({ cause, id }) =>
        settleRecoveredTurn(desk, id, { ok: !turnRuleOf(cause).endsAs })
      )
  );
  await eachOpenTurn(desk, (a, t, runtime) =>
    reconcileOpenTurn(desk, a, t, runtime)
  );
}

/**
 * At the desk helper's start, before its first tick, when it watches and runs nothing: closes every open turn with no
 * outcome (and any open turn whose mode names its end, `CUT_ALWAYS_CAUSES`, including legacy stores where `outcome` was pre-filled) as `cut`. Leaves
 * `thread_entry.turn_id` intact and `answered_at` unset so `spoken-and-told-ask-intake.ts` sends `thread.failed` and Ask Life
 * retries refuse auto-replay. A cut turn keeps what its session's file says it spent since it started
 * (`readSpentSince`), so a later read of his own run starts after it and nothing counts twice; a reminded turn reads
 * from its reminder, its first run already counted by `tryRemind`.
 */
export function endTurnsCutByRestart(desk: AgentService) {
  for (const t of desk.db
    .query<TurnRow & { runtime: string | null }, []>(
      `select t.*, a.runtime from turn t left join agent a on a.id = t.agent_id where t.ended_at is null and (t.outcome is null or t.cause in ('${CUT_ALWAYS_CAUSES.join("', '")}'))`
    )
    .all()) {
    const usage = readRecoveredUsage(desk, t, t.runtime);
    if (desk.db.transaction(() => closeTurnInTx(desk.db, t, "cut", usage))()) {
      logTurnEnded(t, "cut", usage);
    }
  }
}

/**
 * The desk helper's one reconciliation at its start, before its first tick: the turns a restart cut ended
 * (`endTurnsCutByRestart`), then what a crash left undone after an assignment ended or an agent stopped, derived from
 * the store and never queued: his pending cards whose assignment is closed or whose agent is stopped withdrawn
 * (`withdrawOrphanedDecisions`). Each write is checked first, so a second run writes nothing. Bounded by his pending
 * cards. A matter's watch is never swept here: the log keeps no writer for it, so a sweep would also clear the matter
 * observer's watch on an unworked matter and a stopped agent's; a watch a crash left wakes like any unleased one.
 */
export const reconcileDesk = async (desk: AgentService): Promise<void> => {
  endTurnsCutByRestart(desk);
  await withdrawOrphanedDecisions(desk.db);
};

/**
 * Ends each desk turn launched and not begun within `BEGIN_WITHIN_MS` (`isBeginLate`): cancels any in-process handle,
 * settles the turn first (first turn closes assignment not started; later one failed, retried), then stops its run.
 */
export async function endUnbegunTurns(desk: AgentService) {
  const at = clock().getTime();
  await eachOpenTurn(desk, async (a, t, runtime) => {
    // Watched turns its caller limits end by that limit (his ask's `MAIN_TURN_LIMIT`, so `thread_entry` settles atomically).
    if (
      !(runtime && isBeginLate(t, at)) ||
      (turnRuleOf(t.cause).isLimitedByCaller && isWatchedTurn(desk.db, t.id))
    ) {
      return;
    }
    await stopAndSettleOpenTurn(
      desk,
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
 * later answered or seen (`state === "seen"`) before the tick — whose superseded `decision.answered` the desk queued
 * and no turn ended on yet has that stale event removed (so a later or newer answer queues cleanly), and a turn
 * launched on it that has not begun is cancelled/stopped. Returns the cards it reached.
 */
export async function stopWithdrawn(desk: AgentService, at = clock()) {
  const candidates = agentQuestionsNow(at).filter((d) =>
    d.answer || d.state === "seen"
      ? answerRevisionOf(d) > 0
      : Boolean(d.voided?.at(-1)?.undone)
  );
  const reached: string[] = [];
  for (const d of candidates) {
    const keepEventId =
      d.answer || d.state === "seen" ? decisionAnswerEventIdOf(d) : "";
    const rows = deleteStaleDecisionAnswers(desk.db, d.id, keepEventId);
    for (const { assignment_id: id } of rows) {
      const s = assignmentOf(desk.db, id);
      const t = s && openTurn(desk.db, s.agent_id);
      // biome-ignore lint/performance/noAwaitInLoops: one stop at a time, few cards
      await (t && t.assignment_id === id && !t.begun_at
        ? cancelOpenTurn(desk, t.agent_id, t)
        : undefined);
    }
    if (rows.length > 0) {
      reached.push(d.id);
      log("decision.withdrawn", { by: "undo", id: d.id });
    }
  }
  return reached;
}
