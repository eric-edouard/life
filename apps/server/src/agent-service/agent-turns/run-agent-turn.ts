import type {
  AgentRow,
  SelectedEvent,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  COMPACTION,
  currentAssignmentOf,
  openClaimOf,
  turnModelOf,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { TurnOutcome } from "../../records/registered-agent";
import type { Run, RunEnd, Usage } from "../runtimes/contract";
import { PrePromptCancelled, SessionLive } from "../runtimes/contract";
import { runtimeFor } from "../runtimes/runtime-fallback";
import { writeSessionToolCredentialFile } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import {
  recordSession,
  runAgentServiceTransaction,
  setMatterWorkLease,
  upsertMatterWork,
} from "../store/agent-service-writes";
import {
  claimTurn,
  endSpendOnlyTurn,
  recordTurnInputEvents,
  rollbackUnbegunTurn,
} from "../store/turn-writes";
import { trackActiveTurn, unwatchTurn } from "./active-turns";
import {
  hasRunBegun,
  settleAgentTurn,
  watchTurnRun,
} from "./settle-agent-turn";

// The one claim core of every agent service turn, by mode (`TurnContext`: a clock wake, his ask, a compaction): claims in one
// transaction (the turn row, the event rows it is handed, an ask's thread entry link), rolls back only on a proven
// pre-prompt refusal (`SessionLive` or `PrePromptCancelled`), and routes every completion through `settleAgentTurn`.

const now = () => clock().toISOString();

/** Revalidates frozen event rows at dispatch time so any row withdrawn since selection stays out of the prompt. */
export const revalidateSelectedEvents = (
  db: AgentService["db"],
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
  /** The event rows frozen for it: those still queued are handed to it in the claim (`turn_input`). */
  selectedEvents?: SelectedEvent[];
  threadEntryId?: number;
}

/**
 * Installs a turn claim in one SQLite transaction: the turn row, the frozen event rows still queued handed to it
 * (`turn_input`, settled only once it begins), and an Ask Life `thread_entry.turn_id` link; refused when the agent
 * already has an open turn or `canClaim` returns false. Tracks the claimed turn in-process immediately.
 */
export function claimAgentTurn(
  db: AgentService["db"],
  input: ClaimTurnInput
): number | null {
  const turn = db.transaction(() => {
    const startedAt = now();
    const open = openClaimOf(db, input.agent.id);
    // His ask never waits on a compaction: it ends it here, and the ask's fresh session stops its run (`freshenSession`).
    const isPreempted =
      open?.cause === COMPACTION &&
      input.threadEntryId !== undefined &&
      endSpendOnlyTurn(db, open.id, startedAt, undefined) > 0;
    if (open && !isPreempted) {
      return null;
    }
    if (
      agentOf(db, input.agent.id)?.status !== "active" ||
      assignmentOf(db, input.assignmentId)?.closed_at !== null ||
      (input.canClaim && !input.canClaim())
    ) {
      return null;
    }
    const id = claimTurn(db, {
      agentId: input.agent.id,
      assignmentId: input.assignmentId,
      cause: input.cause,
      model: turnModelOf(input.agent),
      move: input.move ?? null,
      session: input.agent.session,
      startedAt,
      threadEntryId: input.threadEntryId,
    });
    recordTurnInputEvents(
      db,
      id,
      input.selectedEvents ?? [],
      startedAt,
      startedAt
    );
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
    trackActiveTurn(db, turn);
  }
  return turn;
}

/**
 * Rolls back a turn claim ONLY on a proven pre-prompt refusal (`SessionLive` or `PrePromptCancelled`): deletes the
 * unbegun open turn row, what it was handed (`turn_input`), and `thread_entry.turn_id` and `told` (its prompt reached
 * no one) in the same transaction only if the delete removed a row.
 */
export function rollbackUnstartedTurn(
  db: AgentService["db"],
  turn: number
): boolean {
  return db.transaction(() => {
    const row = turnOf(db, turn);
    if (rollbackUnbegunTurn(db, turn)) {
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

/** What a dispatch launched: its run, how to cancel it, and a fresh session it started. */
export interface Launched {
  cancel?: () => Promise<void> | void;
  isFresh?: boolean;
  run: Run;
  session?: { link: string; ref: string };
}

/** A clock wake: claimed only while `canClaim` still holds, handed the event rows frozen for it. */
export interface WakeTurn {
  canClaim: () => boolean;
  mode: "wake";
  selectedEvents: SelectedEvent[];
}

/** His ask (Ask Life, spoken, told): linked to his thread entry, awaited to its end, its answer settled in the same transaction. */
export interface AskTurn {
  /** Awaits the run's end within the ask's own limit; `isEndedSettled` when it ended on its own. */
  awaitEnd: (
    run: Run,
    ctx: { ref?: string; signal: AbortSignal; turn: number }
  ) => Promise<{ end: RunEnd; isEndedSettled: boolean }>;
  entry: number;
  mode: "ask";
  /** Called once his words reached the session (the run launched, not cancelled meanwhile). */
  onDispatched: () => void;
  /** Builds the write of his thread entry's answer, run inside the settle transaction; `isOwnFailure` when Life itself failed. */
  prepareSettleInTx: (
    end: RunEnd,
    isOwnFailure?: boolean
  ) => Promise<
    | ((db: AgentService["db"], t: TurnRow, outcome: TurnOutcome) => void)
    | undefined
  >;
}

/** The mode a turn runs in: each carries only its own parameters. */
export type TurnContext = AskTurn | WakeTurn;

export interface RunAgentTurnOptions {
  agent: AgentRow;
  assignmentId: string;
  cause: string;
  context: TurnContext;
  /** Dispatches the prompt in its runtime, for the claimed turn `turn` and the event rows it was handed. */
  dispatch: (ctx: {
    events: SelectedEvent[];
    signal: AbortSignal;
    turn: number;
  }) => Promise<Launched>;
  move?: string | null;
  /** Optional external abort signal (keyed Stop, move fence). */
  signal?: AbortSignal;
}

export type RunAgentTurnResult =
  | { kind: "busy" }
  | { kind: "refused"; reason: "cancelled" | "session_live"; why: string }
  | { kind: "started"; turn: number }
  | { end: RunEnd; kind: "settled"; turn: number };

/** Records a fresh session (`recordSession`), then writes its session credential file; a session credential file that fails is logged like the record. */
function startSession(
  agentService: AgentService,
  agent: RunAgentTurnOptions["agent"],
  turn: number,
  session: { link: string; ref: string }
) {
  if (!recordSession(agentService, agent, turn, session)) {
    return;
  }
  try {
    writeSessionToolCredentialFile(agent.id, session.ref);
  } catch (error) {
    log("desk.runtime", {
      agent: agent.id,
      ...errorOf(error),
      ok: false,
      what: "session",
    });
  }
}

/** How a turn ended: its run's end, and whether the failure was Life's own (dispatch or its follow-up threw). */
interface Ending {
  end: RunEnd;
  isOwnFailure?: boolean;
}

/** Settles turn `turn` as `ending` says, writing its ask context's settle-time row in the same transaction. */
const settleWith = async (
  agentService: AgentService,
  context: TurnContext,
  turn: number,
  { end, isOwnFailure }: Ending
): Promise<RunAgentTurnResult> => {
  const settleInTx =
    context.mode === "ask"
      ? await context.prepareSettleInTx(end, isOwnFailure)
      : undefined;
  await settleAgentTurn(agentService, turn, end, { settleInTx });
  return { end, kind: "settled", turn };
};

/** Finishes a launched run: stops and exits cleanly if cancelled/closed during dispatch, else records any fresh session and watches (a wake) or awaits (an ask) its settlement. */
async function finishLaunchedTurn(
  agentService: AgentService,
  options: RunAgentTurnOptions,
  turn: number,
  controller: AbortController,
  dispatched: Launched
): Promise<RunAgentTurnResult> {
  const { context } = options;
  const { isFresh, run, session } = dispatched;
  const alreadyClosed = Boolean(turnOf(agentService.db, turn)?.ended_at);
  if (controller.signal.aborted || alreadyClosed) {
    if (dispatched.cancel) {
      await dispatched.cancel();
    } else {
      const ref = session?.ref ?? options.agent.session;
      if (ref) {
        await runtimeFor(agentService, options.agent.runtime)
          ?.stop(ref)
          .catch(() => undefined);
      }
    }
    const end: RunEnd = { ok: false, why: "cancelled" };
    if (alreadyClosed) {
      unwatchTurn(agentService.db, turn);
      return { end, kind: "settled", turn };
    }
    return await settleWith(agentService, context, turn, { end });
  }
  if (dispatched.cancel) {
    const cancelRun = dispatched.cancel;
    trackActiveTurn(agentService.db, turn, {
      cancel: async () => {
        controller.abort();
        await cancelRun();
      },
    });
  }
  if (isFresh && session) {
    startSession(agentService, options.agent, turn, session);
  }
  if (context.mode === "wake") {
    watchTurnRun(agentService, turn, run);
    return { kind: "started", turn };
  }
  context.onDispatched();
  const begun = hasRunBegun(agentService, turn, run);
  const { end, isEndedSettled } = await context.awaitEnd(run, {
    ref: session?.ref,
    signal: controller.signal,
    turn,
  });
  if (isEndedSettled) {
    await begun;
  }
  return await settleWith(agentService, context, turn, { end });
}

/**
 * Runs one agent turn through the one lifecycle: claim (its context's extras in the same transaction) → dispatch →
 * record a fresh session → watch (a wake) or await (an ask) → settle once. Proven pre-prompt refusals (`SessionLive`,
 * `PrePromptCancelled`) roll back the unstarted claim atomically; uncertain dispatch errors settle as `failed`.
 */
export async function runAgentTurn(
  agentService: AgentService,
  options: RunAgentTurnOptions
): Promise<RunAgentTurnResult> {
  const { db } = agentService;
  const { context } = options;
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
    cause: options.cause,
    move: options.move,
    ...(context.mode === "wake"
      ? { canClaim: context.canClaim, selectedEvents: context.selectedEvents }
      : { threadEntryId: context.entry }),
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
    if (controller.signal.aborted) {
      rollbackUnstartedTurn(db, turn);
      return { kind: "refused", reason: "cancelled", why: "cancelled" };
    }
    const events =
      context.mode === "wake"
        ? revalidateSelectedEvents(db, context.selectedEvents)
        : [];
    const dispatched = await options.dispatch({
      events,
      signal: controller.signal,
      turn,
    });
    return await finishLaunchedTurn(
      agentService,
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
    if (context.mode === "wake") {
      log("desk.runtime", {
        agent: options.agent.id,
        ...errorOf(error),
        ok: false,
        what: "wake",
      });
    }
    return await settleWith(agentService, context, turn, {
      end: { ok: false, why: errorOf(error).error },
      isOwnFailure: true,
    });
  } finally {
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}

/**
 * Runs `compact` (Life's compaction of agent `a`'s session) as a claimed turn on its current assignment: refused while
 * another turn of its is open, ended with what it spent, never begun, reminded or retried; an ask preempts it
 * (`claimAgentTurn`) and a restart cuts it (`endTurnsCutByRestart`). Every agent service run's reader skips it (`openTurn`,
 * `AGENT_SERVICE_RUN`). False when it could not claim.
 */
export const runCompactionTurn = async (
  agentService: AgentService,
  a: ClaimTurnInput["agent"],
  compact: () => Promise<Usage | undefined>
): Promise<boolean> => {
  const s = currentAssignmentOf(agentService.db, a.id);
  const turn =
    s &&
    claimAgentTurn(agentService.db, {
      agent: a,
      assignmentId: s.id,
      cause: COMPACTION,
    });
  if (!turn) {
    return false;
  }
  let usage: Usage | undefined;
  try {
    usage = await compact();
  } finally {
    runAgentServiceTransaction(agentService.db, () =>
      endSpendOnlyTurn(agentService.db, turn, now(), usage)
    );
    unwatchTurn(agentService.db, turn);
  }
  return true;
};
