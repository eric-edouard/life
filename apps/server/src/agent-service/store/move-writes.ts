import type { Database } from "bun:sqlite";

import {
  AGENT_SERVICE_RUN,
  currentAssignmentOf,
} from "../../agent-service-reads/agent-service-read";
import type { MoveFailure, MoveRow } from "../../agent-service-reads/move-read";
import { runWrite } from "./agent-service-writes";
import { setAgentRuntime } from "./agent-session-writes";
import { markAssignmentDueNow } from "./assignment-store-writes";

// Store write transitions for `move` lifecycle and runtime-move / resumed-session rollbacks.
// Store functions never open their own `db.transaction(...)`; callers own transaction boundaries.

/** Inserts a pending `move` row. */
export const recordMove = (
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
  runWrite(
    db,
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
  runWrite(db, "update move set failed = ?, failed_at = ? where ask = ?", [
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
  runWrite(db, "update move set moved_at = ?, to_agent = ? where ask = ?", [
    at,
    toAgent,
    ask,
  ]);

/** Records the origin runtime/model/options/session/link on runtime-switch move `ask` at commit. */
export const recordMoveRuntimeOrigin = (
  db: Database,
  ask: string,
  from: {
    link: string | null;
    model: string | null;
    options: string | null;
    runtime: string;
    session: string | null;
  },
  at: string
) =>
  runWrite(
    db,
    "update move set from_runtime = ?, from_model = ?, from_options = ?, from_session = ?, from_link = ?, moved_at = ? where ask = ?",
    [from.runtime, from.model, from.options, from.session, from.link, at, ask]
  );

/** Rolls back a runtime-switch move: restores `agent`, `matter_work.session`, `session` rows, and marks current assignment due now. */
export function rollbackRuntimeMove(
  db: Database,
  m: MoveRow,
  at: string,
  reason: string
) {
  setAgentRuntime(db, m.agent_id, m.from_runtime ?? "", {
    link: m.from_link,
    model: m.from_model,
    options: m.from_options,
    ref: m.from_session,
  });
  runWrite(
    db,
    `update session set ended_at = ?, why_ended = case when started_at < ? or exists (select 1 from turn where agent_id = session.agent_id and session = session.ref and (move is null or move <> ?) and ${AGENT_SERVICE_RUN}) then 'runtime' else 'rolled back' end where agent_id = ? and ended_at is null`,
    [at, m.moved_at, m.ask, m.agent_id]
  );
  runWrite(
    db,
    "update session set ended_at = null, why_ended = null where agent_id = ? and runtime = ? and ref = ? and why_ended = 'runtime'",
    [m.agent_id, m.from_runtime, m.from_session]
  );
  const current = currentAssignmentOf(db, m.agent_id)?.id;
  if (typeof current === "string" && current !== "") {
    markAssignmentDueNow(db, current, reason);
  }
}

/** Marks a reopened parked session as `resume failed`, clears `agent` + `matter_work.session`, and marks current assignment due now. */
export function failResumedSession(
  db: Database,
  agentId: string,
  runtime: string,
  sessionRef: string | null,
  at: string,
  reason: string
) {
  runWrite(
    db,
    "update session set ended_at = ?, why_ended = 'resume failed' where agent_id = ? and ref = ? and ended_at is null",
    [at, agentId, sessionRef]
  );
  setAgentRuntime(db, agentId, runtime);
  const current = currentAssignmentOf(db, agentId)?.id;
  if (typeof current === "string" && current !== "") {
    markAssignmentDueNow(db, current, reason);
  }
}

/** Whether agent `agentId`'s latest completed agent-level move was pinned by an explicit ask (not a setting sync). */
export const isAgentRuntimePinned = (db: Database, agentId: string): boolean =>
  db
    .query<{ pinned: number }, [string]>(
      "select ask not like 'setting:%' as pinned from move where agent_id = ? and assignment_id is null and moved_at is not null and failed is null order by moved_at desc, rowid desc limit 1"
    )
    .get(agentId)?.pinned === 1;
