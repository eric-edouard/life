import type {
  AgentRow,
  AssignmentRow,
  SelectedEvent,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  CONTINUED_ON_MAC,
  currentAssignmentOf,
  isWaiting,
  lastTurns,
  turnModelOf,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { TurnOutcome } from "../../records/registered-agent";
import {
  commitAgentFiles,
  stopOpenRun,
} from "../assignments/assignment-writes";
import { sessionAgentFor } from "../assignments/session-agent";
import type { Run, RunEnd, Usage } from "../runtimes/contract";
import { SessionLive } from "../runtimes/contract";
import { runtimeFor } from "../runtimes/runtime-fallback";
import type { AgentService } from "../store/agent-service-writes";
import {
  closeOpenAssignment,
  recordMatterWorkTurn,
  writeWait,
} from "../store/agent-service-writes";
import {
  beginTurn,
  clearTurnReminded,
  closeTurn,
  recordSpendOnlyTurn,
  recordTurnInputEvents,
  recordTurnUsage,
  setTurnReminded,
} from "../store/turn-writes";
import {
  defaultWaitOf,
  failuresOf,
  HIS_WORDS,
  MAX_HANDED,
} from "../wakes/wake-rule";
import {
  activeTurnOf,
  drivenTurnOf,
  refusedStepAt,
  trackActiveTurn,
  unwatchTurn,
} from "./active-turns";
import { turnRuleOf } from "./turn-modes";

// One settlement path for every agent service turn (clock wakes, Ask Life, reminders, move fencing, recovery): tracks active
// in-process turns with their exact frozen/handed event rows and cancel hooks, marks a turn begun once, and settles
// outcome, usage, exact event delivery, and optional thread-entry state in one atomic transaction.

const REMINDER =
  "Before you stop, call `set_assignment_wake_conditions` (what you wait for, until when) or `finish_assignment`.";

const now = () => clock().toISOString();

/**
 * Marks turn `turn` under way, once: the event rows handed to it at its claim (`turn_input`) now settle with it, live,
 * across `SessionLive` parks, and after a restart; a turn that never began settles none (`closeTurn`).
 */
export const markTurnBegun = (db: AgentService["db"], turn: number) =>
  db.transaction(() => {
    const t = db
      .query<Pick<TurnRow, "assignment_id" | "cause">, [number]>(
        "select assignment_id, cause from turn where id = ? and begun_at is null and ended_at is null"
      )
      .get(turn);
    if (!t) {
      return false;
    }
    beginTurn(db, turn, now());
    log("desk.turn", { assignment: t.assignment_id, phase: "begun", turn });
    return true;
  })();

/**
 * Hands the event rows `events` still queued to running turn `turn` as steered (`turn_input`; call inside a
 * transaction): his words among them unapplied until a refusal makes the worker read them (`applyRefusal`).
 */
export const handSteeredEventsTo = (
  db: AgentService["db"],
  turn: number,
  events: readonly SelectedEvent[]
): void => {
  const at = now();
  const isHis = (e: SelectedEvent): boolean => HIS_WORDS.includes(e.name);
  recordTurnInputEvents(
    db,
    turn,
    events.filter((e) => !isHis(e)),
    at,
    at
  );
  recordTurnInputEvents(db, turn, events.filter(isHis), at, null);
};

/**
 * Marks turn `turn` begun once its `run` has begun: false when it never did, or when the mark itself failed (logged), so
 * the turn still settles when its run ends and a failed write never goes unhandled.
 */
export const hasRunBegun = (
  agentService: AgentService,
  turn: number,
  run: Pick<Run, "begun">
): Promise<boolean> =>
  run.begun
    .then(
      () => markTurnBegun(agentService.db, turn),
      () => false
    )
    .catch((error: unknown) => {
      log("desk.runtime", {
        ...errorOf(error),
        ok: false,
        turn,
        what: "begin",
      });
      return false;
    });

/** Watches `run` of turn `turn`, marking begun and settling when it ends. */
export function watchTurnRun(
  agentService: AgentService,
  turn: number,
  run: Run
) {
  // A new run starts with no refusal: its steps are its own (pi counts each run's from one).
  trackActiveTurn(agentService.db, turn, {
    isReminding: false,
    isWatched: true,
    step: run.step,
    stepRefusal: undefined,
  });
  const begun = hasRunBegun(agentService, turn, run);
  run.ended
    .then(async (end) => {
      await begun;
      return settleAgentTurn(agentService, turn, end);
    })
    .catch((error: unknown) =>
      log("desk.runtime", {
        ...errorOf(error),
        ok: false,
        turn,
        what: "end",
      })
    );
}

/**
 * Adds a run's tokens and first-call context to turn `t` (called inside the winning transaction that sets `ended_at` or
 * `reminded_at`, so each actual run's usage is recorded at most once).
 */
function applyUsage(
  db: AgentService["db"],
  t: Pick<TurnRow, "id" | "session">,
  usage: Usage | undefined
) {
  if (!usage) {
    return;
  }
  recordTurnUsage(db, t.id, t.session, usage);
}

/**
 * Records what agent `a`'s session spent in his own run of it on his Mac as one ended spend-only turn on its current assignment: never run, waited on or woken (no `begun_at`, no
 * outcome, no context), so the readers of the agent service's runs skip it (`AGENT_SERVICE_RUN`) and spending counts it. None without
 * usage or an assignment.
 */
export function recordSpendTurn(
  db: AgentService["db"],
  a: Pick<AgentRow, "effort" | "id" | "model" | "runtime" | "session">,
  usage: Usage | undefined
) {
  const s = usage && currentAssignmentOf(db, a.id);
  if (!s) {
    return;
  }
  const at = now();
  db.transaction(() => {
    recordSpendOnlyTurn(db, {
      agentId: a.id,
      assignmentId: s.id,
      at,
      cause: CONTINUED_ON_MAC,
      model: turnModelOf(a),
      session: a.session,
      usage,
    });
  })();
}

export interface SettleOptions {
  /** Runs inside the winning terminal transaction after `turn.ended_at` and events are updated (e.g. atomic `thread_entry` write). */
  settleInTx?: (
    db: AgentService["db"],
    t: TurnRow,
    outcome: TurnOutcome
  ) => void;
}

/** Logs turn `t` ended with `outcome`: only once its transaction committed (`closeTurnInTx`), so a rollback leaves no line. */
export const logTurnEnded = (
  t: TurnRow,
  outcome: TurnOutcome,
  usage: Usage | undefined
) =>
  log("desk.turn", {
    assignment: t.assignment_id,
    ok: outcome !== "failed",
    outcome,
    phase: "ended",
    tokensOut: usage?.tokensOut,
    turn: t.id,
  });

/**
 * Ends turn `t` once inside the caller's transaction (its caller logs it after the commit, `logTurnEnded`): records usage, settles only the events handed to this turn
 * (`turn_input`) that it took in, its assignment's settled events then gone from the ledger, keeps as shown the matter steps it was shown when it ended unfailed (else forgets
 * them), and runs `settleInTx`. His steered words a refusal applied in the model step it ended on stay queued: it never
 * read them. Returns true only for the single winning terminal transition.
 */
export function closeTurnInTx(
  db: AgentService["db"],
  t: TurnRow,
  outcome: TurnOutcome,
  usage: Usage | undefined,
  options?: SettleOptions
) {
  const refusedAt = refusedStepAt(drivenTurnOf(db, t.id), clock().getTime());
  unwatchTurn(db, t.id);
  const at = now();
  if (
    !closeTurn(db, {
      assignmentId: t.assignment_id,
      at,
      maxHanded: MAX_HANDED,
      outcome,
      refusedBeforeIso:
        refusedAt === null ? null : new Date(refusedAt).toISOString(),
      session: t.session,
      turnId: t.id,
      usage,
    })
  ) {
    return false;
  }
  options?.settleInTx?.(db, t, outcome);
  const s = assignmentOf(db, t.assignment_id);
  if (s?.matter_id && s.closed_at === null) {
    const status = agentOf(db, t.agent_id)?.status;
    recordMatterWorkTurn(db, s.matter_id, {
      lastResult: outcome,
      lastTurnAt: at,
      lease: status === "stopped" ? "parked" : "idle",
      session: t.session,
    });
  }
  return true;
}

/** An assignment whose first turn failed before it began is closed, not retried, with why (`why_not_started`). */
function endNotStarted({ db }: AgentService, t: TurnRow, why: string) {
  if (lastTurns(db, t.assignment_id, 2).length !== 1 || t.begun_at || t.move) {
    return false;
  }
  closeOpenAssignment(db, t.assignment_id, {
    outcome: null,
    whyNotStarted: why,
  });
  return true;
}

/** After a failed turn of `s`: once its retries are spent, the default wait stands. */
function afterFailure({ db }: AgentService, a: AgentRow, s: AssignmentRow) {
  if (isWaiting(a, s) && failuresOf(lastTurns(db, s.id)) >= MAX_HANDED) {
    writeWait(db, s.id, defaultWaitOf(s, clock().getTime()), true);
  }
}

/**
 * Decides and records a reminder continuation before sending it, applying run 1's usage atomically with `reminded_at`.
 * Returns `"reminded"` when the turn continues (watching the reminder run or parked on `SessionLive`), `"closed"` when
 * another finalizer won first, or `{ fallback: true, usageRecorded }` when no reminder ran and `default_wait` should close.
 */
async function tryRemind(
  agentService: AgentService,
  t: TurnRow,
  a: AgentRow,
  usage: Usage | undefined
): Promise<"closed" | "reminded" | { fallback: true; usageRecorded: boolean }> {
  const { db } = agentService;
  const decision = db.transaction(() => {
    const cur = turnOf(db, t.id);
    const curAgent = agentOf(db, a.id);
    if (!cur || cur.ended_at || activeTurnOf(db, t.id)?.isReminding) {
      return { kind: "closed" as const };
    }
    const runtime = curAgent && runtimeFor(agentService, curAgent.runtime);
    if (
      cur.reminded_at ||
      curAgent?.status !== "active" ||
      !curAgent.session ||
      !runtime
    ) {
      return { kind: "no_remind" as const };
    }
    if (!setTurnReminded(db, t.id, now())) {
      return { kind: "closed" as const };
    }
    applyUsage(db, cur, usage);
    trackActiveTurn(db, t.id, { isReminding: true });
    return {
      agent: curAgent,
      kind: "send" as const,
      runtime,
      session: curAgent.session,
    };
  })();
  if (decision.kind === "closed") {
    return "closed";
  }
  if (decision.kind === "no_remind") {
    return { fallback: true, usageRecorded: false };
  }
  try {
    const sessionAgent = sessionAgentFor(db, decision.agent, {
      assignmentId: t.assignment_id,
      at: t.started_at,
      cause: t.cause,
      session: decision.session,
    });
    const run = await decision.runtime.send(
      sessionAgent,
      decision.session,
      REMINDER
    );
    // Another finalizer (e.g. move fencing) may have closed the turn while `runtime.send` was awaiting.
    const after = turnOf(db, t.id);
    if (!after || after.ended_at) {
      unwatchTurn(db, t.id);
      await stopOpenRun(agentService, decision.agent.id, {
        ...t,
        session: decision.session,
      });
      return "closed";
    }
    watchTurnRun(agentService, t.id, run);
    return "reminded";
  } catch (error) {
    if (error instanceof SessionLive) {
      db.transaction(() => {
        if (clearTurnReminded(db, t.id)) {
          // `turn_input` keeps what it was handed across parks and restarts; mark unwatched so `endLostTurns` resumes it.
          trackActiveTurn(db, t.id, { isReminding: false, isWatched: false });
        } else {
          unwatchTurn(db, t.id);
        }
      })();
      return "reminded";
    }
    trackActiveTurn(db, t.id, { isReminding: false });
    log("desk.runtime", {
      agent: decision.agent.id,
      ...errorOf(error),
      ok: false,
      what: "remind",
    });
    return { fallback: true, usageRecorded: true };
  }
}

/**
 * Settles agent service turn `turn` when its run ends (`failed` when `!end.ok`); a no-op once closed so racing or late
 * finalizers never touch the turn or double-count usage. A turn ends by `set_assignment_wake_conditions` or `finish_assignment`; with neither, the agent service
 * reminds it once (a continuation of the same turn), then sets the default wait; a mode whose rule names its end
 * (`turnRuleOf`: his ask's `replied`) settles as that on `end.ok`. Post-terminal side effects (`commitAgentFiles`) run after the durable transaction commits.
 */
export async function settleAgentTurn(
  agentService: AgentService,
  turn: number,
  end: RunEnd,
  options?: SettleOptions
) {
  const { db } = agentService;
  const t = turnOf(db, turn);
  const a = t && !t.ended_at && agentOf(db, t.agent_id);
  const s = a && assignmentOf(db, t.assignment_id);
  if (!(t && a && s)) {
    unwatchTurn(db, turn);
    return false;
  }
  const { usage } = end;
  const { endsAs } = turnRuleOf(t.cause);
  let closed = false;
  let isNotStarted = false;
  let ended: [TurnOutcome, Usage | undefined] = ["failed", usage];
  if (!end.ok) {
    closed = db.transaction(() => {
      const ok = closeTurnInTx(db, t, "failed", usage, options);
      isNotStarted =
        ok &&
        endNotStarted(
          agentService,
          t,
          end.why ?? "its first turn ended before it began"
        );
      if (ok && !isNotStarted) {
        afterFailure(agentService, a, s);
      }
      return ok;
    })();
  } else if (
    endsAs ||
    t.outcome === "waited" ||
    t.outcome === "finished" ||
    t.outcome === "replied"
  ) {
    const outcome: TurnOutcome = endsAs ?? (t.outcome as TurnOutcome);
    ended = [outcome, usage];
    closed = db.transaction(() =>
      closeTurnInTx(db, t, outcome, usage, options)
    )();
  } else {
    const reminded = await tryRemind(agentService, t, a, usage);
    if (reminded === "reminded" || reminded === "closed") {
      return false;
    }
    ended = ["default_wait", reminded.usageRecorded ? undefined : usage];
    closed = db.transaction(() => {
      const ok = closeTurnInTx(db, t, ...ended, options);
      if (ok && isWaiting(a, s)) {
        writeWait(db, s.id, defaultWaitOf(s, clock().getTime()), true);
      }
      return ok;
    })();
  }
  if (closed) {
    logTurnEnded(t, ...ended);
    commitAgentFiles(a, s);
  }
  return closed;
}
