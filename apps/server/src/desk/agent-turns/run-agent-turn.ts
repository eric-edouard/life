import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  type AgentRow,
  agentOf,
  assignmentOf,
  openTurn,
  type TurnRow,
  turnModelOf,
  turnOf,
} from "../../desk-store/desk-read";
import type { TurnOutcome } from "../../records/registered-agent";
import {
  PrePromptCancelled,
  type Run,
  type RunEnd,
  SessionLive,
} from "../runtimes/contract";
import { writeDoorFile } from "../runtimes/door-keys";
import {
  type Desk,
  recordSession,
  setMatterWorkLease,
  upsertMatterWork,
} from "../store/desk-writes";
import {
  type SelectedEvent,
  trackActiveTurn,
  unwatchTurn,
} from "./active-turns";
import {
  markTurnBegun,
  settleAgentTurn,
  watchTurnRun,
} from "./settle-agent-turn";

// Unified agent-turn claim, dispatch, and lifecycle runner for both the desk clock and Ask Life: freezes and
// revalidates exact assignment-scoped event rows, installs turn claim + thread_entry linkage in one transaction, rolls
// back only on proven pre-prompt refusal (`SessionLive` or `PrePromptCancelled`), and routes every completion through
// `settleAgentTurn`.

const now = () => clock().toISOString();

/** Freezes the exact queued event rows currently pending for `assignmentId`, oldest first. */
export const selectQueuedEvents = (
  db: Desk["db"],
  assignmentId: string
): SelectedEvent[] =>
  db
    .query<
      {
        event_id: string;
        name: string;
        payload: string;
        received_at: string;
        rowid: number;
      },
      [string]
    >(
      "select rowid, event_id, name, payload, received_at from event where assignment_id = ? and consumed_at is null and dropped_at is null order by rowid"
    )
    .all(assignmentId)
    .map((r) => ({
      assignmentId,
      eventId: r.event_id,
      name: r.name,
      payload: r.payload,
      receivedAt: r.received_at,
      rowid: r.rowid,
    }));

/** Revalidates frozen event rows at dispatch time so any row withdrawn since selection stays out of the prompt. */
export const revalidateSelectedEvents = (
  db: Desk["db"],
  selected: readonly SelectedEvent[]
): SelectedEvent[] => {
  if (selected.length === 0) {
    return [];
  }
  const check = db.prepare<{ n: number }, [string, number, string, string]>(
    "select 1 as n from event where assignment_id = ? and rowid = ? and event_id = ? and received_at = ? and consumed_at is null and dropped_at is null"
  );
  return selected.filter((e) =>
    Boolean(check.get(e.assignmentId, e.rowid, e.eventId, e.receivedAt))
  );
};

export interface ClaimTurnInput {
  agent: Pick<AgentRow, "effort" | "id" | "model" | "runtime" | "session">;
  assignmentId: string;
  /** Optional guard run inside the claim transaction (e.g. rechecking `dueOf`). Return false to refuse claiming. */
  canClaim?: () => boolean;
  cause: string;
  move?: string | null;
  selectedEvents?: SelectedEvent[];
  threadEntryId?: number;
}

/**
 * Installs a turn claim (and optional Ask Life `thread_entry.turn_id` link) in one SQLite transaction, refusing when
 * the agent already has an open turn or `canClaim` returns false. Tracks the claimed turn in-process immediately.
 */
export function claimAgentTurn(
  db: Desk["db"],
  input: ClaimTurnInput
): number | null {
  const turn = db.transaction(() => {
    if (openTurn(db, input.agent.id)) {
      return null;
    }
    if (input.canClaim && !input.canClaim()) {
      return null;
    }
    const id = Number(
      db.run(
        "insert into turn (agent_id, assignment_id, session, cause, started_at, model, move) values (?, ?, ?, ?, ?, ?, ?)",
        [
          input.agent.id,
          input.assignmentId,
          input.agent.session,
          input.cause,
          now(),
          turnModelOf(input.agent),
          input.move ?? null,
        ]
      ).lastInsertRowid
    );
    if (input.threadEntryId !== undefined) {
      db.run("update thread_entry set turn_id = ? where id = ?", [
        id,
        input.threadEntryId,
      ]);
    }
    const matterId = assignmentOf(db, input.assignmentId)?.matter_id;
    if (matterId) {
      upsertMatterWork(db, {
        agentId: input.agent.id,
        lease: "running",
        matterId,
        session: input.agent.session,
      });
    }
    return id;
  })();
  if (turn !== null) {
    trackActiveTurn(db, turn, {
      selectedEvents: input.selectedEvents,
    });
  }
  return turn;
}

/**
 * Rolls back a turn claim ONLY on a proven pre-prompt refusal (`SessionLive` or `PrePromptCancelled`): deletes the
 * unbegun open turn row, what it was handed (`turn_input`), and `thread_entry.turn_id` in the same transaction only if
 * the delete removed a row.
 */
export function rollbackUnstartedTurn(db: Desk["db"], turn: number): boolean {
  return db.transaction(() => {
    const row = turnOf(db, turn);
    const { changes } = db.run(
      "delete from turn where id = ? and begun_at is null and ended_at is null",
      [turn]
    );
    if (changes > 0) {
      db.run("update thread_entry set turn_id = null where turn_id = ?", [
        turn,
      ]);
      db.run("delete from turn_input where turn_id = ?", [turn]);
      const matterId = row
        ? assignmentOf(db, row.assignment_id)?.matter_id
        : null;
      if (matterId && row) {
        const status = agentOf(db, row.agent_id)?.status;
        setMatterWorkLease(
          db,
          matterId,
          status === "stopped" ? "parked" : "idle"
        );
      }
      unwatchTurn(db, turn);
      return true;
    }
    return false;
  })();
}

export type DispatchResult =
  | {
      cancel?: () => Promise<void> | void;
      isFresh?: boolean;
      kind: "launched";
      run: Run;
      session?: { link: string; ref: string };
    }
  | {
      end: RunEnd;
      kind: "skipped";
    };

export interface RunAgentTurnOptions {
  agent: AgentRow;
  assignmentId: string;
  /**
   * When provided (e.g. Ask Life), `runAgentTurn` awaits completion synchronously through this function and settles the
   * turn once before returning. When omitted (desk clock), `runAgentTurn` attaches `watchTurnRun` and returns once
   * dispatched.
   */
  awaitEnd?: (
    run: Run,
    ctx: { ref?: string; signal: AbortSignal; turn: number }
  ) => Promise<{ end: RunEnd; isEndedSettled: boolean }>;
  /** Called right before invoking `dispatch` (after claim). */
  beforeDispatch?: (turn: number) => void;
  /** Optional guard inside the claim transaction. */
  canClaim?: () => boolean;
  cause: string;
  /** Dispatches the prompt (or skips without beginning, e.g. notes turn with no session). */
  dispatch: (ctx: {
    events: SelectedEvent[];
    signal: AbortSignal;
    turn: number;
  }) => Promise<DispatchResult>;
  /** Optional log label for dispatch errors (`desk.runtime`, `what`). */
  logWhat?: string;
  move?: string | null;
  /** Called immediately after `dispatch` returns `{ kind: "launched" }`. */
  onDispatched?: (turn: number, ref?: string) => void;
  /** Optional `settleInTx` builder for synchronous settlement (e.g. writing `thread_entry` answer/error atomically). */
  prepareSettleInTx?: (
    end: RunEnd,
    turn: number
  ) => Promise<
    ((db: Desk["db"], t: TurnRow, outcome: TurnOutcome) => void) | undefined
  >;
  selectedEvents?: SelectedEvent[];
  /** Optional external abort signal (keyed Stop, move fence). */
  signal?: AbortSignal;
  threadEntryId?: number;
}

export type RunAgentTurnResult =
  | { kind: "busy" }
  | { kind: "refused"; reason: "cancelled" | "session_live"; why: string }
  | { kind: "started"; turn: number }
  | { end: RunEnd; kind: "settled"; turn: number };

/** Records a fresh session (`recordSession`), then writes its door file; a door file that fails is logged like the record. */
function startSession(
  desk: Desk,
  agent: RunAgentTurnOptions["agent"],
  turn: number,
  session: { link: string; ref: string }
) {
  if (!recordSession(desk, agent, turn, session)) {
    return;
  }
  try {
    writeDoorFile(agent.id, session.ref);
  } catch (error) {
    log("desk.runtime", {
      agent: agent.id,
      ...errorOf(error),
      ok: false,
      what: "session",
    });
  }
}

/** Finishes a launched run: stops and exits cleanly if cancelled/closed during dispatch, else records any fresh session and watches or awaits settlement. */
async function finishLaunchedTurn(
  desk: Desk,
  options: RunAgentTurnOptions,
  turn: number,
  controller: AbortController,
  dispatched: Extract<DispatchResult, { kind: "launched" }>
): Promise<RunAgentTurnResult> {
  const { isFresh, run, session } = dispatched;
  const alreadyClosed = Boolean(turnOf(desk.db, turn)?.ended_at);
  if (controller.signal.aborted || alreadyClosed) {
    if (dispatched.cancel) {
      await dispatched.cancel();
    } else {
      const ref = session?.ref ?? options.agent.session;
      if (ref) {
        await desk.runtimes[options.agent.runtime]
          ?.stop(ref)
          .catch(() => undefined);
      }
    }
    const end: RunEnd = { ok: false, why: "cancelled" };
    if (alreadyClosed) {
      unwatchTurn(desk.db, turn);
    } else {
      const settleInTx = await options.prepareSettleInTx?.(end, turn);
      await settleAgentTurn(desk, turn, end, { settleInTx });
    }
    return { end, kind: "settled", turn };
  }
  if (dispatched.cancel) {
    const cancelRun = dispatched.cancel;
    trackActiveTurn(desk.db, turn, {
      cancel: async () => {
        controller.abort();
        await cancelRun();
      },
    });
  }
  if (isFresh && session) {
    startSession(desk, options.agent, turn, session);
  }
  options.onDispatched?.(turn, session?.ref);
  if (!options.awaitEnd) {
    watchTurnRun(desk, turn, run);
    return { kind: "started", turn };
  }
  const begun = run.begun.then(
    () => markTurnBegun(desk.db, turn),
    () => false
  );
  const { end, isEndedSettled } = await options.awaitEnd(run, {
    ref: session?.ref,
    signal: controller.signal,
    turn,
  });
  if (isEndedSettled) {
    await begun;
  }
  const settleInTx = await options.prepareSettleInTx?.(end, turn);
  await settleAgentTurn(desk, turn, end, { settleInTx });
  return { end, kind: "settled", turn };
}

/**
 * Runs one agent turn through the unified lifecycle: claim (+ optional thread_entry link) → revalidate frozen events →
 * dispatch → record fresh session → watch or await completion → settle once. Proven pre-prompt refusals (`SessionLive`,
 * `PrePromptCancelled`) roll back the unstarted claim and link atomically; uncertain dispatch errors settle as `failed`.
 */
export async function runAgentTurn(
  desk: Desk,
  options: RunAgentTurnOptions
): Promise<RunAgentTurnResult> {
  const { db } = desk;
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      return { kind: "refused", reason: "cancelled", why: "cancelled" };
    }
    options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const turn = claimAgentTurn(db, {
    agent: options.agent,
    assignmentId: options.assignmentId,
    canClaim: options.canClaim,
    cause: options.cause,
    move: options.move,
    selectedEvents: options.selectedEvents,
    threadEntryId: options.threadEntryId,
  });
  if (turn === null) {
    options.signal?.removeEventListener("abort", onExternalAbort);
    return { kind: "busy" };
  }
  trackActiveTurn(db, turn, {
    cancel: () => {
      controller.abort();
    },
  });
  try {
    options.beforeDispatch?.(turn);
    if (controller.signal.aborted) {
      rollbackUnstartedTurn(db, turn);
      return { kind: "refused", reason: "cancelled", why: "cancelled" };
    }
    const events = revalidateSelectedEvents(db, options.selectedEvents ?? []);
    trackActiveTurn(db, turn, { selectedEvents: events });
    const dispatched = await options.dispatch({
      events,
      signal: controller.signal,
      turn,
    });
    if (dispatched.kind === "skipped") {
      // Unrun turn (e.g. move notes with no session): settle directly without `markTurnBegun`.
      const settleInTx = await options.prepareSettleInTx?.(
        dispatched.end,
        turn
      );
      await settleAgentTurn(desk, turn, dispatched.end, { settleInTx });
      return { end: dispatched.end, kind: "settled", turn };
    }
    return await finishLaunchedTurn(
      desk,
      options,
      turn,
      controller,
      dispatched
    );
  } catch (error) {
    if (error instanceof SessionLive || error instanceof PrePromptCancelled) {
      rollbackUnstartedTurn(db, turn);
      return {
        kind: "refused",
        reason: error instanceof SessionLive ? "session_live" : "cancelled",
        why: error.message || "cancelled",
      };
    }
    if (options.logWhat) {
      log("desk.runtime", {
        agent: options.agent.id,
        ...errorOf(error),
        ok: false,
        what: options.logWhat,
      });
    }
    const end: RunEnd = { ok: false, why: errorOf(error).error };
    const settleInTx = await options.prepareSettleInTx?.(end, turn);
    await settleAgentTurn(desk, turn, end, { settleInTx });
    return { end, kind: "settled", turn };
  } finally {
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
