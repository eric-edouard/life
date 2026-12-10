import type { Database } from "bun:sqlite";
import type { AgentRole } from "../../core/names";
import { currentAssignmentOf, DESK_RUN } from "../../desk-store/desk-read";
import type {
  MoveFailure,
  MoveRow,
  ParkedSession,
} from "../../desk-store/move-read";
import type { OpenedBy } from "../../records/registered-agent";
import {
  forgetShownSteps,
  markAssignmentDueNow,
  parkAgentMatterWork,
  unparkAgentMatterWork,
} from "./desk-writes";

// Store write transitions for `agent`, `assignment` creation/repoint, `anchor`, `session` switches/rollbacks,
// `move`, `agent_change`, `runtime_block`, `runtime_fallback`, `role_runtime_seen`, and `quiet_line` clear.
// Store functions never open their own `db.transaction(...)`; callers own transaction boundaries.

/** Inserts a new active agent row. */
export const insertAgentRow = (
  db: Database,
  a: {
    brief: string;
    createdAt: string;
    effort: string | null;
    folder: string;
    id: string;
    model: string | null;
    name: string | null;
    role: AgentRole | null;
    runtime: string;
  }
) =>
  db.run(
    "insert into agent (id, brief, runtime, folder, model, effort, name, role, status, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)",
    [
      a.id,
      a.brief,
      a.runtime,
      a.folder,
      a.model,
      a.effort,
      a.name,
      a.role,
      a.createdAt,
    ]
  );

/** Inserts an open assignment row and, when anchored on an intention, its `anchor` row. */
export function insertAssignmentRow(
  db: Database,
  s: {
    agentId: string;
    id: string;
    intention?: string;
    matter: string | null;
    notesPath: string;
    openedAt: string;
    openedBy: OpenedBy;
    said: string | null;
    waitReason: string;
  }
) {
  db.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, said, wait_until, wait_reason, notes_path, matter_id) values (?1, ?2, ?3, ?4, ?5, ?3, ?8, ?6, ?7)",
    [
      s.id,
      s.agentId,
      s.openedAt,
      s.openedBy,
      s.said,
      s.notesPath,
      s.matter,
      s.waitReason,
    ]
  );
  if (!s.matter && s.intention) {
    db.run(
      "insert into anchor (assignment_id, step, added_at) values (?, ?, ?)",
      [s.id, s.intention, s.openedAt]
    );
  }
}

/** Re-points `assignmentId` to `matterId` and drops any old `anchor` rows. */
export function repointAssignmentToMatter(
  db: Database,
  assignmentId: string,
  matterId: string
) {
  db.run("update assignment set matter_id = ? where id = ?", [
    matterId,
    assignmentId,
  ]);
  db.run("delete from anchor where assignment_id = ?", [assignmentId]);
}

/** Updates `agent`'s runtime, model, effort, session, and link together with `matter_work.session`. */
export function setAgentRuntimeRow(
  db: Database,
  id: string,
  runtime: string,
  target?: {
    effort?: string | null;
    link?: string | null;
    model?: string | null;
    ref?: string | null;
  } | null
) {
  const sessionRef = target?.ref ?? null;
  db.run(
    "update agent set runtime = ?, model = ?, effort = ?, session = ?, link = ? where id = ?",
    [
      runtime,
      target?.model ?? null,
      target?.effort ?? null,
      sessionRef,
      target?.link ?? null,
      id,
    ]
  );
  db.run("update matter_work set session = ? where agent_id = ?", [
    sessionRef,
    id,
  ]);
}

/**
 * Canonical agent session switch: updates `agent` and `matter_work.session` together, parks the current open
 * `session` row (`parkedAs`), optionally reopens a verified `reusable` parked session, forgets shown steps on all
 * assignments of `agentId`, and clears any `runtime_fallback` row.
 */
export function switchAgentSession(
  db: Database,
  s: {
    agentId: string;
    at: string;
    effort?: string | null;
    model?: string | null;
    parkedAs: "fallback" | "runtime";
    reusable: ParkedSession | null;
    runtime: string;
  }
) {
  setAgentRuntimeRow(
    db,
    s.agentId,
    s.runtime,
    s.reusable ?? { effort: s.effort ?? null, model: s.model ?? null }
  );
  db.run(
    "update session set ended_at = ?, why_ended = ? where agent_id = ? and ended_at is null",
    [s.at, s.parkedAs, s.agentId]
  );
  if (s.reusable) {
    db.run(
      "update session set ended_at = null, why_ended = null where agent_id = ? and ref = ? and runtime = ? and why_ended in ('runtime', 'fallback')",
      [s.agentId, s.reusable.ref, s.runtime]
    );
  }
  for (const row of db
    .query<{ id: string }, [string]>(
      "select id from assignment where agent_id = ?"
    )
    .all(s.agentId)) {
    forgetShownSteps(db, row.id);
  }
  db.run("delete from runtime_fallback where agent_id = ?", [s.agentId]);
}

/** Rolls back a runtime-switch move: restores `agent`, `matter_work.session`, `session` rows, and marks current assignment due now. */
export function rollbackRuntimeMoveRows(
  db: Database,
  m: MoveRow,
  at: string,
  reason: string
) {
  setAgentRuntimeRow(db, m.agent_id, m.from_runtime ?? "", {
    effort: m.from_effort,
    link: m.from_link,
    model: m.from_model,
    ref: m.from_session,
  });
  db.run(
    `update session set ended_at = ?, why_ended = case when started_at < ? or exists (select 1 from turn where agent_id = session.agent_id and session = session.ref and (move is null or move <> ?) and ${DESK_RUN}) then 'runtime' else 'rolled back' end where agent_id = ? and ended_at is null`,
    [at, m.moved_at, m.ask, m.agent_id]
  );
  db.run(
    "update session set ended_at = null, why_ended = null where agent_id = ? and runtime = ? and ref = ? and why_ended = 'runtime'",
    [m.agent_id, m.from_runtime, m.from_session]
  );
  const current = currentAssignmentOf(db, m.agent_id)?.id;
  if (current) {
    markAssignmentDueNow(db, current, reason);
  }
}

/** Marks a reopened parked session as `resume failed`, clears `agent` + `matter_work.session`, and marks current assignment due now. */
export function failResumedSessionRows(
  db: Database,
  agentId: string,
  runtime: string,
  sessionRef: string | null,
  at: string,
  reason: string
) {
  db.run(
    "update session set ended_at = ?, why_ended = 'resume failed' where agent_id = ? and ref = ? and ended_at is null",
    [at, agentId, sessionRef]
  );
  setAgentRuntimeRow(db, agentId, runtime);
  const current = currentAssignmentOf(db, agentId)?.id;
  if (current) {
    markAssignmentDueNow(db, current, reason);
  }
}

/** Records a fallback to `toRuntime` on an agent with no session yet (`agent`, `matter_work`, `runtime_fallback`). */
export function recordRuntimeFallback(
  db: Database,
  a: {
    effort: string | null;
    id: string;
    model: string | null;
    runtime: string;
  },
  toRuntime: string,
  at: string
) {
  setAgentRuntimeRow(db, a.id, toRuntime);
  db.run(
    "insert or replace into runtime_fallback (agent_id, from_runtime, from_model, from_effort, at) values (?, ?, ?, ?, ?)",
    [a.id, a.runtime, a.model, a.effort, at]
  );
}

/** Removes any pending fallback record for `agentId`. */
export const clearRuntimeFallback = (db: Database, agentId: string) =>
  db.run("delete from runtime_fallback where agent_id = ?", [agentId]);

/** Updates editable profile columns on `agent`: `name`, `model`/`effort`, or `brief`. */
export function updateAgentProfile(
  db: Database,
  id: string,
  patch:
    | { brief: string }
    | { effort: string | null; model: string | null }
    | { name: string | null }
) {
  if ("name" in patch) {
    db.run("update agent set name = ? where id = ?", [patch.name, id]);
  } else if ("brief" in patch) {
    db.run("update agent set brief = ? where id = ?", [patch.brief, id]);
  } else {
    db.run("update agent set model = ?, effort = ? where id = ?", [
      patch.model,
      patch.effort,
      id,
    ]);
  }
}

/** Deletes assignment `assignmentId`'s `quiet_line`. */
export const clearQuietLine = (db: Database, assignmentId: string) =>
  db.run("delete from quiet_line where assignment_id = ?", [assignmentId]);

/** Activates agent `agentId`, unparks its `matter_work` when `unpark` is true, and marks its current assignment due now via `writeWait`. */
export function resumeAgentRow(
  db: Database,
  agentId: string,
  reason: string,
  unpark = false
) {
  if (unpark) {
    unparkAgentMatterWork(db, agentId);
  }
  db.run("update agent set status = 'active', stopped_at = null where id = ?", [
    agentId,
  ]);
  const current = currentAssignmentOf(db, agentId)?.id;
  if (current) {
    markAssignmentDueNow(db, current, reason);
  }
}

/** Stops active agent `agentId` and parks all its `matter_work` leases. */
export function stopAgentRow(db: Database, agentId: string, at: string) {
  db.run("update agent set status = 'stopped', stopped_at = ? where id = ?", [
    at,
    agentId,
  ]);
  parkAgentMatterWork(db, agentId);
}

/** Records an applied or refused owner ask in `agent_change`. */
export const recordAgentChange = (
  db: Database,
  c: {
    agentId: string | null;
    appliedAt: string;
    ask: string;
    error: string | null;
  }
) =>
  db.run(
    "insert into agent_change (ask, agent_id, error, applied_at) values (?, ?, ?, ?)",
    [c.ask, c.agentId, c.error, c.appliedAt]
  );

/** Records the last seen runtime setting for standing `role`. */
export const upsertRoleRuntimeSeen = (
  db: Database,
  role: AgentRole,
  runtime: string,
  at: string
) =>
  db.run(
    "insert or replace into role_runtime_seen (role, runtime, seen_at) values (?, ?, ?)",
    [role, runtime, at]
  );

/** Inserts a pending `move` row. */
export const insertMoveRow = (
  db: Database,
  m: {
    agentId: string;
    askedAt: string;
    ask: string;
    assignmentId: string | null;
    toAgent: string | null;
    toRuntime: string | null;
  }
) =>
  db.run(
    "insert into move (ask, agent_id, assignment_id, to_agent, to_runtime, asked_at) values (?, ?, ?, ?, ?, ?)",
    [m.ask, m.agentId, m.assignmentId, m.toAgent, m.toRuntime, m.askedAt]
  );

/** Marks move `ask` failed with `failure`. */
export const markMoveFailed = (
  db: Database,
  ask: string,
  failure: MoveFailure,
  at: string
) =>
  db.run("update move set failed = ?, failed_at = ? where ask = ?", [
    failure,
    at,
    ask,
  ]);

/** Marks matter move `ask` committed onto agent `toAgent`. */
export const markMoveCompleted = (
  db: Database,
  ask: string,
  toAgent: string,
  at: string
) =>
  db.run("update move set moved_at = ?, to_agent = ? where ask = ?", [
    at,
    toAgent,
    ask,
  ]);

/** Records the origin runtime/model/effort/session/link on runtime-switch move `ask` at commit. */
export const recordMoveRuntimeOrigin = (
  db: Database,
  ask: string,
  from: {
    effort: string | null;
    link: string | null;
    model: string | null;
    runtime: string;
    session: string | null;
  },
  at: string
) =>
  db.run(
    "update move set from_runtime = ?, from_model = ?, from_effort = ?, from_session = ?, from_link = ?, moved_at = ? where ask = ?",
    [from.runtime, from.model, from.effort, from.session, from.link, at, ask]
  );

/** Records the latest block probe for `runtime`. */
export const upsertRuntimeBlock = (
  db: Database,
  runtime: string,
  why: string | null,
  at: string
) =>
  db.run(
    "insert into runtime_block (runtime, why, checked_at) values (?, ?, ?) on conflict (runtime) do update set why = excluded.why, checked_at = excluded.checked_at",
    [runtime, why, at]
  );
