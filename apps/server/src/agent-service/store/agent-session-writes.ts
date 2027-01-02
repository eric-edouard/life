import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  currentAssignmentOf,
  isFull,
  runtimeOf,
  standingAgents,
} from "../../agent-service-reads/agent-service-read";
import { lastWorkerOfMatter } from "../../agent-service-reads/matter-wake-reads";
import type { ParkedSession } from "../../agent-service-reads/move-read";
import type { AgentRole } from "../../core/agent-role";
import { clock } from "../../core/clock";
import { newId } from "../../core/hash";
import type { SelectionOption } from "../../core/model-selection";
import { AGENT_SERVICE_AGENT_FOLDERS } from "../../core/paths";
import { selectWorkerOf } from "../../memory/matters/held-matters";
import {
  scopeRecipientsOf,
  scopeSelectionOf,
} from "../../memory/matters/matter-scope";
import type { OpenedBy } from "../../records/registered-agent";
import {
  forgetShownSteps,
  markAssignmentDueNow,
  runWrite,
  saveCursor,
  withAgentServiceStore,
} from "./agent-service-writes";

// Store write transitions for `agent`, `assignment` creation/repoint, `anchor`, `session` switches,
// `agent_change`, `runtime_block`, `role_runtime_seen`, and `quiet_line` clear.
// Move rows and move/resume rollbacks live in `move-writes.ts`.
// Store functions never open their own `db.transaction(...)`; callers own transaction boundaries.

/** Inserts a new active agent row. */
export const addAgent = (
  db: Database,
  a: {
    brief: string;
    createdAt: string;
    folder: string;
    id: string;
    model: string | null;
    name: string | null;
    /** Its model's options, as stored (a JSON array of `SelectionOption`): null leaves its setting's. */
    options: string | null;
    project?: string | null;
    role: AgentRole | null;
    runtime: string;
  }
) =>
  runWrite(
    db,
    "insert into agent (id, brief, runtime, folder, model, options, name, role, status, created_at, project) values (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)",
    [
      a.id,
      a.brief,
      a.runtime,
      a.folder,
      a.model,
      a.options,
      a.name,
      a.role,
      a.createdAt,
      a.project ?? null,
    ]
  );

/** Inserts an open assignment row and, when anchored on an intention, its `anchor` row. */
export function addAssignment(
  db: Database,
  s: {
    agentId: string;
    id: string;
    intention?: string;
    matter: string | null;
    openedAt: string;
    openedBy: OpenedBy;
    /** The reminder of his it judges. */
    reminder?: string;
    said?: string | null;
    waitReason: string;
  }
) {
  runWrite(
    db,
    "insert into assignment (id, agent_id, opened_at, opened_by, said, wait_until, wait_reason, matter_id, reminder_id) values (?1, ?2, ?3, ?4, ?5, ?3, ?7, ?6, ?8)",
    [
      s.id,
      s.agentId,
      s.openedAt,
      s.openedBy,
      s.said ?? null,
      s.matter,
      s.waitReason,
      s.reminder ?? null,
    ]
  );
  if (
    (s.matter === null || s.matter === "") &&
    s.intention !== undefined &&
    s.intention !== ""
  ) {
    runWrite(
      db,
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
  runWrite(db, "update assignment set matter_id = ? where id = ?", [
    matterId,
    assignmentId,
  ]);
  runWrite(db, "delete from anchor where assignment_id = ?", [assignmentId]);
}

/** Updates `assignmentId` (and its active `turnId`, if any) to `matterId` or unbinds it (`null`), dropping old anchors when binding. */
export function setAssignmentAndTurnMatter(
  db: Database,
  assignmentId: string,
  turnId: number | undefined,
  matterId: string | null
) {
  runWrite(db, "update assignment set matter_id = ? where id = ?", [
    matterId,
    assignmentId,
  ]);
  if (turnId !== undefined) {
    runWrite(db, "update turn set matter_id = ? where id = ?", [
      matterId,
      turnId,
    ]);
  }
  if (matterId !== null) {
    runWrite(db, "delete from anchor where assignment_id = ?", [assignmentId]);
  }
}

/** Updates `agent`'s runtime (its T3 instance), model, options, session, and link. */
export function setAgentRuntime(
  db: Database,
  id: string,
  runtime: string,
  target?: {
    link?: string | null;
    model?: string | null;
    options?: string | null;
    ref?: string | null;
  } | null
) {
  const sessionRef = target?.ref ?? null;
  runWrite(
    db,
    "update agent set runtime = ?, model = ?, options = ?, session = ?, link = ? where id = ?",
    [
      runtime,
      target?.model ?? null,
      target?.options ?? null,
      sessionRef,
      target?.link ?? null,
      id,
    ]
  );
}

/** Ends agent `agentId`'s session `ref` as `full`: it no longer fits its model's window, so the next turn starts another. */
export const endFullSession = (
  db: Database,
  agentId: string,
  ref: string,
  at: string
): void => {
  runWrite(
    db,
    "update session set ended_at = ?, why_ended = 'full' where agent_id = ? and ref = ? and ended_at is null",
    [at, agentId, ref]
  );
};

/**
 * Canonical agent session switch: updates `agent`, parks the current open
 * `session` row (`parkedAs`), optionally reopens a verified `reusable` parked session, forgets shown steps on all
 * assignments of `agentId`.
 */
export function switchAgentSession(
  db: Database,
  s: {
    agentId: string;
    at: string;
    model?: string | null;
    options?: string | null;
    reusable: ParkedSession | null;
    runtime: string;
  }
) {
  setAgentRuntime(
    db,
    s.agentId,
    s.runtime,
    s.reusable ?? { model: s.model ?? null, options: s.options ?? null }
  );
  runWrite(
    db,
    "update session set ended_at = ?, why_ended = 'runtime' where agent_id = ? and ended_at is null",
    [s.at, s.agentId]
  );
  if (s.reusable) {
    runWrite(
      db,
      "update session set ended_at = null, why_ended = null where agent_id = ? and ref = ? and runtime = ? and why_ended = 'runtime'",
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
}

/** Updates editable profile columns on `agent`: `name`, `model`/`options` (stored JSON), or `brief`. */
export function updateAgentProfile(
  db: Database,
  id: string,
  patch:
    | { brief: string }
    | { model: string | null; options: string | null }
    | { name: string | null }
) {
  if ("name" in patch) {
    runWrite(db, "update agent set name = ? where id = ?", [patch.name, id]);
  } else if ("brief" in patch) {
    runWrite(db, "update agent set brief = ? where id = ?", [patch.brief, id]);
  } else {
    runWrite(db, "update agent set model = ?, options = ? where id = ?", [
      patch.model,
      patch.options,
      id,
    ]);
  }
}

/** Deletes assignment `assignmentId`'s `quiet_line`. */
export const clearQuietLine = (db: Database, assignmentId: string) =>
  runWrite(db, "delete from quiet_line where assignment_id = ?", [
    assignmentId,
  ]);

export const RESUME_REPLAY_PREFIX = "resume_replay:";
export const resumeReplayCursorOf = (agentId: string) =>
  `${RESUME_REPLAY_PREFIX}${agentId}`;

/** Pending one-shot message replay windows recorded when stopped agents were resumed (`resumeAgent`). */
export const readResumeReplays = (
  db: Database
): { agentId: string; cursorName: string; stoppedAt: string }[] =>
  db
    .query<{ name: string; value: string }, [string]>(
      "select name, value from cursor where name like ? and value is not null"
    )
    .all(`${RESUME_REPLAY_PREFIX}%`)
    .map(({ name, value }) => ({
      agentId: name.slice(RESUME_REPLAY_PREFIX.length),
      cursorName: name,
      stoppedAt: value,
    }));

/** Activates agent `agentId`, records its `stopped_at` for one-shot message catch-up, and marks its current assignment due now via `writeWait`. */
export function resumeAgent(db: Database, agentId: string, reason: string) {
  const stoppedAt =
    db
      .query<{ stopped_at: string | null }, [string]>(
        "select stopped_at from agent where id = ?"
      )
      .get(agentId)?.stopped_at ?? null;
  runWrite(
    db,
    "update agent set status = 'active', stopped_at = null where id = ?",
    [agentId]
  );
  if (stoppedAt !== null && stoppedAt !== "") {
    saveCursor(db, resumeReplayCursorOf(agentId), stoppedAt);
  }
  const current = currentAssignmentOf(db, agentId, true);
  if (current) {
    markAssignmentDueNow(db, current.id, reason);
  }
  return current;
}

/** Stops active agent `agentId`; 0 (nothing changed) when it is not active. */
export function stopAgent(db: Database, agentId: string, at: string) {
  const { changes } = runWrite(
    db,
    "update agent set status = 'stopped', stopped_at = ? where id = ? and status = 'active'",
    [at, agentId]
  );
  return changes;
}

/** Records an applied or refused owner ask in `agent_change`. */
export const recordAgentChange = (
  db: Database,
  c: {
    agentId: string | null;
    appliedAt: string;
    ask: string;
    error?: string | null;
  }
) =>
  runWrite(
    db,
    "insert into agent_change (ask, agent_id, error, applied_at) values (?, ?, ?, ?)",
    [c.ask, c.agentId, c.error ?? null, c.appliedAt]
  );

/** Keys tracked in `role_runtime_seen`: standing roles plus `"workers"` for active roleless default workers. */
export type RuntimeSeenKey = AgentRole | "workers";

/** Reads the last seen selection key (`selectionKeyOf`, or `"none"`) for `key` from `role_runtime_seen`. */
export const readRoleRuntimeSeen = (
  db: Database,
  key: RuntimeSeenKey
): string | undefined =>
  db
    .query<{ runtime: string }, [string]>(
      "select runtime from role_runtime_seen where role = ?"
    )
    .get(key)?.runtime;

/** Reads active roleless workers not already on `runtime`, those with a model of their own included: it was the old AI's. */
export const readActiveDefaultWorkersNotOnRuntime = (
  db: Database,
  runtime: string
): { id: string }[] =>
  db
    .query<{ id: string }, [string]>(
      "select id from agent where role is null and status = 'active' and ended_at is null and runtime != ?"
    )
    .all(runtime);

/** Records the last seen selection setting for `role` (`selectionKeyOf`, or `none`). */
export const upsertRoleRuntimeSeen = (
  db: Database,
  role: RuntimeSeenKey,
  runtime: string,
  at: string
) =>
  runWrite(
    db,
    "insert or replace into role_runtime_seen (role, runtime, seen_at) values (?, ?, ?)",
    [role, runtime, at]
  );

/**
 * Sets agent `agentId`'s open turn (one at most) on session `session` before its runtime is handed the prompt, so a
 * reply lost on the way still leaves the turn naming the thread its acts ran in. False when no turn is open.
 */
export const holdTurnSession = (
  db: Database,
  agentId: string,
  session: string
): boolean =>
  runWrite(
    db,
    "update turn set session = ? where agent_id = ? and ended_at is null",
    [session, agentId]
  ).changes > 0;

/** `holdTurnSession` on the agent service's own store, opened and closed for this one write. */
export const holdTurnSessionInStore = (
  agentId: string,
  session: string
): boolean =>
  withAgentServiceStore((db) => holdTurnSession(db, agentId, session));

/** Records the latest block probe for `runtime`. */
export const upsertRuntimeBlock = (
  db: Database,
  runtime: string,
  why: string | null,
  at: string
) =>
  runWrite(
    db,
    "insert into runtime_block (runtime, why, checked_at) values (?, ?, ?) on conflict (runtime) do update set why = excluded.why, checked_at = excluded.checked_at",
    [runtime, why, at]
  );

/** Writes a new active registered agent runtime profile. Its id and folder. */
export function insertAgent(
  db: Database,
  a: {
    brief: string;
    folder?: string;
    model?: string;
    name?: string;
    options?: readonly SelectionOption[];
    project?: string;
    role?: AgentRole;
    runtime: string;
  }
) {
  const id = newId("agt");
  const folder = a.folder ?? join(AGENT_SERVICE_AGENT_FOLDERS, id);
  addAgent(db, {
    brief: a.brief,
    createdAt: clock().toISOString(),
    folder,
    id,
    model: a.model ?? null,
    name: a.name ?? null,
    options: a.options ? JSON.stringify(a.options) : null,
    project: a.project ?? null,
    role: a.role ?? null,
    runtime: a.runtime,
  });
  mkdirSync(folder, { recursive: true });
  return { folder, id };
}

/**
 * Claims a worker for `matterId` using `selectWorkerOf` (owner pick, active last worker, single project owner, or a
 * new worker on the scope's/default runtime; least-loaded allowed worker at `MAX_ACTIVE`) and creates its disposable
 * `assignment` without opening a nested transaction or starting a process.
 */
export const claimStandingWorkerForMatter = (
  db: Database,
  matterId: string,
  opts: {
    defaultRuntime?: string;
    excludeAgent?: string;
    name?: string;
    openedBy: OpenedBy;
    ownerPick?: string;
    projects?: readonly string[];
    said?: string;
    scope: readonly string[];
    workerBrief: () => string;
  }
): { agentId: string; assignmentId: string } | undefined => {
  const standing =
    opts.excludeAgent === undefined
      ? standingAgents(db)
      : standingAgents(db).filter((a) => a.id !== opts.excludeAgent);
  const last = lastWorkerOfMatter(db, matterId);
  const choice = selectWorkerOf(standing)({
    allowed: scopeRecipientsOf(opts.scope),
    atCap: isFull(db),
    defaultRuntime: opts.defaultRuntime ?? runtimeOf({}),
    lastWorker: last === opts.excludeAgent ? undefined : last,
    ownerPick: opts.ownerPick,
    projects: opts.projects,
    runsOn: scopeSelectionOf(opts.scope)?.instanceId,
  });
  let workerId: string | undefined;
  if (choice.kind === "existing") {
    workerId = choice.agent.id;
  } else if (choice.kind === "new") {
    workerId = insertAgent(db, {
      brief: opts.workerBrief(),
      name: opts.name,
      runtime: choice.runtime,
    }).id;
  }
  if (workerId === undefined) {
    return undefined;
  }
  const id = newId("asg");
  addAssignment(db, {
    agentId: workerId,
    id,
    matter: matterId,
    openedAt: clock().toISOString(),
    openedBy: opts.openedBy,
    said: opts.said,
    waitReason: "first turn",
  });
  return { agentId: workerId, assignmentId: id };
};
