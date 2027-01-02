import { supportsIsolatedRole } from "../../agent-service-reads/agent-role-policy";
import { turnModelOf } from "../../agent-service-reads/agent-selection-read";
import type {
  AgentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  openTurn,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import {
  knownAssignmentPowerOf,
  readMatterAssignmentPower,
} from "../../agent-service-reads/assignment-power";
import type { SelectedEvent } from "../../agent-service-reads/turn-event-reads";
import type { AgentPower } from "../../core/agent-role";
import { clock } from "../../core/clock";
import { checkHostTakeover } from "../../core/host-lease";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { readSettings } from "../../core/settings";
import {
  readScopeOfMatter,
  scopeRefusalOf,
  UNREADABLE_SCOPE,
} from "../../memory/matters/matter-scope";
import type { TurnOutcome } from "../../records/registered-agent";
import type { PrePromptRefusal } from "../../wire/main-session-wire";
import { clearEndedAssignmentWork } from "../assignments/assignment-writes";
import type { Run, RunEnd } from "../contracts/contract";
import {
  NothingToRun,
  PrePromptCancelled,
  SessionLive,
} from "../contracts/contract";
import { runtimeFor } from "../runtimes/runtime-for";
import {
  activeTurnCredentialOf,
  issueTurnCredential,
  setTurnCredentialPower,
} from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { runAgentServiceTransaction } from "../store/agent-service-writes";
import {
  bindResumedSession,
  recordSession,
} from "../store/agent-session-writes";
import { closeOpenAssignment } from "../store/assignment-store-writes";
import { deliverHandedWork, openCardsAtEndOf } from "../store/handed-results";
import {
  claimTurn,
  recordTurnInputEvents,
  rollbackUnbegunTurn,
} from "../store/turn-writes";
import {
  closeTurnToolAccess,
  trackActiveTurn,
  unwatchTurn,
} from "./active-turns";
import { readFailedStandingAsk } from "./failed-standing-ask";
import {
  hasRunBegun,
  settleAgentTurn,
  watchTurnRun,
} from "./settle-agent-turn";

// The one claim core of every agent service turn, by mode (`TurnContext`: a clock wake, his ask): claims in one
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
  agent: Pick<
    AgentRow,
    "id" | "model" | "options" | "role" | "runtime" | "session"
  >;
  assignmentId: string;
  /** Optional guard run inside the claim transaction (e.g. rechecking `dueOf`). Return false to refuse claiming. */
  canClaim?: () => boolean;
  cause: string;
  move?: string | null;
  /** Its matter's scope (`readScopeOfMatter`), read before the claim: what its model is priced at. */
  scope?: readonly string[];
  /**
   * What the turn may do, carried by its credential and never stored: `reads` unless given. `runAgentTurn` sets the
   * assignment's own (`readAssignmentPower`) once claimed, before dispatch.
   */
  power?: AgentPower;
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
  const isolated = readSettings().agentAccess === "isolated";
  const turn = db.transaction(() => {
    const startedAt = now();
    if (openTurn(db, input.agent.id)) {
      return null;
    }
    if (
      agentOf(db, input.agent.id)?.status !== "active" ||
      assignmentOf(db, input.assignmentId)?.closed_at !== null ||
      (input.canClaim !== undefined && !input.canClaim())
    ) {
      return null;
    }
    const id = claimTurn(db, {
      agentId: input.agent.id,
      assignmentId: input.assignmentId,
      cause: input.cause,
      model: turnModelOf(input.agent, input.scope),
      move: input.move ?? null,
      session: input.agent.role === "main" ? input.agent.session : null,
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
    const matterId = assignmentOf(db, input.assignmentId)?.matter_id ?? null;
    return { id, matterId };
  })();
  if (turn !== null) {
    issueTurnCredential(db, {
      ...(isolated && { isolated: true }),
      agentId: input.agent.id,
      assignmentId: input.assignmentId,
      power: input.power ?? "reads",
      subjectId: turn.matterId,
      turnId: turn.id,
    });
    trackActiveTurn(db, turn.id);
    return turn.id;
  }
  return null;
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
    if (rollbackUnbegunTurn(db, turn)) {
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
  session?: { link: string; ref: string; rulesDigest?: string };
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
  entry?: number;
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
  | {
      /** Nothing was left to run (`NothingToRun`): not a refusal of its agent. */
      isMoot?: true;
      kind: "refused";
      reason: "cancelled" | "session_live";
      refusal?: PrePromptRefusal;
      why: string;
    }
  | { kind: "started"; turn: number }
  | { end: RunEnd; kind: "settled"; turn: number };

/** Records a fresh session (`recordSession`). */
function startSession(
  agentService: AgentService,
  agent: RunAgentTurnOptions["agent"],
  turn: number,
  session: NonNullable<Launched["session"]>
) {
  const isReads =
    activeTurnCredentialOf(agentService.db, turn)?.power === "reads";
  recordSession(agentService, agent, turn, session, isReads);
}

/** How a turn ended: its run's end, and whether the failure was Life's own (dispatch or its follow-up threw). */
interface Ending {
  end: RunEnd;
  isOwnFailure?: boolean;
  ownerLine?: string;
  /** Why Life refused it, kept for the move it was the first turn of (`SettleOptions.refusedFor`). */
  refusedFor?: string;
}

/** What he reads when his agent choices refused work on his standing ask (`scopeRefusalOf` names instances and refs). */
const NOT_ALLOWED =
  "Your agent choices for this work don’t allow the agent that was on it. Change them in Settings › AI usage.";

/** Settles turn `turn` as `ending` says, writing its ask context's settle-time row in the same transaction. */
const settleWith = async (
  agentService: AgentService,
  context: TurnContext,
  turn: number,
  { end, isOwnFailure, ownerLine, refusedFor }: Ending
): Promise<RunAgentTurnResult> => {
  const settleInTx =
    context.mode === "ask"
      ? await context.prepareSettleInTx(end, isOwnFailure)
      : undefined;
  await settleAgentTurn(agentService, turn, end, {
    ownerLine,
    refusedFor,
    settleInTx,
  });
  return { end, kind: "settled", turn };
};

/** Finishes a launched run: stops and exits cleanly if cancelled/closed during dispatch, else records any fresh session and watches (a wake) or awaits (an ask) its settlement. */
async function finishLaunchedTurn(
  agentService: AgentService,
  options: RunAgentTurnOptions,
  turn: number,
  {
    controller,
    dispatched,
  }: {
    controller: AbortController;
    dispatched: Launched;
  }
): Promise<RunAgentTurnResult> {
  const { context } = options;
  const { isFresh, run, session } = dispatched;
  const isAlreadyClosed = Boolean(turnOf(agentService.db, turn)?.ended_at);
  if (controller.signal.aborted || isAlreadyClosed) {
    if (dispatched.cancel === undefined) {
      const ref =
        session?.ref ??
        turnOf(agentService.db, turn)?.session ??
        options.agent.session;
      if (ref !== null && ref.length > 0) {
        await runtimeFor(agentService, options.agent.runtime)
          ?.stop(ref)
          .catch((error: unknown) => {
            log("agent-service.runtime", {
              ...errorOf(error),
              ok: false,
              ref,
              turn,
              what: "stop",
            });
          });
      }
    } else {
      await dispatched.cancel();
    }
    const end: RunEnd = { ok: false, why: "cancelled" };
    if (isAlreadyClosed) {
      unwatchTurn(agentService.db, turn);
      return { end, kind: "settled", turn };
    }
    return await settleWith(agentService, context, turn, { end });
  }
  if (dispatched.cancel !== undefined) {
    const cancelRun = dispatched.cancel;
    trackActiveTurn(agentService.db, turn, {
      cancel: async () => {
        controller.abort();
        await cancelRun();
      },
    });
  }
  if (isFresh === true && session !== undefined) {
    startSession(agentService, options.agent, turn, session);
  } else if (session !== undefined) {
    bindResumedSession(agentService, options.agent, turn, session);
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

/** The events a turn is claimed with: a wake's, none for an ask. */
const handedEventsOf = (
  context: RunAgentTurnOptions["context"]
): readonly SelectedEvent[] =>
  context.mode === "wake" ? context.selectedEvents : [];

async function settleOutOfScopeTurn(
  agentService: AgentService,
  options: RunAgentTurnOptions,
  turn: number,
  held: ReturnType<typeof assignmentOf>,
  scope: readonly string[],
  outOfScope: string
): Promise<RunAgentTurnResult> {
  const { db } = agentService;
  log("agent-service.turn", {
    agent: options.agent.id,
    assignment: options.assignmentId,
    what: "scope.refused",
    why: outOfScope,
  });
  if (scope.includes(UNREADABLE_SCOPE)) {
    rollbackUnstartedTurn(db, turn);
    return { kind: "refused", reason: "cancelled", why: outOfScope };
  }
  const tellAsk = await readFailedStandingAsk(db, turn, false);
  const settled = await settleWith(agentService, options.context, turn, {
    end: { ok: false, why: outOfScope },
    refusedFor: NOT_ALLOWED,
    ...(tellAsk && { ownerLine: NOT_ALLOWED }),
  });
  if (
    (options.move === undefined ||
      options.move === null ||
      options.move === "") &&
    held !== null
  ) {
    runAgentServiceTransaction(db, () => {
      const told = deliverHandedWork(db, held.id, {
        isFailure: true,
        openCards: openCardsAtEndOf(held),
        refs: [],
        text: `Not done: ${outOfScope}.`,
      });
      const isClosedNow = closeOpenAssignment(db, held.id, {
        outcome: null,
        whyNotStarted: outOfScope,
      });
      if (isClosedNow && told === undefined) {
        tellAsk?.(NOT_ALLOWED);
      }
    });
    await clearEndedAssignmentWork(agentService, held);
  }
  return settled;
}

async function handleTurnError(
  agentService: AgentService,
  options: RunAgentTurnOptions,
  turn: number,
  error: unknown
): Promise<RunAgentTurnResult> {
  if (error instanceof SessionLive || error instanceof PrePromptCancelled) {
    rollbackUnstartedTurn(agentService.db, turn);
    return {
      kind: "refused",
      reason: error instanceof SessionLive ? "session_live" : "cancelled",
      ...(error instanceof PrePromptCancelled && error.refusal !== undefined
        ? { refusal: error.refusal }
        : {}),
      ...(error instanceof NothingToRun && { isMoot: true as const }),
      why: error.message || "cancelled",
    };
  }
  if (options.context.mode === "wake") {
    log("agent-service.runtime", {
      agent: options.agent.id,
      ...errorOf(error),
      ok: false,
      what: "wake",
    });
  }
  return await settleWith(agentService, options.context, turn, {
    end: {
      ok: false,
      why:
        options.agent.role === "plugin_chat"
          ? "Chat ended."
          : errorOf(error).error,
    },
    isOwnFailure: true,
  });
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
  if (checkHostTakeover().stopped) {
    return {
      isMoot: true,
      kind: "refused",
      reason: "cancelled",
      why: "Another computer took over Life.",
    };
  }
  const { db } = agentService;
  const { context } = options;
  const controller = new AbortController();
  if (options.signal?.aborted ?? false) {
    return { kind: "refused", reason: "cancelled", why: "cancelled" };
  }
  // Read before the claim's transaction: the matter index may wait on its lock.
  const scope = readScopeOfMatter(
    assignmentOf(db, options.assignmentId)?.matter_id
  );
  const turn = claimAgentTurn(db, {
    agent: options.agent,
    assignmentId: options.assignmentId,
    cause: options.cause,
    move: options.move,
    scope,
    ...(context.mode === "wake"
      ? { canClaim: context.canClaim, selectedEvents: context.selectedEvents }
      : { threadEntryId: context.entry }),
  });
  if (turn === null) {
    return { kind: "busy" };
  }
  const onExternalAbort = () => {
    closeTurnToolAccess(db, turn);
    controller.abort();
  };
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });
  trackActiveTurn(db, turn, {
    cancel: () => {
      controller.abort();
    },
  });
  if (options.signal?.aborted ?? false) onExternalAbort();
  try {
    // Claimed at `reads`, then its assignment's own power, read now, before anything is dispatched; a read that
    // fails leaves it at `reads`.
    const isolated = activeTurnCredentialOf(db, turn)?.isolated === true;
    if (
      isolated !== (readSettings().agentAccess === "isolated") ||
      (isolated && !supportsIsolatedRole(options.agent.role))
    )
      throw new PrePromptCancelled(
        "This work cannot start with the selected access.",
        { reason: "isolated_unavailable" }
      );
    const held = assignmentOf(db, options.assignmentId);
    // His own work is full at once (nothing to read), so a turn of his keeps its timing; read-only roles and reminders stay `reads`.
    setTurnCredentialPower(
      db,
      turn,
      knownAssignmentPowerOf(db, held, options.agent.role) ??
        (held
          ? await readMatterAssignmentPower(db, held, handedEventsOf(context))
          : "reads")
    );
    if (controller.signal.aborted) {
      rollbackUnstartedTurn(db, turn);
      return { kind: "refused", reason: "cancelled", why: "cancelled" };
    }
    // His scope's recipients hold before anything of its matter reaches the instance: refused in words, never moved,
    // never retried. Its assignment closes with why (`why_not_started`), which leaves the matter to an allowed worker; a
    // move's first turn fails instead, so the move rolls back. What it owes on an ask he handed it goes, as the refusal,
    // where that ask came from. A matter unreadable now proves no scope: the claim rolls back and the wake stays due.
    const outOfScope = scopeRefusalOf(scope, options.agent.runtime);
    if (outOfScope !== undefined) {
      return await settleOutOfScopeTurn(
        agentService,
        options,
        turn,
        held,
        scope,
        outOfScope
      );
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
    return await finishLaunchedTurn(agentService, options, turn, {
      controller,
      dispatched,
    });
  } catch (error) {
    return await handleTurnError(agentService, options, turn, error);
  } finally {
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
