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
  type COMPACTION,
  type CONTINUED_ON_MAC,
  currentAssignmentOf,
  DESK_RUN,
  eventRefOf,
  handedCountOf,
  isWaiting,
  lastTurns,
  MAIN_ASK,
  modelOf,
  type SelectedEvent,
  type TurnRow,
  turnModelOf,
  turnOf,
} from "../../desk-store/desk-read";
import { MAIN_QUESTION } from "../../events/events";
import { inForceOf } from "../../memory/instructions";
import type { TurnOutcome } from "../../records/registered-agent";
import { rulesOf } from "../assignments/agent-packet";
import {
  commitAgentFiles,
  stopOpenRun,
} from "../assignments/assignment-writes";
import {
  type Run,
  type RunEnd,
  type Agent as SessionAgent,
  SessionLive,
  type Usage,
} from "../runtimes/contract";
import { doorOf } from "../runtimes/door-keys";
import {
  closeAssignmentRow,
  type Desk,
  recordMatterWorkTurn,
  writeWait,
} from "../store/desk-writes";
import { codingFolderOf } from "../t3/coding-worktree";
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

// One settlement path for every desk turn (clock wakes, Ask Life, reminders, move fencing, recovery): tracks active
// in-process turns with their exact frozen/handed event rows and cancel hooks, marks a turn begun once, and settles
// outcome, usage, exact event delivery, and optional thread-entry state in one atomic transaction.

const REMINDER =
  "Before you stop, call `set_wait` (what you wait for, until when) or `finish`.";

const now = () => clock().toISOString();

/** The names of the standing roles whose brief is Life's, not his: what their sessions are called until he names them. */
const ROLE_NAMES: Record<AgentRole, string> = {
  caretaker: "Caretaker",
  main: "Ask Life",
};

/** The main session's effort when neither he nor the desk's settings set one: every runtime takes `low`. */
const MAIN_EFFORT = "low";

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
        `select assignment_id, cause, started_at from turn where agent_id = ? and session = ? and ${DESK_RUN} order by id limit 1`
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
  routeSpeed?: "cheap" | "fast",
  folder?: string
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
    folder: folder ?? codingFolderOf(a),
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
  start: Parameters<typeof sessionSpeedOf>[2] & { folder?: string }
): SessionAgent =>
  sessionAgentOf(a, sessionSpeedOf(db, a, start), start.folder);

/**
 * Marks turn `turn` under way, once, and hands it the exact event rows frozen and dispatched to it
 * (`active.selectedEvents`, `handEventsTo`): settlement touches only them, live, across `SessionLive` parks, and after
 * a restart.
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
 * Hands the event rows `events` still queued to turn `turn` (`turn_input`; call inside a transaction): a wake's own as
 * its turn begins (`markTurnBegun`), applied at once, or a steer's (`isSteered`), his words among them unapplied until a
 * refusal makes the worker read them (`applyRefusal`).
 */
export function handEventsTo(
  db: Desk["db"],
  turn: number,
  events: readonly SelectedEvent[],
  isSteered = false
) {
  const at = now();
  for (const e of events) {
    db.run(
      "insert or ignore into turn_input (turn_id, source, ref, handed_at, applied_at) select ?, 'event', ?, ?, ? where exists (select 1 from event where assignment_id = ? and rowid = ? and event_id = ? and received_at = ? and consumed_at is null and dropped_at is null)",
      [
        turn,
        `${e.eventId}@${e.receivedAt}`,
        at,
        isSteered && HIS_WORDS.includes(e.name) ? null : at,
        e.assignmentId,
        e.rowid,
        e.eventId,
        e.receivedAt,
      ]
    );
  }
}

/** Watches `run` of turn `turn`, marking begun and settling when it ends. */
export function watchTurnRun(desk: Desk, turn: number, run: Run) {
  // A new run starts with no refusal: its steps are its own (pi counts each run's from one).
  trackActiveTurn(desk.db, turn, {
    isReminding: false,
    isWatched: true,
    step: run.step,
    stepRefusal: undefined,
  });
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

/**
 * Records what agent `a`'s session spent outside a desk run (`cause`: Life's compaction of it, his own run of it on his
 * Mac) as one ended spend-only turn on its current assignment: never run, waited on or woken (no `begun_at`, no
 * outcome, no context), so the readers of the desk's runs skip it (`DESK_RUN`) and spending counts it. None without
 * usage or an assignment.
 */
export function recordSpendTurn(
  db: Desk["db"],
  a: Pick<AgentRow, "effort" | "id" | "model" | "runtime" | "session">,
  cause: typeof COMPACTION | typeof CONTINUED_ON_MAC,
  usage: Usage | undefined
) {
  const s = usage && currentAssignmentOf(db, a.id);
  if (!s) {
    return;
  }
  const at = now();
  db.transaction(() => {
    const id = Number(
      db.run(
        "insert into turn (agent_id, assignment_id, session, cause, started_at, ended_at, model) values (?, ?, ?, ?, ?, ?, ?)",
        [a.id, s.id, a.session, cause, at, at, turnModelOf(a)]
      ).lastInsertRowid
    );
    applyUsage(
      db,
      { id, session: null },
      { ...usage, contextFirst: null, contextLast: null }
    );
  })();
}

export interface SettleOptions {
  /** Runs inside the winning terminal transaction after `turn.ended_at` and events are updated (e.g. atomic `thread_entry` write). */
  settleInTx?: (db: Desk["db"], t: TurnRow, outcome: TurnOutcome) => void;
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
  db: Desk["db"],
  t: TurnRow,
  outcome: TurnOutcome,
  usage: Usage | undefined,
  options?: SettleOptions
) {
  const refusedAt = refusedStepAt(drivenTurnOf(db, t.id), clock().getTime());
  unwatchTurn(db, t.id);
  const at = now();
  const ended = db.run(
    "update turn set ended_at = ?, outcome = ? where id = ? and ended_at is null",
    [at, outcome, t.id]
  ).changes;
  if (ended === 0) {
    return false;
  }
  db.run(
    outcome === "failed" || outcome === "cut"
      ? "delete from turn_input where turn_id = ? and source = 'step'"
      : "update turn_input set applied_at = ?2 where turn_id = ?1 and source = 'step'",
    outcome === "failed" || outcome === "cut" ? [t.id] : [t.id, at]
  );
  applyUsage(db, t, usage);
  if (outcome !== "cut") {
    const settles =
      outcome === "waited" || outcome === "finished"
        ? "consumed_at = ?1 where true"
        : `dropped_at = ?1 where ${handedCountOf("event")} >= ${MAX_HANDED}`;
    db.run(
      `update event set ${settles} and assignment_id = ?2 and consumed_at is null and dropped_at is null and ${eventRefOf("event")} in (select ref from turn_input where turn_id = ?3 and source = 'event' and applied_at is not null and (?4 is null or applied_at < ?4))`,
      [
        at,
        t.assignment_id,
        t.id,
        refusedAt === null ? null : new Date(refusedAt).toISOString(),
      ]
    );
    // A settled event keeps its state on its own row: the ledger forgets the turns it was handed to (#2385).
    db.run(
      `delete from turn_input where source = 'event' and turn_id in (select id from turn where assignment_id = ?1) and ref in (select ${eventRefOf("e")} from event e where e.assignment_id = ?1 and (e.consumed_at is not null or e.dropped_at is not null))`,
      [t.assignment_id]
    );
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
  let ended: [TurnOutcome, Usage | undefined] = ["failed", usage];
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
    ended = [outcome, usage];
    closed = db.transaction(() =>
      closeTurnInTx(db, t, outcome, usage, options)
    )();
  } else {
    const reminded = await tryRemind(desk, t, a, usage);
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
