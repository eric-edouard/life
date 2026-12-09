import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  type AgentRow,
  type AssignmentRow,
  agentOf,
  anchorsOf,
  assignmentOf,
  currentAssignmentOf,
  isFull,
  openAssignmentOfMatter,
  openAssignmentsOf,
  openTurn,
} from "../../desk-store/desk-read";
import {
  MOVE_REASONS,
  type MoveFailure,
  type MoveRow,
  moveLatestTurnOf,
  type ParkedSession,
  parkedSessionOf,
  runtimeBlocksOf,
  shortNameOf,
  unfinishedMoves,
} from "../../desk-store/move-read";
import { agentQuestionsNow } from "../../memory/decisions/agent-questions";
import { oneMatter } from "../../memory/matters/matter-list";
import { isAwaitingHisWord } from "../../memory/matters/matter-steps";
import { readMatterBook } from "../../memory/matters/matters";
import { readPeople } from "../../memory/who";
import { dayNow } from "../../memory/zones";
import {
  type AgentChange,
  hasFixedSubject,
  isWokenOnlyByHisWords,
} from "../../records/registered-agent";
import { fenceOpenTurn } from "../agent-turns/recover-agent-turns";
import { insertAgent } from "../assignments/assignment-writes";
import {
  isSessionDone,
  returnFromFallbacks,
  setRuntime,
  switchRuntime,
} from "../runtimes/runtime-fallback";
import { type Desk, endWhenIdle, moveAssignment } from "../store/desk-writes";
import { movedBriefOf } from "./moved-lines";

// A move (decision 78, his `hand_over`): a matter's assignment to a new agent on another runtime or to the agent he
// names (a matter move), or a whole agent to another runtime (a runtime switch). Every transition is here: apply, the
// commit (once a turn running on what moves ends), the new holder's first turn told the move's delta, done, the rollback. Its phase is read, never stored (`movePhaseOf`). The holder
// changes only in a transaction (`moveAssignment`), so nothing is ever half-moved.

/** How long a turn running on what moves may go on, from his ask: then it is fenced and the move commits. */
const RUNNING_WITHIN = 10 * MIN;
/** How long the new holder's first turn may take to begin, from the commit: then the move rolls back. */
const STARTING_WITHIN = 30 * MIN;

const now = () => clock().toISOString();

/** What a move reads before apply's transaction: why its target runtime can't run now (`Runtime.block`). */
export interface HandOverFacts {
  blocked?: string;
  /** The matter its `steps` find (his `matter`, else the finder's), read before the transaction. */
  matter?: string;
}

/** Why his move is refused, from the desk's facts (its sentence, `MOVE_REASONS`); null when it may go. */
function refusalOf(
  desk: Desk,
  m: Pick<MoveRow, "assignment_id" | "to_agent" | "to_runtime">,
  from: AgentRow,
  facts: HandOverFacts
) {
  const { db } = desk;
  const busy = unfinishedMoves(db).some(
    (x) =>
      !isWaitingSwitch(desk, x, from.id) &&
      ((m.assignment_id && x.assignment_id === m.assignment_id) ||
        [x.agent_id, x.to_agent].some(
          (id) => id && (id === from.id || id === m.to_agent)
        ))
  );
  if (busy) {
    return MOVE_REASONS.underWay;
  }
  return m.to_agent
    ? toAgentRefusalOf(agentOf(db, m.to_agent), from)
    : toRuntimeRefusalOf(desk, m, from, facts);
}

/** Why a matter can't move to the agent he named (`to`): stopped, gone, one that takes no other subject (`hasFixedSubject`), or the one holding it. */
function toAgentRefusalOf(to: AgentRow | null, from: AgentRow) {
  if (to?.status === "stopped") {
    return MOVE_REASONS.stopped;
  }
  if (to?.status !== "active") {
    return MOVE_REASONS.agentEnded(to ? shortNameOf(to) : "other");
  }
  if (hasFixedSubject(to.role)) {
    return MOVE_REASONS.fixedSubject(shortNameOf(to));
  }
  return to.id === from.id ? MOVE_REASONS.withAgent(shortNameOf(to)) : null;
}

/** Why a matter or an agent can't move to runtime `m.to_runtime`: not the desk's, already on it, blocked; a switch of an agent not active; a new agent past the desk's cap. */
function toRuntimeRefusalOf(
  desk: Desk,
  m: Pick<MoveRow, "assignment_id" | "to_runtime">,
  from: AgentRow,
  facts: HandOverFacts
) {
  const runtime = m.to_runtime ?? "";
  if (!desk.runtimes[runtime]) {
    return `name a runtime: ${Object.keys(desk.runtimes).join(", ")}`;
  }
  if (runtime === from.runtime) {
    return MOVE_REASONS.already(runtime);
  }
  if (facts.blocked) {
    return MOVE_REASONS.blocked(runtime);
  }
  if (!m.assignment_id && from.status !== "active") {
    return from.status === "stopped"
      ? MOVE_REASONS.stopped
      : MOVE_REASONS.agentEnded(shortNameOf(from));
  }
  // A matter move to a runtime makes an agent; a switch takes no place.
  return m.assignment_id && isFull(desk.db) ? MOVE_REASONS.full : null;
}

/** What his `hand_over` moves: a matter's assignment (`steps` with a `runtime` or an `agent`), none for a switch (`agent` with a `runtime`), or why not. */
function movedAssignmentOf(
  db: Desk["db"],
  c: AgentChange,
  facts: HandOverFacts
): { error: string } | { assignment: AssignmentRow | null } {
  const isMatter = Boolean(c.steps) && Boolean(c.runtime) !== Boolean(c.agent);
  const isSwitch = !c.steps && Boolean(c.agent && c.runtime);
  if (!(isMatter || isSwitch)) {
    return { error: MOVE_REASONS.shape };
  }
  if (!c.steps) {
    return { assignment: null };
  }
  const assignment = facts.matter
    ? openAssignmentOfMatter(db, facts.matter)
    : null;
  return assignment ? { assignment } : { error: MOVE_REASONS.noHolder };
}

/**
 * Applies his `hand_over` (`ask`), in apply's transaction: a matter's `steps` to a `runtime` or to the `agent` he names,
 * or an `agent` to a `runtime`. The move's row is written whether or not it is refused (reads find it by its matter or
 * agent); a refusal is the ask's `agent_change` error, as every ask's. The agent it moves from, or why not.
 */
export function applyHandOver(
  desk: Desk,
  ask: string,
  c: AgentChange,
  facts: HandOverFacts
): { error: string } | { id: string } {
  const { db } = desk;
  const found = movedAssignmentOf(db, c, facts);
  if ("error" in found) {
    return found;
  }
  const s = found.assignment;
  const from = agentOf(db, s?.agent_id ?? c.agent ?? "");
  if (!from) {
    return { error: `no registered agent ${c.agent ?? "named"}` };
  }
  const m = {
    assignment_id: s?.id ?? null,
    to_agent: s && c.agent ? c.agent : null,
    to_runtime: c.runtime ?? null,
  };
  db.run(
    "insert into move (ask, agent_id, assignment_id, to_agent, to_runtime, asked_at) values (?, ?, ?, ?, ?, ?)",
    [ask, from.id, m.assignment_id, m.to_agent, m.to_runtime, now()]
  );
  const refused = refusalOf(desk, m, from, facts);
  if (refused) {
    return { error: refused };
  }
  for (const x of unfinishedMoves(db)) {
    if (x.ask !== ask && isWaitingSwitch(desk, x, from.id)) {
      fail(db, x, "replaced");
    }
  }
  return { id: from.id };
}

/** Assignment `id` due now, with why: its holder's next turn starts at the next wake. */
const dueNow = (db: Desk["db"], id: string, reason: string) =>
  db.run(
    "update assignment set wait_until = ?, wait_reason = ?, wait_is_default = 0 where id = ?",
    [now(), reason, id]
  );

/** Move `m` failed before its commit, or rolled back: why (`MoveFailure`). */
function fail(db: Desk["db"], m: MoveRow, failure: MoveFailure) {
  db.run("update move set failed = ?, failed_at = ? where ask = ?", [
    failure,
    now(),
    m.ask,
  ]);
  log("desk.move", { ask: m.ask, failure, ok: false });
}

/** A matter move's commit: the agent he named, or a new one on its runtime in the old agent's folder, named after the matter (`name`); the matter's assignment moved to it and due now. */
function commitMatterMove(
  desk: Desk,
  m: MoveRow,
  from: AgentRow,
  name: string
) {
  const { db } = desk;
  if (m.to_agent && agentOf(db, m.to_agent)?.status !== "active") {
    return fail(db, m, "target_ended");
  }
  if (!m.to_agent && isFull(db)) {
    return fail(db, m, "desk_full");
  }
  if (!m.to_agent && runtimeBlocksOf(db)[m.to_runtime ?? ""]) {
    return fail(db, m, "target_blocked");
  }
  const decisions = agentQuestionsNow();
  db.transaction(() => {
    const to =
      m.to_agent ??
      insertAgent(db, {
        brief: movedBriefOf(shortNameOf(from), name),
        folder: from.folder,
        name,
        runtime: m.to_runtime ?? "",
      }).id;
    moveAssignment(db, m.assignment_id ?? "", to, decisions);
    dueNow(db, m.assignment_id ?? "", "moved to you");
    db.run("update move set moved_at = ?, to_agent = ? where ask = ?", [
      now(),
      to,
      m.ask,
    ]);
  })();
}

/** A runtime switch's commit (true once committed): what a rollback restores kept, its runtime set, its model and effort cleared, its session reused from a verified idle prior session (`reusable`) or cleared for a fresh packet, its current assignment due now. */
function commitSwitch(
  desk: Desk,
  m: MoveRow,
  a: AgentRow,
  reusable: ParkedSession | null
) {
  const { db } = desk;
  const toRuntime = m.to_runtime ?? a.runtime;
  if (runtimeBlocksOf(db)[m.to_runtime ?? ""]) {
    fail(db, m, "target_blocked");
    return false;
  }
  db.transaction(() => {
    db.run(
      "update move set from_runtime = ?, from_model = ?, from_effort = ?, from_session = ?, from_link = ?, moved_at = ? where ask = ?",
      [a.runtime, a.model, a.effort, a.session, a.link, now(), m.ask]
    );
    switchRuntime(db, a.id, toRuntime, reusable);
    db.run("update matter_work set session = ? where agent_id = ?", [
      reusable?.ref ?? null,
      a.id,
    ]);
    dueNow(db, currentAssignmentOf(db, a.id)?.id ?? "", "its runtime changed");
  })();
  return true;
}

/** The matter's name, for its new agent: direct `matter_id` lookup first, else legacy anchors. */
async function matterNameOf(db: Desk["db"], assignment: string) {
  const matterId = assignmentOf(db, assignment)?.matter_id ?? undefined;
  const steps = anchorsOf(db, assignment);
  const book = (await readMatterBook(await readPeople(), dayNow())).filter(
    isAwaitingHisWord
  );
  const direct = matterId ? book.find((v) => v.id === matterId) : undefined;
  return (
    direct?.name ??
    (await oneMatter(steps, { book, prefer: matterId }))?.name ??
    matterId ??
    steps[0] ??
    "moved matter"
  );
}

/**
 * Move `m` before its commit: once no turn of the old agent runs on what moves, or it can't take one (not active), or
 * `RUNNING_WITHIN` passed, the turn still running on it is fenced, then the commit. A matter that closed meanwhile fails
 * the move; nothing moved.
 */
async function advanceCommit(desk: Desk, m: MoveRow) {
  const { db } = desk;
  if (m.assignment_id && assignmentOf(db, m.assignment_id)?.closed_at) {
    return fail(db, m, "matter_closed");
  }
  const a = agentOf(db, m.agent_id);
  if (!a) {
    return;
  }
  const t = openTurn(db, a.id);
  const isRunning =
    t && (!m.assignment_id || t.assignment_id === m.assignment_id);
  const isLate = clock().getTime() - Date.parse(m.asked_at) > RUNNING_WITHIN;
  if (isRunning && a.status === "active" && !isLate) {
    return;
  }
  await fenceOpenTurn(
    desk,
    a.id,
    (id) => !m.assignment_id || id === m.assignment_id,
    "the move went on without it"
  );
  if (m.assignment_id) {
    return commitMatterMove(
      desk,
      m,
      a,
      await matterNameOf(db, m.assignment_id)
    );
  }
  // A switch keeps its agent's id and door: its old session must be seen stopped first.
  if (await isSessionDone(desk, a)) {
    const toRuntime = m.to_runtime ?? a.runtime;
    const prior = runtimeBlocksOf(db)[m.to_runtime ?? ""]
      ? null
      : parkedSessionOf(db, a.id, toRuntime);
    const reusable =
      prior &&
      (await desk.runtimes[toRuntime]?.state(prior.ref).catch(() => null)) ===
        "idle"
        ? prior
        : null;
    if (commitSwitch(desk, m, a, reusable) && a.session) {
      // The old runtime's kept process for that session would idle on for its keep-warm time: closed now.
      await desk.runtimes[a.runtime]?.stop(a.session).catch((e) =>
        log("desk.move", {
          ask: m.ask,
          ...errorOf(e),
          ok: false,
          what: "close",
        })
      );
    }
  }
}

/** Moves `m` back, in one transaction: the matter to its old holder (an agent made for the move ended), or the agent's old runtime, model, effort and session; due now for the old holder. */
function rollback(desk: Desk, m: MoveRow, failure: MoveFailure) {
  const { db } = desk;
  const decisions = agentQuestionsNow();
  db.transaction(() => {
    if (m.assignment_id) {
      moveAssignment(db, m.assignment_id, m.agent_id, decisions);
      dueNow(db, m.assignment_id, "his move did not go");
      if (m.to_runtime && m.to_agent) {
        endWhenIdle(db, m.to_agent, "ended", "its move did not start");
      }
    } else {
      db.run(
        "update agent set runtime = ?, model = ?, effort = ?, session = ?, link = ? where id = ?",
        [
          m.from_runtime,
          m.from_model,
          m.from_effort,
          m.from_session,
          m.from_link,
          m.agent_id,
        ]
      );
      db.run("update matter_work set session = ? where agent_id = ?", [
        m.from_session,
        m.agent_id,
      ]);
      db.run(
        "update session set ended_at = ?, why_ended = case when started_at < ? or exists (select 1 from turn where agent_id = session.agent_id and session = session.ref and (move is null or move <> ?)) then 'runtime' else 'rolled back' end where agent_id = ? and ended_at is null",
        [now(), m.moved_at, m.ask, m.agent_id]
      );
      db.run(
        "update session set ended_at = null, why_ended = null where agent_id = ? and runtime = ? and ref = ? and why_ended = 'runtime'",
        [m.agent_id, m.from_runtime, m.from_session]
      );
      dueNow(
        db,
        currentAssignmentOf(db, m.agent_id)?.id ?? "",
        "his move did not go"
      );
    }
    fail(db, m, failure);
  })();
}

/**
 * Switch `m`'s reopened parked session `a.session` whose turn ended unbegun (it died between the look and the launch, or
 * its runtime can't resume it): ended `resume failed` once seen stopped, the agent's next turn on the move starts a fresh
 * session on the runtime's default; only a fresh one failing rolls the switch back.
 */
async function startFresh(desk: Desk, m: MoveRow, a: AgentRow) {
  const { db } = desk;
  if (!(await isSessionDone(desk, a))) {
    return;
  }
  db.transaction(() => {
    db.run(
      "update session set ended_at = ?, why_ended = 'resume failed' where agent_id = ? and ref = ? and ended_at is null",
      [now(), a.id, a.session]
    );
    setRuntime(db, a.id, a.runtime);
    db.run("update matter_work set session = null where agent_id = ?", [a.id]);
    dueNow(db, currentAssignmentOf(db, a.id)?.id ?? "", "its runtime changed");
  })();
  log("desk.move", { ask: m.ask, ok: false, what: "resume" });
}

/** Whether switch `m` reopened agent `a`'s parked session `ref` (it started before the commit; a fresh one after). */
const isReopenedBy = (
  db: Desk["db"],
  m: MoveRow,
  a: AgentRow,
  ref: string | null
) =>
  ref !== null &&
  a.session === ref &&
  db
    .query<{ ok: number }, [string, string, string, string]>(
      "select 1 as ok from session where agent_id = ? and runtime = ? and ref = ? and started_at < ?"
    )
    .get(a.id, a.runtime, ref, m.moved_at ?? "") !== null;

/**
 * Since when the desk itself could run agent `id`'s first turn after move `m`: from its commit or, when later, from when
 * its oldest open assignment opened. Null while it can't: the main session (his words alone start it) or an agent with
 * nothing open, which starts only on his words or an event, however late, that turn carrying the move.
 */
function startableSinceOf(desk: Desk, id: string, m: MoveRow) {
  const a = agentOf(desk.db, id);
  const opened = openAssignmentsOf(desk.db, id).map((s) =>
    Date.parse(s.opened_at)
  );
  return a && !isWokenOnlyByHisWords(a.role) && opened.length
    ? Math.max(Date.parse(m.moved_at ?? ""), Math.min(...opened))
    : null;
}

/** Whether committed switch `x` of agent `id` still waits for a first turn the desk can't run (`startableSinceOf`), no turn claimed on it: his next switch replaces it. */
function isWaitingSwitch(desk: Desk, x: MoveRow, id: string) {
  return (
    !(x.assignment_id || x.to_agent) &&
    x.agent_id === id &&
    x.moved_at !== null &&
    startableSinceOf(desk, id, x) === null &&
    !moveLatestTurnOf(desk.db, x)
  );
}

/**
 * The starting phase of committed move `m`: its first turn ended without beginning, its holder stopped, or none began
 * within `STARTING_WITHIN` of when the desk could run it (`startableSinceOf`) rolls it back (the turn fenced first). One that began is done (`unfinishedMoves` leaves it).
 */
async function advanceStarting(desk: Desk, m: MoveRow) {
  const { db } = desk;
  const holder = m.to_agent ?? m.agent_id;
  const latest = moveLatestTurnOf(db, m);
  const switched = m.assignment_id ? null : agentOf(db, holder);
  if (
    latest?.ended_at &&
    switched?.status === "active" &&
    isReopenedBy(db, m, switched, latest.session)
  ) {
    return await startFresh(desk, m, switched);
  }
  const since = startableSinceOf(desk, holder, m);
  const isLate = since !== null && clock().getTime() - since > STARTING_WITHIN;
  let failure: MoveFailure | null = null;
  if (latest?.ended_at) {
    failure = "not_started";
  } else if (agentOf(db, holder)?.status !== "active") {
    failure = "stopped";
  } else if (isLate) {
    failure = "not_started";
  }
  if (!failure) {
    return;
  }
  await fenceOpenTurn(
    desk,
    holder,
    (id) => !m.assignment_id || id === m.assignment_id,
    "its move rolled back"
  );
  // A switch's new session is stopped (again each tick) until seen stopped: only then does the old one take its door back.
  if (switched?.session) {
    await desk.runtimes[switched.runtime]
      ?.stop(switched.session)
      .catch((e: Error) =>
        log("desk.move", { ask: m.ask, ...errorOf(e), ok: false, what: "stop" })
      );
    if (!(await isSessionDone(desk, switched))) {
      return;
    }
  }
  rollback(desk, m, failure);
}

/** Ends each old holder (active or stopped) a done matter move left holding nothing (his answer 3: the matter stays with its new agent), "moved to the <name> agent", once no move of its is under way. */
function endLeftHolders({ db }: Desk) {
  const busy = new Set(
    unfinishedMoves(db).flatMap((m) => [m.agent_id, m.to_agent ?? ""])
  );
  const left = db
    .query<{ agent_id: string; to_agent: string }, []>(
      "select m.agent_id, m.to_agent from move m join agent a on a.id = m.agent_id where a.status in ('active', 'stopped') and m.assignment_id is not null and m.moved_at is not null and m.failed is null and not exists (select 1 from assignment s where s.agent_id = a.id and s.closed_at is null)"
    )
    .all();
  for (const { agent_id, to_agent } of left) {
    if (!busy.has(agent_id)) {
      const to = agentOf(db, to_agent);
      endWhenIdle(
        db,
        agent_id,
        "ended",
        `moved to the ${to ? shortNameOf(to) : "new"} agent`
      );
    }
  }
}

/** Each tick, after his asks and before the turns due: every unfinished move one step on, in the order he asked; then the old holders a done move left idle are ended, and the agents on pi by the fallback go home when it runs (`returnFromFallbacks`). */
export async function advanceMoves(desk: Desk) {
  for (const m of unfinishedMoves(desk.db)) {
    // biome-ignore lint/performance/noAwaitInLoops: one move at a time, in his order
    await (m.moved_at ? advanceStarting(desk, m) : advanceCommit(desk, m));
  }
  endLeftHolders(desk);
  await returnFromFallbacks(desk);
}

/** Writes why each runtime can't run now (`Runtime.block`, null: it can), once a poll: the host's reads offer a move only to one that runs. */
export async function writeRuntimeBlocks(desk: Desk) {
  const blocks = await Promise.all(
    Object.entries(desk.runtimes).map(
      async ([runtime, r]) =>
        [
          runtime,
          (await r.block().catch((e: Error) => e.message)) ?? null,
        ] as const
    )
  );
  for (const [runtime, why] of blocks) {
    desk.db.run(
      "insert into runtime_block (runtime, why, checked_at) values (?, ?, ?) on conflict (runtime) do update set why = excluded.why, checked_at = excluded.checked_at",
      [runtime, why, now()]
    );
  }
}
