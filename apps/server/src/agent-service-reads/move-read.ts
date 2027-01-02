import type { Database } from "bun:sqlite";

import { agentDisplayTitleOf } from "../core/agent-role";
import { clock, DAY } from "../core/clock";
import { requestedWorkSince } from "../core/settings";
import { isWokenOnlyByHisWords } from "../records/registered-agent";
import { readAgentChoices, selectionLabelOf } from "./agent-choices";
import type { AgentRow, AssignmentRow, TurnRow } from "./agent-service-read";
import {
  agentChangeOf,
  agentOf,
  MAX_ACTIVE,
  openAssignmentsOf,
} from "./agent-service-read";
import { READS_THREAD } from "./t3-thread-class";

// A move's reads of the agent service's store (decision 78; its transitions are `agent-service/moves/agent-moves.ts`'s): its row, where it
// stands (`movePhaseOf`, worked out, never stored), its turns, the sentences the phone shows, and what the fold leaves.
// A part of host's agent service reads, as `agent-service-read.ts`'s.

/**
 * A move (decision 78, `agent-service/moves/agent-moves.ts`): his `hand_over` ask, the agent it moves from (a matter move) or switches
 * (a runtime switch), the matter's assignment (none: a switch), where to (a runtime, or the agent he named; a made
 * agent's id once committed), what a switch's rollback restores, when it was asked and committed, and why it failed
 * after apply (`MoveFailure`). Its phase is worked out when read (`movePhaseOf`).
 */
export interface MoveRow {
  agent_id: string;
  ask: string;
  asked_at: string;
  assignment_id: string | null;
  failed: MoveFailure | null;
  failed_at: string | null;
  from_link: string | null;
  from_model: string | null;
  from_options: string | null;
  from_runtime: string | null;
  from_session: string | null;
  moved_at: string | null;
  to_agent: string | null;
  to_runtime: string | null;
}

/** Why a move failed after apply: its first turn never began, his next switch replaced it before any, its holder was stopped, the matter closed, the agent he named ended, the runtime could not run, the agent service was full. */
export type MoveFailure =
  | "not_started"
  | "replaced"
  | "stopped"
  | "matter_closed"
  | "target_ended"
  | "target_blocked"
  | "agent_service_full";

/** An agent as he reads it: its name, its role's name, "Worker" for a standing worker, else its brief's first line. */
export const shortNameOf = (a: Pick<AgentRow, "brief" | "name" | "role">) =>
  agentDisplayTitleOf(a, 60);

/** An instance as he reads it: T3's name for it in the agent choices, else its program's, else its id (`selectionLabelOf`). */
export const runtimeWordOf = (runtime: string) =>
  selectionLabelOf({ instanceId: runtime }, readAgentChoices());

/** A move's sentences, the phone shows them verbatim: the agent service's refusals at apply and its failures after (`MoveFailure`). */
export const MOVE_REASONS = {
  agentEnded: (name: string) => `The ${name} agent has ended.`,
  already: (runtime: string) => `It is already on ${runtimeWordOf(runtime)}.`,
  blocked: (runtime: string) =>
    `${runtimeWordOf(runtime)} can’t run on your computer right now.`,
  closed: "The matter closed before it moved.",
  fixedSubject: (name: string) => `The ${name} agent takes no other matter.`,
  full: "Too many agents are at work.",
  noHolder: "No agent holds this matter.",
  notStarted: (to: string) => `${to} did not start.`,
  replaced: "It was switched again before it ran.",
  shape:
    "Name a matter with a runtime or an agent, or an agent with a runtime.",
  stopped: "The agent is stopped.",
  underWay: "A move is already under way.",
  withAgent: (name: string) => `It is already with the ${name} agent.`,
} as const;

/** The moves not over, oldest first: applied (its ask not refused), not failed, its first turn not begun. A move is serialized per agent and assignment, so they are few. */
export const unfinishedMoves = (db: Database) =>
  db
    .query<MoveRow, []>(
      "select m.* from move m join agent_change c on c.ask = m.ask where c.error is null and m.failed is null and not exists (select 1 from turn t where t.agent_id = coalesce(m.to_agent, m.agent_id) and t.move = m.ask and t.begun_at is not null) order by m.asked_at"
    )
    .all();

/** The unfinished move on open assignment `s` (its own, or its agent's switch), if one is: at most one (`MOVE_REASONS.underWay`). */
export const moveOn = (
  db: Database,
  s: Pick<AssignmentRow, "agent_id" | "id">
) =>
  unfinishedMoves(db).find((m) =>
    m.assignment_id !== null && m.assignment_id.length > 0
      ? m.assignment_id === s.id
      : m.agent_id === s.agent_id
  );

/** A move's newest turn after its commit (its holder's, on the matter or, for a switch, on any assignment), if written: a switch whose reopened session failed has a fresh one after it. */
export const moveLatestTurnOf = (db: Database, m: MoveRow) =>
  db
    .query<TurnRow, [string, string]>(
      `select * from turn t where agent_id = ? and move = ? and not exists (select 1 from session s where s.agent_id = t.agent_id and s.ref = t.session and s.why_ended = 'resume failed') order by id desc limit 1`
    )
    .get(m.to_agent ?? m.agent_id, m.ask) ?? null;

/** When move `m`'s first turn was launched, begun or not, if one was. */
export const firstMoveTurnStartOf = (db: Database, m: MoveRow) =>
  db
    .query<{ at: string | null }, [string, string]>(
      "select min(started_at) as at from turn where agent_id = ? and move = ?"
    )
    .get(m.to_agent ?? m.agent_id, m.ask)?.at ?? null;

/** The words of why move `m` failed after apply (`MoveFailure`). */
export function failureWordsOf(db: Database, m: MoveRow) {
  const to =
    m.to_agent !== null && m.to_agent.length > 0
      ? agentOf(db, m.to_agent)
      : null;
  const toName = to ? `The ${shortNameOf(to)} agent` : "The new agent";
  switch (m.failed) {
    case "not_started":
      return MOVE_REASONS.notStarted(
        m.to_runtime !== null && m.to_runtime.length > 0
          ? runtimeWordOf(m.to_runtime)
          : toName
      );
    case "replaced":
      return MOVE_REASONS.replaced;
    case "stopped":
      return MOVE_REASONS.stopped;
    case "matter_closed":
      return MOVE_REASONS.closed;
    case "target_ended":
      return MOVE_REASONS.agentEnded(to ? shortNameOf(to) : "other");
    case "target_blocked":
      return MOVE_REASONS.blocked(m.to_runtime ?? "");
    case "agent_service_full":
    case null:
    default:
      return MOVE_REASONS.full;
  }
}

/**
 * Where move `m` stands, worked out from its row, its ask's `agent_change` and its turns: `failed` (refused at apply, or
 * failed after, with its sentence), `done` (its first turn began), or `starting` (under way: committed or about to be);
 * with when it ended, for a read that shows it an hour after.
 */
export function movePhaseOf(db: Database, m: MoveRow) {
  const refused = agentChangeOf(db, m.ask);
  if (
    refused?.error !== undefined &&
    refused.error !== null &&
    refused.error.length > 0
  ) {
    return {
      at: refused.applied_at,
      phase: "failed" as const,
      reason: refused.error,
    };
  }
  if (m.failed !== null) {
    return {
      at: m.failed_at,
      phase: "failed" as const,
      reason: failureWordsOf(db, m),
    };
  }
  const latest = moveLatestTurnOf(db, m);
  if (
    latest?.begun_at !== undefined &&
    latest.begun_at !== null &&
    latest.begun_at.length > 0
  ) {
    return { at: latest.begun_at, phase: "done" as const };
  }
  // Before its commit too: what it moves goes once a turn running on it ends (`agent-moves.ts`).
  return { at: null, phase: "starting" as const };
}

/** The newest move on assignment `id` (a matter move), or of agent `agent` (a runtime switch). */
export const latestMoveOf = (
  db: Database,
  on: { agent: string } | { assignment: string }
) =>
  "assignment" in on
    ? db
        .query<MoveRow, [string]>(
          "select * from move where assignment_id = ? order by asked_at desc, rowid desc limit 1"
        )
        .get(on.assignment)
    : db
        .query<MoveRow, [string]>(
          "select * from move where agent_id = ? and assignment_id is null order by asked_at desc, rowid desc limit 1"
        )
        .get(on.agent);

/**
 * Since when the agent service itself could run agent `id`'s first turn after move `m`: from its commit or, when later, from when
 * its oldest open assignment opened. Null while it can't: the main session (his words alone start it) or an agent with
 * nothing open, which starts only on his words or an event, however late, that turn carrying the move.
 */
export function startableSinceOf(db: Database, id: string, m: MoveRow) {
  const a = agentOf(db, id);
  // In requests-only mode a switch may have no runnable work for days. The first
  // actual attempt starts its timeout, even when the agent holds overdue waits.
  if (m.assignment_id === null && requestedWorkSince() !== undefined) {
    const first = moveLatestTurnOf(db, m);
    return first && Date.parse(first.started_at);
  }
  const opened = openAssignmentsOf(db, id).map((s) => Date.parse(s.opened_at));
  return a && !isWokenOnlyByHisWords(a.role) && opened.length
    ? Math.max(Date.parse(m.moved_at ?? ""), Math.min(...opened))
    : null;
}

/** Whether committed switch `x` of agent `id` still waits for a first turn the agent service can't run (`startableSinceOf`), no turn claimed on it: his next switch replaces it. */
export const isWaitingSwitch = (db: Database, x: MoveRow, id: string) =>
  x.assignment_id === null &&
  x.to_agent === null &&
  x.agent_id === id &&
  x.moved_at !== null &&
  startableSinceOf(db, id, x) === null &&
  !moveLatestTurnOf(db, x);

/** How long a session a runtime switch parked may be reopened by a switch back: past it, its context has gone stale. */
export const PARKED_FOR = DAY;

/** A session a runtime switch parked (`why_ended` `'runtime'`), with the model and options it ran on (null: its setting's). */
export interface ParkedSession {
  link: string;
  model: string | null;
  options: string | null;
  ref: string;
}

/**
 * The session of `agentId` on `runtime` a switch parked most recently, within `PARKED_FOR` of its end, with the model
 * and options it ran on (the parking move's `from_model`/`from_options`), if any: reopened by a switch back as it was.
 */
export const parkedSessionOf = (
  db: Database,
  agentId: string,
  runtime: string
) =>
  db
    .query<ParkedSession, [string, string, string, string]>(
      `select s.ref, s.link,
        (select m.from_model from move m where m.agent_id = s.agent_id and m.from_runtime = s.runtime and m.moved_at is not null order by (m.from_session = s.ref) desc, m.moved_at desc limit 1) as model,
        (select m.from_options from move m where m.agent_id = s.agent_id and m.from_runtime = s.runtime and m.moved_at is not null order by (m.from_session = s.ref) desc, m.moved_at desc limit 1) as options
      from session s where s.agent_id = ? and s.runtime = ? and s.why_ended = 'runtime' and s.is_reads = 0 and s.ref not like ? and s.ended_at >= ?
      order by s.ended_at desc, s.rowid desc limit 1`
    )
    .get(
      agentId,
      runtime,
      `${READS_THREAD}%`,
      new Date(clock().getTime() - PARKED_FOR).toISOString()
    ) ?? null;

/** How open assignment `s`'s holder got it, when by his move (not failed): the agent it came from, and when it moved. */
export const movedInOf = (
  db: Database,
  s: Pick<AssignmentRow, "agent_id" | "id">
) => {
  const m = db
    .query<{ agent_id: string; moved_at: string }, [string, string]>(
      "select agent_id, moved_at from move where assignment_id = ? and to_agent = ? and moved_at is not null and failed is null order by moved_at desc limit 1"
    )
    .get(s.id, s.agent_id);
  const from = m && agentOf(db, m.agent_id);
  return m && from ? { at: m.moved_at, from } : null;
};

/** The assignments a matter move holds with their new agent (not failed): the fold leaves them (his answer 3 of decision 78). */
export const pinnedAssignmentsOf = (db: Database) =>
  new Set(
    db
      .query<{ id: string }, []>(
        "select m.assignment_id as id from move m join agent_change c on c.ask = m.ask where c.error is null and m.failed is null and m.assignment_id is not null"
      )
      .all()
      .map((r) => r.id)
  );

/** Why each runtime could not run at the agent service's last look (`runtime_block`, null: it ran), by name; none it never looked at. */
export const runtimeBlocksOf = (db: Database): Record<string, string | null> =>
  Object.fromEntries(
    db
      .query<{ runtime: string; why: string | null }, []>(
        "select runtime, why from runtime_block"
      )
      .all()
      .map((r) => [r.runtime, r.why])
  );

/** Live execution status for a matter derived directly from `assignment`, `agent`, and `turn` (no `matter_work` table). */
export type MatterWorkLease = "idle" | "parked" | "running";

/** One matter's derived live execution state. */
export interface MatterWorkRow {
  agent_id: string;
  last_result: string | null;
  last_turn_at: string | null;
  lease: MatterWorkLease;
  matter_id: string;
  session: string | null;
}

interface DerivedMatterRow {
  agent_id: string;
  agent_status: string;
  has_open_turn: number;
  last_result: string | null;
  last_turn_at: string | null;
  matter_id: string;
  session: string | null;
}

const leaseOfRow = (row: DerivedMatterRow): MatterWorkRow["lease"] => {
  if (row.agent_status === "stopped") {
    return "parked";
  }
  return row.has_open_turn > 0 ? "running" : "idle";
};

const toMatterWorkRow = (row: DerivedMatterRow): MatterWorkRow => ({
  agent_id: row.agent_id,
  last_result: row.last_result,
  last_turn_at: row.last_turn_at,
  lease: leaseOfRow(row),
  matter_id: row.matter_id,
  session: row.session,
});

/** Matter `matterId`'s live execution state derived from open assignments and turns, or null when unallocated. */
export const matterWorkOf = (
  db: Database,
  matterId: string
): MatterWorkRow | null => {
  const row = db
    .query<DerivedMatterRow, [string]>(
      `select s.matter_id, s.agent_id, a.session, a.status as agent_status,
        exists(select 1 from turn t where t.assignment_id = s.id and t.ended_at is null) as has_open_turn,
        (select t.outcome from turn t where t.assignment_id in (select id from assignment where matter_id = s.matter_id) and t.ended_at is not null order by t.id desc limit 1) as last_result,
        (select t.ended_at from turn t where t.assignment_id in (select id from assignment where matter_id = s.matter_id) and t.ended_at is not null order by t.id desc limit 1) as last_turn_at
       from assignment s join agent a on a.id = s.agent_id
       where s.matter_id = ? and s.closed_at is null and a.status in ('active', 'stopped')
       order by (a.status = 'active') desc, s.opened_at, s.rowid limit 1`
    )
    .get(matterId);
  return row ? toMatterWorkRow(row) : null;
};

/** Every live matter execution state (active agents with open matter assignments, bounded by `MAX_ACTIVE`). */
export const liveMatterWorks = (db: Database): MatterWorkRow[] =>
  db
    .query<DerivedMatterRow, [number]>(
      `select s.matter_id, s.agent_id, a.session, a.status as agent_status,
        exists(select 1 from turn t where t.assignment_id = s.id and t.ended_at is null) as has_open_turn,
        (select t.outcome from turn t where t.assignment_id in (select id from assignment where matter_id = s.matter_id) and t.ended_at is not null order by t.id desc limit 1) as last_result,
        (select t.ended_at from turn t where t.assignment_id in (select id from assignment where matter_id = s.matter_id) and t.ended_at is not null order by t.id desc limit 1) as last_turn_at
       from assignment s join agent a on a.id = s.agent_id
       where s.matter_id is not null and s.closed_at is null and a.status = 'active'
       order by s.rowid limit ?`
    )
    .all(MAX_ACTIVE)
    .map(toMatterWorkRow);

/** The active agent holding an open execution claim on `matterId`, or null. */
export const holderOfMatter = (db: Database, matterId: string) =>
  db
    .query<{ id: string }, [string]>(
      "select a.id from assignment s join agent a on a.id = s.agent_id where s.matter_id = ? and s.closed_at is null and a.status = 'active' limit 1"
    )
    .get(matterId)?.id ?? null;
