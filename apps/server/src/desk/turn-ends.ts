import { clock, MIN } from "../core/clock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import type { AgentRole } from "../core/names";
import { isOwnLife } from "../core/platform";
import {
  type AgentRow,
  type AssignmentRow,
  activeAgents,
  agentOf,
  assignmentOf,
  isWaiting,
  lastTurns,
  modelOf,
  openTurn,
  type TurnRow,
  turnOf,
} from "../host/desk-read";
import { MOVE_NOTES } from "../host/move-read";
import { decisionsNow } from "../memory/decisions";
import { inForceOf } from "../memory/instructions";
import type { TurnOutcome } from "../records/registered-agent";
import { commitAgentFiles, rulesOf, stopOpenRun } from "./agent-actions";
import { MAIN_QUESTION } from "./agent-questions";
import {
  BEGIN_WITHIN_MS,
  defaultWaitOf,
  failuresOf,
  isBeginLate,
  MAX_HANDED,
} from "./agent-wait";
import { closeAssignmentRow, type Desk, writeWait } from "./desk-store";
import { doorOf } from "./door-keys";
import { keepHanded } from "./packet-records";
import {
  type Run,
  type RunEnd,
  type Runtime,
  type Agent as SessionAgent,
  SessionLive,
  type Usage,
} from "./runtimes/contract";

// How a desk turn ends (the desk spec, section 6): its run watched (`watch`) until it ends (`turnEnded`), by turn id, so
// a late end never closes another turn; the turns lost to a restart or that never began. The clock (`desk-clock.ts`)
// starts them.

const REMINDER =
  "Before you stop, call `set_wait` (what you wait for, until when) or `finish`.";

const now = () => clock().toISOString();

/** The names of the standing roles whose brief is Life's, not his: what their sessions are called until he names them (the coordinator's finding of 22 Nov 2026: main's title was its brief's first line). */
const ROLE_NAMES: Partial<Record<AgentRole, string>> = {
  caretaker: "Caretaker",
  main: "Ask Life",
  personal: "Personal",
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

/** What a session of `a` is given: its door, its folder, its title ("Agent: <name>", the name he gave it, else its role's, else his brief's first line), the model it runs with, its routing speed (`routeSpeed`), its rules (`rulesOf`), and what holds on every request (`inForceOf`: Life's voice, his `style` and `sensitive` instructions), read fresh. */
export const sessionAgentOf = (
  a: AgentRow,
  routeSpeed?: "cheap" | "fast"
): SessionAgent => {
  const model = modelOf(a);
  return {
    ...model,
    ...(routeSpeed ? { routeSpeed } : {}),
    // The main session answers his phone: low effort unless he set one, fast routing, so a read-and-list answer comes in seconds.
    ...(a.role === "main"
      ? {
          effort: model.effort ?? MAIN_EFFORT,
          isMainSession: true,
          routeSpeed: "fast" as const,
        }
      : {}),
    door: doorOf(a.id),
    folder: a.folder,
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

/**
 * Records the fresh session turn `turn` of `a` started (`started`): the one before it ended as `fresh`, the agent and the
 * turn pointed at it. A write that fails is logged: its run goes on, watched.
 */
export function recordSession(
  { db }: Desk,
  a: Pick<AgentRow, "id" | "runtime">,
  turn: number,
  started: { link: string; ref: string }
) {
  try {
    db.transaction(() => {
      db.run(
        "update session set ended_at = ?, why_ended = 'fresh' where agent_id = ? and ended_at is null",
        [now(), a.id]
      );
      db.run(
        "insert into session (agent_id, runtime, ref, link, started_at) values (?, ?, ?, ?, ?)",
        [a.id, a.runtime, started.ref, started.link, now()]
      );
      db.run("update agent set session = ?, link = ? where id = ?", [
        started.ref,
        started.link,
        a.id,
      ]);
      db.run("update turn set session = ? where id = ?", [started.ref, turn]);
    })();
  } catch (error) {
    log("desk.runtime", {
      agent: a.id,
      ...errorOf(error),
      ok: false,
      what: "session",
    });
  }
}

/** The turns whose run this process watches end (`Run.ended`): any other open turn was started before a restart. */
const watched = new WeakMap<Desk["db"], Set<number>>();
function watchedIn(db: Desk["db"]) {
  const turns = watched.get(db) ?? new Set<number>();
  watched.set(db, turns);
  return turns;
}

/** Claims turn `turn` as this process's from its write (the main session's, launched outside the tick): `endLostTurns` never ends it while it launches. */
export const claimTurn = (desk: Desk, turn: number) =>
  watchedIn(desk.db).add(turn);

/**
 * Marks turn `turn` under way, once, and counts a try for each event queued before it was written (what it was handed):
 * a turn that never began (offline, out of quota) counts none, so it drops nothing, nor one already ended (a late `begun`).
 */
const markBegun = (db: Desk["db"], turn: number) =>
  db.transaction(() => {
    const t = db
      .query<
        Pick<TurnRow, "agent_id" | "assignment_id" | "cause" | "started_at">,
        [number]
      >(
        "select agent_id, assignment_id, cause, started_at from turn where id = ? and begun_at is null and ended_at is null"
      )
      .get(turn);
    if (!t) {
      return;
    }
    db.run("update turn set begun_at = ? where id = ?", [now(), turn]);
    log("desk.turn", { assignment: t.assignment_id, phase: "begun", turn });
    // A move's notes turn is handed no event: they wait for the holder after the move.
    if (t.cause !== MOVE_NOTES) {
      db.run(
        "update event set handed = handed + 1 where assignment_id = ? and received_at <= ? and consumed_at is null and dropped_at is null",
        [t.assignment_id, t.started_at]
      );
    }
  })();

/** Ends turn `turn` when `run` does: failed when it did. */
export function watch(desk: Desk, turn: number, run: Run) {
  watchedIn(desk.db).add(turn);
  // A run that ends before it begins is `ended`'s to say; `begun` settles soon after `ended` at the latest, and is waited
  // for, so a turn that began and then failed is retried, never ended as not started.
  const begun = run.begun.then(
    () => markBegun(desk.db, turn),
    () => undefined
  );
  run.ended
    .then(async (end) => {
      await begun;
      return turnEnded(desk, turn, end);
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
 * Ends a turn, once (a turn already ended is left as it is): its handed events consumed when it waited or finished,
 * kept as they are when it was cut (`endTurnsCutByRestart`), else handed again later, and dropped once handed to
 * `MAX_HANDED` turns that began.
 */
function close(
  desk: Desk,
  t: TurnRow,
  outcome: TurnOutcome,
  usage: Usage | undefined
) {
  const { db } = desk;
  watchedIn(db).delete(t.id);
  const ended = db.run(
    "update turn set ended_at = ?, outcome = ? where id = ? and ended_at is null",
    [now(), outcome, t.id]
  ).changes;
  keepHanded(db, t, ended > 0 && outcome !== "failed" && outcome !== "cut");
  if (ended === 0 || outcome === "notes") {
    return ended > 0;
  }
  log("desk.turn", {
    assignment: t.assignment_id,
    ok: outcome !== "failed",
    outcome,
    phase: "ended",
    tokensOut: usage?.tokensOut,
    turn: t.id,
  });
  // A cut keeps what it was handed for the next turn; its begin counted a try, as any begun turn's does.
  if (outcome === "cut") {
    return true;
  }
  db.run(
    outcome === "waited" || outcome === "finished"
      ? "update event set consumed_at = ? where assignment_id = ? and handed > 0 and consumed_at is null and dropped_at is null"
      : `update event set dropped_at = ? where assignment_id = ? and handed >= ${MAX_HANDED} and consumed_at is null and dropped_at is null`,
    [now(), t.assignment_id]
  );
  return true;
}

/**
 * Adds a run's tokens to open turn `turn`'s (a reminded turn runs twice); its context is its last run's; what it was
 * billed, and its searches' price, each add up from its first run, null once a run came without it (null plus anything
 * stays null).
 */
function addUsage(db: Desk["db"], turn: number, usage: Usage | undefined) {
  if (usage) {
    db.run(
      "update turn set tokens_in = coalesce(tokens_in, 0) + ?1, tokens_cached = coalesce(tokens_cached, 0) + ?2, tokens_out = coalesce(tokens_out, 0) + ?3, context_used = coalesce(?4, context_used), cost_usd = case when tokens_in is null then ?5 else cost_usd + ?5 end, search_usd = case when tokens_in is null then ?7 else search_usd + ?7 end where id = ?6 and ended_at is null",
      [
        usage.tokensIn,
        usage.tokensCached,
        usage.tokensOut,
        usage.contextLast,
        usage.billedUsd ?? null,
        turn,
        usage.searchUsd ?? null,
      ]
    );
  }
}

/**
 * An assignment whose first turn failed before it began is closed, not retried, with why (`why_not_started`; its agent
 * ended when it has no other open): nothing is left running, its matter is free for a new start. Its only turn is `t`,
 * which never began.
 */
function endNotStarted({ db }: Desk, t: TurnRow, why: string) {
  // A move's first turn that never began rolls the move back instead (`agent-moves.ts`).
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
 * The run of desk turn `turn` ended (`failed` when it did); nothing when that turn is already closed, so a late end never
 * touches the turn after it. A turn ends by `set_wait` or `finish`; with neither, the desk reminds it once, then sets
 * the default wait; the main session's turn is `replied` from its start, so it ends as it ran. The turn's tokens are its
 * runs' (`RunEnd.usage`).
 */
export async function turnEnded(desk: Desk, turn: number, end: RunEnd) {
  const { db } = desk;
  const t = turnOf(db, turn);
  const a = t && !t.ended_at && agentOf(db, t.agent_id);
  const s = a && assignmentOf(db, t.assignment_id);
  if (!(t && a && s)) {
    return;
  }
  const { usage } = end;
  addUsage(db, t.id, usage);
  // A move's notes turn ends as written, however its run ended: no reminder, no default wait, no retry.
  if (t.cause === MOVE_NOTES) {
    close(desk, t, "notes", usage);
    commitAgentFiles(a, s);
    return;
  }
  // The session's first call, once: from the first run that reports one, whether or not that turn is reminded.
  if (typeof usage?.contextFirst === "number" && t.session) {
    db.run(
      "update session set context_at_first_call = ? where ref = ? and context_at_first_call is null",
      [usage.contextFirst, t.session]
    );
  }
  if (!end.ok) {
    db.transaction(() => {
      if (
        close(desk, t, "failed", usage) &&
        !endNotStarted(
          desk,
          t,
          end.why ?? "its first turn ended before it began"
        )
      ) {
        afterFailure(desk, a, s);
      }
    })();
  } else if (
    t.outcome === "waited" ||
    t.outcome === "finished" ||
    t.outcome === "replied"
  ) {
    close(desk, t, t.outcome, usage);
  } else if (await isReminded(desk, t, a)) {
    return;
  } else {
    db.transaction(() => {
      if (close(desk, t, "default_wait", usage) && isWaiting(a, s)) {
        writeWait(db, s.id, defaultWaitOf(s, clock().getTime()), true);
      }
    })();
  }
  commitAgentFiles(a, s);
}

/**
 * Reminds turn `t` of `a` once to set a wait or finish, when it ended with neither: whether it was (the turn then runs
 * on). While his app holds the session the turn stays open, its outcome `default_wait` until the reminder is sent, so a
 * hold never closes it: `endLostTurns` sends it once the session is idle, after a restart too.
 */
async function isReminded(desk: Desk, t: TurnRow, a: AgentRow) {
  const runtime = desk.runtimes[a.runtime];
  // Only an agent still active is reminded: one he stopped mid-turn gets no extra run.
  if (!t.reminded_at && a.status === "active" && a.session && runtime) {
    // Marked before it is sent, so a turn ending at once is never reminded twice.
    desk.db.run("update turn set reminded_at = ? where id = ?", [now(), t.id]);
    try {
      const agent = sessionAgentFor(desk.db, a, {
        assignmentId: t.assignment_id,
        at: t.started_at,
        cause: t.cause,
        session: a.session,
      });
      watch(desk, t.id, await runtime.send(agent, a.session, REMINDER));
      return true;
    } catch (error) {
      if (error instanceof SessionLive) {
        desk.db.run(
          "update turn set reminded_at = null, outcome = coalesce(outcome, 'default_wait') where id = ?",
          [t.id]
        );
        watchedIn(desk.db).delete(t.id);
        return true;
      }
      log("desk.runtime", {
        agent: a.id,
        ...errorOf(error),
        ok: false,
        what: "remind",
      });
    }
  }
  return false;
}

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
 * Ends the desk turns this process does not watch and whose runtime runs nothing now (one with no outcome left open
 * before the helper stopped is `endTurnsCutByRestart`'s, at its start): by its outcome when it set a wait or finished,
 * else failed and retried; one whose reminder waits for his app's hold (`isReminded`) is reminded. One still running (a session of his, or a killed turn's CLI not yet exited) is
 * left to the begin limit; a runtime that can't say now is looked at again at the next poll. A reminder that waits on an
 * agent stopped or ended since is dropped: its turn ends by its outcome (a wait or `finish` his app's session gave it,
 * else the default wait).
 */
export async function endLostTurns(desk: Desk) {
  const watching = watchedIn(desk.db);
  await Promise.all(
    desk.db
      .query<{ id: number }, []>(
        "select t.id from turn t join agent a on a.id = t.agent_id where t.ended_at is null and t.outcome is not null and a.status <> 'active'"
      )
      .all()
      .filter(({ id }) => !watching.has(id))
      .map(({ id }) => turnEnded(desk, id, { ok: true }))
  );
  await eachOpenTurn(desk, async (a, t, runtime) => {
    if (watching.has(t.id)) {
      return;
    }
    const state =
      t.session && runtime
        ? await runtime.state(t.session).catch(() => null)
        : "gone";
    if (state === "idle" || state === "gone") {
      await turnEnded(desk, t.id, { ok: !!t.outcome });
      // A reminder sent just now runs on: it is watched again.
      if (!watching.has(t.id)) {
        await stopOpenRun(desk, a.id, t);
      }
    }
  });
}

/**
 * At the desk helper's start, before its first tick, when it watches and runs nothing: closes every open turn with no
 * outcome (begun or not, whatever its agent's status) as `cut`. It ran under a helper that was stopped, so no run of this
 * process will end it. Not a failure: no retry backoff, nothing consumed or dropped, its assignment not closed; the wake it held is
 * due again by its own cause (`nextWakeOf`). A CLI of the old helper still exiting holds its session, so the next wake's
 * send is refused (`SessionLive`) and waits: nothing runs twice. A turn with an outcome (a wait set, a reminder held) is
 * `endLostTurns`'s.
 */
export function endTurnsCutByRestart(desk: Desk) {
  for (const t of desk.db
    .query<TurnRow, []>(
      "select * from turn where ended_at is null and outcome is null"
    )
    .all()) {
    desk.db.transaction(() => close(desk, t, "cut", undefined))();
  }
}

/**
 * Ends each desk turn launched and not begun within `BEGIN_WITHIN_MS` (`isBeginLate`): a hung launch (a door that never
 * connects, a stuck runtime). The turn is ended first (a first turn: its agent not started, its matter freed; a later
 * one failed, retried), then its run stopped, whose end then finds the turn closed.
 */
export async function endUnbegunTurns(desk: Desk) {
  const at = clock().getTime();
  await eachOpenTurn(desk, async (a, t, runtime) => {
    if (!(runtime && isBeginLate(t, at))) {
      return;
    }
    await turnEnded(desk, t.id, {
      ok: false,
      why: `it did not begin within ${BEGIN_WITHIN_MS / MIN} minutes`,
    });
    await stopOpenRun(desk, a.id, t);
  });
}

/**
 * What his Undo took back (an `answer-withdrawn` line, `undoAnswer`), stopped: each card still undone whose
 * `decision.answered` the desk queued and no turn ended on yet has that event removed (so a later answer of his queues
 * anew), and a turn launched on it that has not begun is stopped. Run by the desk's tick. Returns the cards it reached.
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
        await stopOpenRun(desk, s.agent_id, t);
      }
    }
    if (rows.length > 0) {
      reached.push(d.id);
      log("decision.withdrawn", { by: "undo", id: d.id });
    }
  }
  return reached;
}
