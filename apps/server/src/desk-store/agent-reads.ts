import type { Database } from "bun:sqlite";
import { CALL_ENDED, MESSAGE_RECEIVED } from "../events/events";
import { type AgentRow, handedCountOf, type TurnRow } from "./desk-read";

// The desk store's reads behind an agent as read now (`host/agents-now.ts`), the agents on a matter
// (`host/registered-agents.ts`), the action log's acts and his Undo of an answer. Raw rows only;
// the shaping stays with their callers.

/** The payloads of the newest `limit` messages and ended calls the desk queued for assignment `id`, newest first. */
export const newestChatEventPayloadsOf = (
  db: Database,
  id: string,
  limit: number
) =>
  db
    .query<{ payload: string }, [string, number]>(
      `select payload from event where assignment_id = ? and name in ('${MESSAGE_RECEIVED}', '${CALL_ENDED}') order by rowid desc limit ?`
    )
    .all(id, limit);

/** How many of assignment `id`'s events were dropped since `since`. */
export const droppedEventsSince = (db: Database, id: string, since: string) =>
  db
    .query<{ n: number }, [string, string]>(
      "select count(*) as n from event where assignment_id = ? and dropped_at >= ?"
    )
    .get(id, since)?.n ?? 0;

/** How many of agent `id`'s last turns failed in a row (3 at most: `agentHealthOf`'s broken). */
export const failedInARowOf = (db: Database, id: string) => {
  const outcomes = db
    .query<{ outcome: string | null }, [string]>(
      "select outcome from turn where agent_id = ? and ended_at is not null order by id desc limit 3"
    )
    .all(id);
  const i = outcomes.findIndex((t) => t.outcome !== "failed");
  return i === -1 ? outcomes.length : i;
};

/** When agent `id`'s oldest event not yet handed to a turn came, on any of its open assignments. */
export const waitingSinceOf = (db: Database, id: string) =>
  db
    .query<{ at: string | null }, [string]>(
      `select min(e.received_at) as at from event e join assignment s on s.id = e.assignment_id where s.agent_id = ? and s.closed_at is null and ${handedCountOf("e")} = 0 and e.consumed_at is null and e.dropped_at is null`
    )
    .get(id)?.at ?? null;

/** Agent `id`'s last turn, open or not. */
export const latestTurnOfAgent = (db: Database, id: string) =>
  db
    .query<TurnRow, [string]>(
      "select * from turn where agent_id = ? order by id desc limit 1"
    )
    .get(id) ?? undefined;

/** The newest `limit` stopped agents. */
export const stoppedAgents = (db: Database, limit: number) =>
  db
    .query<AgentRow, [number]>(
      "select * from agent where status = 'stopped' order by created_at desc limit ?"
    )
    .all(limit);

/** The agents ended since `since`, newest first, `limit` at most. */
export const agentsEndedSince = (db: Database, since: string, limit: number) =>
  db
    .query<AgentRow, [string, number]>(
      "select * from agent where status = 'ended' and ended_at >= ? order by ended_at desc limit ?"
    )
    .all(since, limit);

/** The agents ever anchored on any of `steps` (not those handed over), each with the assignment on them (`on_assignment`), active first, newest first, an open assignment first. */
export const agentRowsOnSteps = (db: Database, steps: string[]) =>
  db
    .query<AgentRow & { on_assignment: string }, string[]>(
      `select distinct s.id as on_assignment, a.* from anchor n join assignment s on s.id = n.assignment_id join agent a on a.id = s.agent_id where a.status <> 'handed_over' and n.step in (${steps.map(() => "?").join(",")}) order by a.status = 'active' desc, a.created_at desc, s.closed_at is null desc, s.opened_at desc`
    )
    .all(...steps);

/** The agents on any of `projects` (not those handed over), active first, then newest, `limit` at most. */
export const agentRowsOnProjects = (
  db: Database,
  projects: string[],
  limit: number
) =>
  db
    .query<AgentRow, (string | number)[]>(
      `select * from agent where status <> 'handed_over' and project in (${projects.map(() => "?").join(",")}) order by status = 'active' desc, created_at desc limit ?`
    )
    .all(...projects, limit);

/** The agents holding an assignment bound to any of `matters` (`assignment.matter_id`). */
export const agentIdsOnMatters = (db: Database, matters: string[]) =>
  db
    .query<{ agent_id: string }, string[]>(
      `select distinct agent_id from assignment where matter_id in (${matters.map(() => "?").join(",")})`
    )
    .all(...matters)
    .map((r) => r.agent_id);

/** The assignment an act's session was working on at its instant: its agent, and his words or its matter. */
export interface ActTurn {
  agent: string;
  assignment: string;
  matter: string | null;
  name: string | null;
  said: string | null;
}

/** For each act, the turn of its session that began last at or before its instant, as `ActTurn`; null when none. */
export function actTurnsOf(
  db: Database,
  acts: readonly { at: string; session: string }[]
) {
  const turnAt = db.query<ActTurn, [string, string]>(
    `select t.agent_id as agent, t.assignment_id as assignment, s.matter_id as matter, g.name, s.said
       from turn t join assignment s on s.id = t.assignment_id join agent g on g.id = t.agent_id
       where t.session = ? and t.started_at <= ? order by t.id desc limit 1`
  );
  return acts.map((a) => turnAt.get(a.session, a.at));
}

/** Whether the queued event `eventId` was handed to a turn. */
export const isEventHandedToTurn = (db: Database, eventId: string) =>
  (db
    .query<{ n: number }, [string]>(
      `select count(*) as n from event where event_id = ? and ${handedCountOf("event")} > 0`
    )
    .get(eventId)?.n ?? 0) > 0;
