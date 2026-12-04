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
} from "../../host/desk-read";
import { ASK_SPOKEN } from "../../host/events";
import { moveOn } from "../../host/move-read";
import { readIsOwnerHolding } from "../../memory/matter-folds";
import {
  isWokenOnlyByHisWords,
  type TurnOutcome,
} from "../../records/registered-agent";
import { eventLineOf, wakingEventsOf } from "../agent-wait";
import { type Desk, recordSession } from "../desk-store";
import { pendingHandedOf } from "../packet-records";
import {
  PrePromptCancelled,
  type Run,
  type RunEnd,
  SessionLive,
} from "../runtimes/contract";
import {
  activeTurnOf,
  handEventsTo,
  markTurnBegun,
  type SelectedEvent,
  settleAgentTurn,
  trackActiveTurn,
  unwatchTurn,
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
        handed: number;
        name: string;
        payload: string;
        received_at: string;
        rowid: number;
      },
      [string]
    >(
      "select rowid, event_id, handed, name, payload, received_at from event where assignment_id = ? and consumed_at is null and dropped_at is null order by rowid"
    )
    .all(assignmentId)
    .map((r) => ({
      assignmentId,
      eventId: r.event_id,
      handed: r.handed,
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
 * unbegun open turn row and clears `thread_entry.turn_id` in the same transaction only if the delete removed a row.
 */
export function rollbackUnstartedTurn(
  db: Desk["db"],
  turn: number,
  assignmentId: string
): boolean {
  return db.transaction(() => {
    const { changes } = db.run(
      "delete from turn where id = ? and begun_at is null and ended_at is null",
      [turn]
    );
    if (changes > 0) {
      db.run("update thread_entry set turn_id = null where turn_id = ?", [
        turn,
      ]);
      unwatchTurn(db, turn);
      const pending = pendingHandedOf(db);
      if (pending.get(assignmentId)?.turn === turn) {
        pending.delete(assignmentId);
      }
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
    recordSession(desk, options.agent, turn, session);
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
      rollbackUnstartedTurn(db, turn, options.assignmentId);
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
      rollbackUnstartedTurn(db, turn, options.assignmentId);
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

/**
 * What came for a worker's assignment while its turn ran, given to that turn mid-run (`Runtime.steer`), with Nod's
 * wrapper sentence: the events' facts, as a wake hands them (`eventLineOf`), never their words.
 */
export const steeredEventsOf = (events: readonly SelectedEvent[]) =>
  [
    "This came while you were working. If it changes the work in progress, apply it and continue; else carry on and take it up before you end your turn.",
    ...events.map(eventLineOf),
  ].join("\n");

/** Whether turn `t` may still take a steer: under way, no act has ended it (`set_wait`, `finish`), no reminder runs. */
const isSteerableTurn = (db: Desk["db"], id: number) => {
  const t = turnOf(db, id);
  return Boolean(
    t?.begun_at &&
      !(t.ended_at || t.outcome || t.reminded_at) &&
      !activeTurnOf(db, id)?.isReminding
  );
};

/**
 * Steers each running worker turn this process drives (the main session steers its own) with the events queued for
 * its assignment that would wake it and it was not handed (`wakingEventsOf`, `turn_event`), but his own asks: those
 * reach a worker by `refuseWhileHisWordsUnread` and a fresh wake. Taken, they are handed to that turn
 * (`handEventsTo`), so its settlement consumes them; refused, they wait for its next wake.
 */
export async function steerRunningTurns(desk: Desk) {
  const { db } = desk;
  const running = db
    .query<Pick<TurnRow, "agent_id" | "assignment_id" | "id">, []>(
      "select id, agent_id, assignment_id from turn where begun_at is not null and ended_at is null"
    )
    .all()
    .filter((t) => activeTurnOf(db, t.id)?.isWatched);
  if (running.length === 0) {
    return;
  }
  const isOwnerHolding = readIsOwnerHolding();
  const handed = db.prepare<{ n: number }, [number, number]>(
    "select 1 as n from turn_event where turn_id = ? and event_rowid = ?"
  );
  for (const t of running) {
    const a = agentOf(db, t.agent_id);
    const s = assignmentOf(db, t.assignment_id);
    const runtime = a && desk.runtimes[a.runtime];
    const move = s && moveOn(db, s);
    if (
      !(a?.session && a.status === "active" && runtime) ||
      isWokenOnlyByHisWords(a.role) ||
      !(s && s.closed_at === null && s.agent_id === a.id) ||
      (move && !move.moved_at) ||
      !isSteerableTurn(db, t.id)
    ) {
      continue;
    }
    const events = wakingEventsOf(
      selectQueuedEvents(db, s.id),
      isOwnerHolding(s.matter_id)
    ).filter((e) => e.name !== ASK_SPOKEN && !handed.get(t.id, e.rowid));
    if (events.length === 0) {
      continue;
    }
    // biome-ignore lint/performance/noAwaitInLoops: one turn's steer at a time, each handed in its own transaction
    const isTaken = await runtime
      .steer(a.session, steeredEventsOf(events))
      .catch(() => false);
    // Taken, they are this turn's even if it acted meanwhile (`set_wait`, `finish`, a reminder: its run saw them), so
    // its settlement consumes them and no wake hands them again; a turn already ended leaves them queued.
    const isHanded =
      isTaken &&
      db.transaction(() => {
        if (turnOf(db, t.id)?.ended_at) {
          return false;
        }
        handEventsTo(db, t.id, events);
        return true;
      })();
    if (isHanded) {
      log("desk.turn", { events: events.length, phase: "steered", turn: t.id });
    }
  }
}
