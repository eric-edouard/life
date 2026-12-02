import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import {
  type AgentRow,
  activeAgents,
  assignmentOf,
  MAIN_ASK,
  openTurn,
  type TurnRow,
} from "../../host/desk-read";
import { decisionsNow } from "../../memory/decisions";
import { stopOpenRun } from "../agent-actions";
import { BEGIN_WITHIN_MS, isBeginLate } from "../agent-wait";
import type { Desk } from "../desk-store";
import type { Runtime } from "../runtimes/contract";
import {
  activeTurnOf,
  closeTurnInTx,
  isWatchedTurn,
  settleAgentTurn,
} from "./settle-agent-turn";

// Recovery and fencing for open desk turns: startup cut recovery (`endTurnsCutByRestart`), unwatched lost-turn cleanup
// (`endLostTurns`), unbegun launch timeouts (`endUnbegunTurns`), Undo withdrawal (`stopWithdrawn`), and move/stop
// fencing (`fenceOpenTurn`, `cancelOpenTurn`). Every durable transition goes through `settle-agent-turn.ts`.

/** Runs `f` on each active agent's open desk turn, with its runtime, all at once. */
const eachOpenTurn = (
  desk: Desk,
  f: (a: AgentRow, t: TurnRow, runtime: Runtime | undefined) => Promise<void>
) =>
  Promise.all(
    activeAgents(desk.db).flatMap((a) => {
      const t = openTurn(desk.db, a.id);
      return t ? [f(a, t, desk.runtimes[a.runtime])] : [];
    })
  );

/**
 * Cancels any in-process opening/running handle for `turn` and stops its runtime run (`stopOpenRun`), covering turns
 * that have not yet recorded `turn.session`.
 */
export async function cancelOpenTurn(
  desk: Desk,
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
 * The fence before a move commit or rollback: cancels and stops `agent`'s open turn on what moves (`isMoving`), then
 * settles it through the unified lifecycle before transferring its assignment.
 */
export async function fenceOpenTurn(
  desk: Desk,
  agent: string,
  isMoving: (assignment: string) => boolean,
  why: string
) {
  const open = openTurn(desk.db, agent);
  if (open && isMoving(open.assignment_id)) {
    await cancelOpenTurn(desk, agent, open);
    await settleAgentTurn(desk, open.id, { ok: false, why });
  }
}

/**
 * Ends desk turns this process does not watch and whose runtime runs nothing now: by its outcome when it set a wait or
 * finished, else failed and retried (never `ok: true` for an unwatched `MAIN_ASK` turn); one whose reminder waits for
 * his app's hold is reminded. Rechecks `!isWatchedTurn` after `runtime.state` so a turn that became watched meanwhile
 * is never touched.
 */
export async function endLostTurns(desk: Desk) {
  await Promise.all(
    desk.db
      .query<{ cause: string; id: number }, []>(
        "select t.id, t.cause from turn t join agent a on a.id = t.agent_id where t.ended_at is null and t.outcome is not null and a.status <> 'active'"
      )
      .all()
      .filter(({ id }) => !isWatchedTurn(desk.db, id))
      .map(({ cause, id }) =>
        settleAgentTurn(desk, id, { ok: cause !== MAIN_ASK })
      )
  );
  await eachOpenTurn(desk, async (a, t, runtime) => {
    if (isWatchedTurn(desk.db, t.id)) {
      return;
    }
    const state =
      t.session && runtime
        ? await runtime.state(t.session).catch(() => null)
        : "gone";
    if (isWatchedTurn(desk.db, t.id)) {
      return;
    }
    if (state === "idle" || state === "gone") {
      await settleAgentTurn(desk, t.id, {
        ok: t.cause !== MAIN_ASK && !!t.outcome,
      });
      // A reminder sent just now runs on: it is watched again.
      if (!isWatchedTurn(desk.db, t.id)) {
        await stopOpenRun(desk, a.id, t);
      }
    }
  });
}

/**
 * At the desk helper's start, before its first tick, when it watches and runs nothing: closes every open turn with no
 * outcome (and any open `MAIN_ASK` turn, including legacy stores where `outcome` was pre-filled) as `cut`. Leaves
 * `thread_entry.turn_id` intact and `answered_at` unset so `spoken-ask-intake.ts` sends `thread.failed` and Ask Life
 * retries refuse auto-replay.
 */
export function endTurnsCutByRestart(desk: Desk) {
  for (const t of desk.db
    .query<TurnRow, [string]>(
      "select * from turn where ended_at is null and (outcome is null or cause = ?)"
    )
    .all(MAIN_ASK)) {
    desk.db.transaction(() => closeTurnInTx(desk.db, t, "cut", undefined))();
  }
}

/**
 * Ends each desk turn launched and not begun within `BEGIN_WITHIN_MS` (`isBeginLate`): cancels any in-process handle,
 * settles the turn first (first turn closes assignment not started; later one failed, retried), then stops its run.
 */
export async function endUnbegunTurns(desk: Desk) {
  const at = clock().getTime();
  await eachOpenTurn(desk, async (a, t, runtime) => {
    // Watched Ask Life turns are bounded by `main-session.ts`'s own `MAIN_TURN_LIMIT` so `thread_entry` settles atomically.
    if (
      !(runtime && isBeginLate(t, at)) ||
      (t.cause === MAIN_ASK && isWatchedTurn(desk.db, t.id))
    ) {
      return;
    }
    await activeTurnOf(desk.db, t.id)?.cancel?.();
    await settleAgentTurn(desk, t.id, {
      ok: false,
      why: `it did not begin within ${BEGIN_WITHIN_MS / MIN} minutes`,
    });
    await stopOpenRun(desk, a.id, t);
  });
}

/**
 * What his Undo took back (an `answer-withdrawn` line, `undoAnswer`), stopped: each card still undone whose
 * `decision.answered` the desk queued and no turn ended on yet has that event removed (so a later answer of his queues
 * anew), and a turn launched on it that has not begun is cancelled/stopped. Returns the cards it reached.
 */
export async function stopWithdrawn(desk: Desk, at = clock()) {
  const undone = decisionsNow(at).filter(
    (d) => !d.answer && d.voided?.at(-1)?.undone
  );
  const reached: string[] = [];
  for (const d of undone) {
    const rows = desk.db
      .query<{ assignment_id: string }, [string]>(
        "delete from event where event_id = ? and consumed_at is null and dropped_at is null returning assignment_id"
      )
      .all(`${d.id}.answered`);
    for (const { assignment_id: id } of rows) {
      const s = assignmentOf(desk.db, id);
      const t = s && openTurn(desk.db, s.agent_id);
      if (t && t.assignment_id === id && !t.begun_at) {
        // biome-ignore lint/performance/noAwaitInLoops: one stop at a time, few cards
        await cancelOpenTurn(desk, s.agent_id, t);
      }
    }
    if (rows.length > 0) {
      reached.push(d.id);
      log("decision.withdrawn", { by: "undo", id: d.id });
    }
  }
  return reached;
}
