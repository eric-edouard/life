import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { AgentRole } from "../../core/names";
import { isOwnLife } from "../../core/platform";
import {
  type AgentRow,
  type AssignmentRow,
  agentOf,
  assignmentOf,
  isWaiting,
  lastTurns,
  MAIN_ASK,
  modelOf,
  type TurnRow,
  turnOf,
} from "../../host/desk-read";
import { inForceOf } from "../../memory/instructions";
import type { TurnOutcome } from "../../records/registered-agent";
import { commitAgentFiles, rulesOf, stopOpenRun } from "../agent-actions";
import { MAIN_QUESTION } from "../agent-questions";
import {
  defaultWaitOf,
  failuresOf,
  forgetTurnSteps,
  HIS_WORDS,
  MAX_HANDED,
  watchTurnSteps,
} from "../agent-wait";
import { codingFolderOf } from "../coding-worktree";
import { closeAssignmentRow, type Desk, writeWait } from "../desk-store";
import { doorOf } from "../door-keys";
import { keepHanded } from "../packet-records";
import {
  type Run,
  type RunEnd,
  type Agent as SessionAgent,
  SessionLive,
  type Usage,
} from "../runtimes/contract";

// One settlement path for every desk turn (clock wakes, Ask Life, reminders, move fencing, recovery): tracks active
// in-process turns with their exact frozen/handed event rows and cancel hooks, marks a turn begun once, and settles
// outcome, usage, exact event delivery, and optional thread-entry state in one atomic transaction.

const REMINDER =
  "Before you stop, call `set_wait` (what you wait for, until when) or `finish`.";

const now = () => clock().toISOString();

/** The names of the standing roles whose brief is Life's, not his: what their sessions are called until he names them. */
const ROLE_NAMES: Partial<Record<AgentRole, string>> = {
  caretaker: "Caretaker",
  main: "Ask Life",
  personal: "Personal",
};

/** The main session's effort when neither he nor the desk's settings set one: every runtime takes `low`. */
const MAIN_EFFORT = "low";

/** An exact assignment-scoped event row frozen at selection and revalidated before dispatch. */
export interface SelectedEvent {
  assignmentId: string;
  eventId: string;
  handed: number;
  name: string;
  payload: string;
  receivedAt: string;
  rowid: number;
}

/** In-process state for a turn this process claimed and drives. */
export interface ActiveTurn {
  /** Cancels an opening or running turn (used by Stop, move fencing, unbegun timeout, agent stop). */
  cancel?: () => Promise<void> | void;
  /** True while `tryRemind` is awaiting `runtime.send` for this turn's reminder continuation. */
  isReminding?: boolean;
  /** True while this process actively watches a run for this turn (false while parked on `SessionLive`). */
  isWatched?: boolean;
  /** Exact event rows revalidated and handed to this turn's prompt. */
  selectedEvents?: SelectedEvent[];
  /** What its agent's other assignments woke on, already steered into it (`steerRunningTurns`): each goes once. */
  steeredFacts?: Set<string>;
}

/** Whether a session started by this turn is interactive (Ask Life, user-initiated agent/matter, card answer, main question, or work handed from Ask Life). */
function isInteractiveStart(
  db: Desk["db"],
  a: Pick<AgentRow, "role">,
  start: { assignmentId: string; at: string; cause: string }
) {
  if (
    a.role === "main" ||
    start.cause === MAIN_QUESTION ||
    start.cause === "answer"
  ) {
    return true;
  }
  const handed = db
    .query<{ n: number }, [string, string]>(
      "select 1 as n from handed_work where assignment_id = ? and handed_at <= ? limit 1"
    )
    .get(start.assignmentId, start.at);
  if (handed) {
    return true;
  }
  return (
    a.role === null &&
    assignmentOf(db, start.assignmentId)?.opened_by === "owner"
  );
}

/**
 * The OpenRouter/pi routing speed for a session (`fast` for interactive & follow-throughs, `cheap` for background),
 * sticky to what started that session so a session never switches hosts mid-task (#1931).
 */
export function sessionSpeedOf(
  db: Desk["db"],
  a: Pick<AgentRow, "id" | "role">,
  start: {
    assignmentId?: string;
    at?: string;
    cause?: string;
    session: string | null;
  }
): "cheap" | "fast" {
  if (a.role === "main") {
    return "fast";
  }
  if (start.session) {
    const first = db
      .query<
        { assignment_id: string; cause: string; started_at: string },
        [string, string]
      >(
        "select assignment_id, cause, started_at from turn where agent_id = ? and session = ? order by id limit 1"
      )
      .get(a.id, start.session);
    if (first) {
      return isInteractiveStart(db, a, {
        assignmentId: first.assignment_id,
        at: first.started_at,
        cause: first.cause,
      })
        ? "fast"
        : "cheap";
    }
  }
  if (start.assignmentId && start.cause) {
    return isInteractiveStart(db, a, {
      assignmentId: start.assignmentId,
      at: start.at ?? now(),
      cause: start.cause,
    })
      ? "fast"
      : "cheap";
  }
  return "cheap";
}

/** What a session of `a` is given: its door, its folder (a coding agent's own worktree, `codingFolderOf`), its title, its model, its routing speed (`routeSpeed`), its rules (`rulesOf`), and what holds on every request (`inForceOf`), read fresh. */
export const sessionAgentOf = (
  a: AgentRow,
  routeSpeed?: "cheap" | "fast"
): SessionAgent => {
  const model = modelOf(a);
  return {
    ...model,
    ...(routeSpeed ? { routeSpeed } : {}),
    ...(a.role === "main"
      ? {
          effort: model.effort ?? MAIN_EFFORT,
          isMainSession: true,
          routeSpeed: "fast" as const,
        }
      : {}),
    door: doorOf(a.id),
    folder: codingFolderOf(a),
    id: a.id,
    inForce: inForceOf(),
    rules: rulesOf(a, isOwnLife()),
    title: `Agent: ${a.name ?? (a.role ? ROLE_NAMES[a.role] : undefined) ?? (a.brief.trim().split("\n")[0] ?? "").slice(0, 60)}`,
  };
};

/** `sessionAgentOf` with its sticky session routing speed (`sessionSpeedOf`). */
export const sessionAgentFor = (
  db: Desk["db"],
  a: AgentRow,
  start: Parameters<typeof sessionSpeedOf>[2]
): SessionAgent => sessionAgentOf(a, sessionSpeedOf(db, a, start));

/** The turns this process claimed or watches: any other open turn was started before a restart. */
const activeByDb = new WeakMap<Desk["db"], Map<number, ActiveTurn>>();
function activeIn(db: Desk["db"]) {
  const turns = activeByDb.get(db) ?? new Map<number, ActiveTurn>();
  activeByDb.set(db, turns);
  return turns;
}

/** Tracks turn `turn` as owned by this process (merging any provided fields with an existing entry). */
export function trackActiveTurn(
  db: Desk["db"],
  turn: number,
  patch: Partial<ActiveTurn> = {}
) {
  const map = activeIn(db);
  const current = map.get(turn) ?? {};
  const next: ActiveTurn = {
    ...current,
    isWatched: current.isWatched ?? true,
    ...patch,
  };
  map.set(turn, next);
  return next;
}

export const activeTurnOf = (db: Desk["db"], turn: number) =>
  activeByDb.get(db)?.get(turn);

export const isWatchedTurn = (db: Desk["db"], turn: number) => {
  const active = activeByDb.get(db)?.get(turn);
  return Boolean(active?.isWatched || active?.isReminding);
};

export const unwatchTurn = (db: Desk["db"], turn: number) => {
  activeByDb.get(db)?.delete(turn);
};

/**
 * Marks turn `turn` under way, once, and increments `handed` ONLY on the exact event rows frozen and dispatched to this
 * turn (`active.selectedEvents`): no timestamp-based acknowledgment. Persists the actually incremented rows in
 * `turn_event` in the same transaction so settlement touches only them — live, across `SessionLive` parks, and after a
 * restart.
 */
export const markTurnBegun = (db: Desk["db"], turn: number) =>
  db.transaction(() => {
    const t = db
      .query<Pick<TurnRow, "assignment_id" | "cause">, [number]>(
        "select assignment_id, cause from turn where id = ? and begun_at is null and ended_at is null"
      )
      .get(turn);
    if (!t) {
      return false;
    }
    db.run("update turn set begun_at = ? where id = ?", [now(), turn]);
    log("desk.turn", { assignment: t.assignment_id, phase: "begun", turn });
    handEventsTo(db, turn, activeTurnOf(db, turn)?.selectedEvents ?? []);
    return true;
  })();

/**
 * Hands events steered into running turn `turn` (`steerRunningTurns`, `handEventsTo`), and keeps his words among them in
 * `steered_word`, until a refusal applies them.
 */
export const handSteeredEventsTo = (
  db: Desk["db"],
  turn: number,
  events: readonly SelectedEvent[]
) => {
  for (const e of handEventsTo(db, turn, events)) {
    if (HIS_WORDS.includes(e.name)) {
      db.run(
        "insert or ignore into steered_word (turn_id, event_rowid) values (?, ?)",
        [turn, e.rowid]
      );
    }
  }
};

/**
 * Hands the exact event rows `events` to turn `turn` (call inside a transaction): `handed` + 1 on each still queued,
 * and a `turn_event` row, so the turn's settlement consumes or drops only them: a wake's own as its turn begins
 * (`markTurnBegun`), or a steer's (`handSteeredEventsTo`). The ones handed.
 */
function handEventsTo(
  db: Desk["db"],
  turn: number,
  events: readonly SelectedEvent[]
) {
  return events.filter((e) => {
    const { changes } = db.run(
      "update event set handed = handed + 1 where assignment_id = ? and rowid = ? and event_id = ? and received_at = ? and consumed_at is null and dropped_at is null",
      [e.assignmentId, e.rowid, e.eventId, e.receivedAt]
    );
    if (changes > 0) {
      db.run(
        "insert or ignore into turn_event (turn_id, assignment_id, event_rowid, event_id, received_at) values (?, ?, ?, ?, ?)",
        [turn, e.assignmentId, e.rowid, e.eventId, e.receivedAt]
      );
    }
    return changes > 0;
  });
}

/** Watches `run` of turn `turn`, marking begun and settling when it ends. */
export function watchTurnRun(desk: Desk, turn: number, run: Run) {
  watchTurnSteps(desk.db, turn, run.step);
  trackActiveTurn(desk.db, turn, { isReminding: false, isWatched: true });
  const begun = run.begun.then(
    () => markTurnBegun(desk.db, turn),
    () => false
  );
  run.ended
    .then(async (end) => {
      await begun;
      return settleAgentTurn(desk, turn, end);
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
  db: Desk["db"],
  t: Pick<TurnRow, "id" | "session">,
  usage: Usage | undefined
) {
  if (!usage) {
    return;
  }
  db.run(
    "update turn set tokens_in = coalesce(tokens_in, 0) + ?1, tokens_cached = coalesce(tokens_cached, 0) + ?2, tokens_out = coalesce(tokens_out, 0) + ?3, context_used = coalesce(?4, context_used), cost_usd = case when tokens_in is null then ?5 else cost_usd + ?5 end, search_usd = case when tokens_in is null then ?7 else search_usd + ?7 end where id = ?6",
    [
      usage.tokensIn,
      usage.tokensCached,
      usage.tokensOut,
      usage.contextLast,
      usage.billedUsd ?? null,
      t.id,
      usage.searchUsd ?? null,
    ]
  );
  if (typeof usage.contextFirst === "number" && t.session) {
    db.run(
      "update session set context_at_first_call = ? where ref = ? and context_at_first_call is null",
      [usage.contextFirst, t.session]
    );
  }
}

export interface SettleOptions {
  /** Runs inside the winning terminal transaction after `turn.ended_at` and events are updated (e.g. atomic `thread_entry` write). */
  settleInTx?: (db: Desk["db"], t: TurnRow, outcome: TurnOutcome) => void;
}

/**
 * Ends turn `t` once inside the caller's transaction: records usage, settles only the exact `turn_event` rows handed
 * to this turn (legacy rows with no `turn_event` membership stay unresolved on restart), clears `turn_event`, updates
 * `handed_step`, and runs `settleInTx`. Returns true only for the single winning terminal transition.
 */
export function closeTurnInTx(
  db: Desk["db"],
  t: TurnRow,
  outcome: TurnOutcome,
  usage: Usage | undefined,
  options?: SettleOptions
) {
  unwatchTurn(db, t.id);
  const at = now();
  const ended = db.run(
    "update turn set ended_at = ?, outcome = ? where id = ? and ended_at is null",
    [at, outcome, t.id]
  ).changes;
  keepHanded(db, t, ended > 0 && outcome !== "failed" && outcome !== "cut");
  if (ended === 0) {
    return false;
  }
  const handed = db
    .query<
      {
        assignment_id: string;
        event_id: string;
        event_rowid: number;
        received_at: string;
      },
      [number]
    >(
      "select assignment_id, event_rowid, event_id, received_at from turn_event where turn_id = ?"
    )
    .all(t.id);
  // His words steered in that no refusal applied stay queued: never consumed unread.
  const unread = new Set(
    db
      .query<{ event_rowid: number }, [number]>(
        "select event_rowid from steered_word where turn_id = ?"
      )
      .all(t.id)
      .map((r) => r.event_rowid)
  );
  db.run("delete from turn_event where turn_id = ?", [t.id]);
  db.run("delete from steered_word where turn_id = ?", [t.id]);
  forgetTurnSteps(db, t.id);
  applyUsage(db, t, usage);
  log("desk.turn", {
    assignment: t.assignment_id,
    ok: outcome !== "failed",
    outcome,
    phase: "ended",
    tokensOut: usage?.tokensOut,
    turn: t.id,
  });
  if (outcome !== "cut" && handed.length > 0) {
    const sql =
      outcome === "waited" || outcome === "finished"
        ? "update event set consumed_at = ? where assignment_id = ? and rowid = ? and event_id = ? and received_at = ? and consumed_at is null and dropped_at is null"
        : `update event set dropped_at = ? where assignment_id = ? and rowid = ? and event_id = ? and received_at = ? and handed >= ${MAX_HANDED} and consumed_at is null and dropped_at is null`;
    for (const e of handed.filter((h) => !unread.has(h.event_rowid))) {
      db.run(sql, [
        at,
        e.assignment_id,
        e.event_rowid,
        e.event_id,
        e.received_at,
      ]);
    }
  }
  options?.settleInTx?.(db, t, outcome);
  return true;
}

/** An assignment whose first turn failed before it began is closed, not retried, with why (`why_not_started`). */
function endNotStarted({ db }: Desk, t: TurnRow, why: string) {
  if (lastTurns(db, t.assignment_id, 2).length !== 1 || t.begun_at || t.move) {
    return false;
  }
  closeAssignmentRow(db, t.assignment_id, {
    outcome: null,
    whyNotStarted: why,
  });
  return true;
}

/** After a failed turn of `s`: once its retries are spent, the default wait stands. */
function afterFailure({ db }: Desk, a: AgentRow, s: AssignmentRow) {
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
  desk: Desk,
  t: TurnRow,
  a: AgentRow,
  usage: Usage | undefined
): Promise<"closed" | "reminded" | { fallback: true; usageRecorded: boolean }> {
  const { db } = desk;
  const decision = db.transaction(() => {
    const cur = turnOf(db, t.id);
    const curAgent = agentOf(db, a.id);
    if (!cur || cur.ended_at || activeTurnOf(db, t.id)?.isReminding) {
      return { kind: "closed" as const };
    }
    const runtime = curAgent && desk.runtimes[curAgent.runtime];
    if (
      cur.reminded_at ||
      curAgent?.status !== "active" ||
      !curAgent.session ||
      !runtime
    ) {
      return { kind: "no_remind" as const };
    }
    const changed = db.run(
      "update turn set reminded_at = ? where id = ? and reminded_at is null and ended_at is null",
      [now(), t.id]
    ).changes;
    if (changed === 0) {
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
      await stopOpenRun(desk, decision.agent.id, {
        ...t,
        session: decision.session,
      });
      return "closed";
    }
    watchTurnRun(desk, t.id, run);
    return "reminded";
  } catch (error) {
    if (error instanceof SessionLive) {
      db.transaction(() => {
        const { changes } = db.run(
          "update turn set reminded_at = null, outcome = coalesce(outcome, 'default_wait') where id = ? and ended_at is null",
          [t.id]
        );
        if (changes > 0) {
          // `turn_event` persists handed rows across parks and restarts; mark unwatched so `endLostTurns` resumes it.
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
 * Settles desk turn `turn` when its run ends (`failed` when `!end.ok`); a no-op once closed so racing or late
 * finalizers never touch the turn or double-count usage. A turn ends by `set_wait` or `finish`; with neither, the desk
 * reminds it once (a continuation of the same turn), then sets the default wait. `MAIN_ASK` settles as `replied` on
 * `end.ok`. Post-terminal side effects (`commitAgentFiles`) run after the durable transaction commits.
 */
export async function settleAgentTurn(
  desk: Desk,
  turn: number,
  end: RunEnd,
  options?: SettleOptions
) {
  const { db } = desk;
  const t = turnOf(db, turn);
  const a = t && !t.ended_at && agentOf(db, t.agent_id);
  const s = a && assignmentOf(db, t.assignment_id);
  if (!(t && a && s)) {
    unwatchTurn(db, turn);
    return false;
  }
  const { usage } = end;
  let closed = false;
  if (!end.ok) {
    closed = db.transaction(() => {
      const ok = closeTurnInTx(db, t, "failed", usage, options);
      if (
        ok &&
        !endNotStarted(
          desk,
          t,
          end.why ?? "its first turn ended before it began"
        )
      ) {
        afterFailure(desk, a, s);
      }
      return ok;
    })();
  } else if (
    t.cause === MAIN_ASK ||
    t.outcome === "waited" ||
    t.outcome === "finished" ||
    t.outcome === "replied"
  ) {
    const outcome: TurnOutcome =
      t.cause === MAIN_ASK ? "replied" : (t.outcome as TurnOutcome);
    closed = db.transaction(() =>
      closeTurnInTx(db, t, outcome, usage, options)
    )();
  } else {
    const reminded = await tryRemind(desk, t, a, usage);
    if (reminded === "reminded" || reminded === "closed") {
      return false;
    }
    closed = db.transaction(() => {
      const ok = closeTurnInTx(
        db,
        t,
        "default_wait",
        reminded.usageRecorded ? undefined : usage,
        options
      );
      if (ok && isWaiting(a, s)) {
        writeWait(db, s.id, defaultWaitOf(s, clock().getTime()), true);
      }
      return ok;
    })();
  }
  if (closed) {
    commitAgentFiles(a, s);
  }
  return closed;
}
