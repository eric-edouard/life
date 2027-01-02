import type { Database } from "bun:sqlite";

import type { AgentRole } from "../core/agent-role";
import { parseJsonWith } from "../core/json";
import type { StandingAgent } from "../memory/matters/held-matters";
import type { AgentRow, AssignmentRow } from "./agent-service-read";
import { MAX_ACTIVE, readCursor } from "./agent-service-read";
import { StoredWaitSchedule, waitScheduleCursorOf } from "./reminder-schedule";

// Read-only queries over agent capacity, standing roles, matter/own/sibling assignments, and wait schedules.

/** Whether the agent service keeps its most agents active: no other is registered then. */
export const isFull = (db: Database) =>
  (db
    .query<{ n: number }, []>(
      "select count(*) as n from agent where status = 'active'"
    )
    .get()?.n ?? 0) >= MAX_ACTIVE;

/** The runtimes its active agents run on, each once. */
export const readActiveAgentRuntimes = (db: Database): string[] =>
  db
    .query<{ runtime: string }, []>(
      "select distinct runtime from agent where status = 'active'"
    )
    .all()
    .map((r) => r.runtime);

/** Agent `agent`'s own open assignment (no matter_id and no anchors), the first opened: where its role's work goes. */
export const ownAssignmentOf = (db: Database, agent: string) =>
  db
    .query<{ id: string }, [string]>(
      "select id from assignment where agent_id = ? and closed_at is null and matter_id is null and id not in (select assignment_id from anchor) order by opened_at limit 1"
    )
    .get(agent)?.id;

/** Another open assignment of `s`'s agent on matter `matterId`, if one is: a card on it is that one's to ask (`submitAgentRequest`). */
export const siblingOn = (
  db: Database,
  s: Pick<AssignmentRow, "agent_id" | "id">,
  matterId: string
) =>
  db
    .query<{ id: string }, [string, string, string]>(
      "select id from assignment where agent_id = ?1 and closed_at is null and id <> ?3 and matter_id = ?2 limit 1"
    )
    .get(s.agent_id, matterId, s.id)?.id ?? null;

/** Probe the standing update agent and pending event together on each poll. */
export const readHostUpdateWork = (db: Database, pendingCursor: string) =>
  db
    .query<{ agentId: string | null; pending: number }, [string]>(
      `select (select id from agent where role = 'host_update' and status in ('active', 'stopped')) as agentId,
              exists(select 1 from cursor where name = ? and value is not null) as pending`
    )
    .get(pendingCursor);

/** Assignment `assignmentId`'s standing recurring wait schedule, if any. */
export const readWaitSchedule = (
  db: Database,
  assignmentId: string
): StoredWaitSchedule | undefined => {
  const raw = readCursor(db, waitScheduleCursorOf(assignmentId));
  return raw === null
    ? undefined
    : parseJsonWith(
        raw,
        StoredWaitSchedule,
        waitScheduleCursorOf(assignmentId)
      );
};

/** The standing intention assignment `id` was opened on (its `ins_…` anchor), or undefined: its matter is its `matter_id`. */
export const intentionOf = (db: Database, id: string): string | undefined =>
  db
    .query<{ step: string }, [string]>(
      "select step from anchor where assignment_id = ? and step like 'ins\\_%' escape '\\' order by rowid limit 1"
    )
    .get(id)?.step;

/** Whether `s` is its agent's own assignment: no matter, no intention. */
export const isOwnAssignmentOf = (
  db: Database,
  s: Pick<AssignmentRow, "id" | "matter_id">
) => s.matter_id === null && intentionOf(db, s.id) === undefined;

/** The open assignment on the matter he chose, by its id (`matter_id`), if one is. */
export const openAssignmentOfMatter = (db: Database, matter: string) =>
  db
    .query<AssignmentRow, [string]>(
      "select * from assignment where matter_id = ? and closed_at is null order by opened_at desc limit 1"
    )
    .get(matter);

/** Active worker registered agents (oldest first), with their project ownership and open assignment count. */
export const standingAgents = (db: Database): StandingAgent[] => {
  const agents = db
    .query<StandingAgent, [number]>(
      "select id, name, project, role, runtime from agent where status = 'active' and role is null order by created_at limit ?"
    )
    .all(MAX_ACTIVE);
  if (agents.length === 0) {
    return agents;
  }
  const counts = new Map(
    db
      .query<{ id: string; n: number }, [string]>(
        "select agent_id as id, count(*) as n from assignment where closed_at is null and agent_id in (select value from json_each(?)) group by agent_id"
      )
      .all(JSON.stringify(agents.map((a) => a.id)))
      .map((r) => [r.id, r.n])
  );
  return agents.map((a) => ({
    ...a,
    openAssignments: counts.get(a.id) ?? 0,
  }));
};

/**
 * The agent in standing role `role`: its one active or stopped, else its newest that ended (`ended_at`); with why its
 * newest assignment's first turn never began (`why_not_started`), if it did not. None ever: null.
 */
export const agentInRole = (
  db: Database,
  role: AgentRole
): (AgentRow & Pick<AssignmentRow, "why_not_started">) | null =>
  db
    .query<AgentRow & Pick<AssignmentRow, "why_not_started">, [string]>(
      "select a.*, s.why_not_started from agent a left join assignment s on s.agent_id = a.id where a.role = ? order by a.status in ('active', 'stopped') desc, a.created_at desc, s.opened_at desc limit 1"
    )
    .get(role);

/**
 * The newest worker (no role) registered on `brief` for work off any matter, with why its newest assignment's first turn
 * never began, if it did not. None ever: null. A matter's worker is left out, so it never blocks its words' one retry.
 */
export const newestWorkerOn = (
  db: Database,
  brief: string
): (AgentRow & Pick<AssignmentRow, "why_not_started">) | null =>
  db
    .query<AgentRow & Pick<AssignmentRow, "why_not_started">, [string]>(
      "select a.*, s.why_not_started from agent a left join assignment s on s.agent_id = a.id where a.brief = ? and a.role is null and s.matter_id is null order by a.created_at desc, s.opened_at desc limit 1"
    )
    .get(brief);
