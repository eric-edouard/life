import type { Database } from "bun:sqlite";
import { type Matchable, matcherOf } from "../events/event-match";
import {
  ARRIVAL_CONFIRMED,
  CALL_ENDED,
  MESSAGE_RECEIVED,
} from "../events/events";
import type { People } from "../memory/who";
import {
  type AgentRow,
  agentOf,
  agentWaitOf,
  handedCountOf,
  openAssignments,
  type TurnRow,
} from "./desk-read";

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

/** The agents ever on matter `matter` (`assignment.matter_id`; not those handed over), each with its assignment on it (`on_assignment`), active first, newest first, an open assignment first. */
export const agentRowsOnMatter = (db: Database, matter: string) =>
  db
    .query<AgentRow & { on_assignment: string }, [string]>(
      "select s.id as on_assignment, a.* from assignment s join agent a on a.id = s.agent_id where a.status <> 'handed_over' and s.matter_id = ? order by a.status = 'active' desc, a.created_at desc, s.closed_at is null desc, s.opened_at desc"
    )
    .all(matter);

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

/**
 * Whether an agent will wake for `probe`, a message arriving in a chat: an active agent's standing wait has a filter
 * that matches it, through the one matcher (`matcherOf`). Life's quick suggestions skip such a chat: its agent drafts.
 */
export const isChatWatchedByAgent = (
  db: Database,
  probe: Matchable,
  people?: People
) =>
  openAssignments(db).some((s) => {
    const a = agentOf(db, s.agent_id);
    return Boolean(
      a && agentWaitOf(a, s)?.events.some((f) => matcherOf(f, people)?.(probe))
    );
  });

/**
 * The agent wakes since `since`, each name and payload: the asks answerer's confirmed arrivals, the messages a registered
 * agent's standing wait queued, and the matters' wakes.
 */
export const agentWakesSince = (db: Database, since: string) => [
  ...db
    .query<{ name: string; payload: string }, [string, string]>(
      "select name, payload from answerer_event where name = ? and handed_at >= ?"
    )
    .all(ARRIVAL_CONFIRMED, since),
  ...db
    .query<{ name: string; payload: string }, [string, string]>(
      // `MATTER_WOKE` (host/matter-waits.ts, which the desk store may not import).
      "select name, payload from event where name in (?, 'matter.woke') and received_at >= ?"
    )
    .all(MESSAGE_RECEIVED, since),
];
