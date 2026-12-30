import type { Database } from "bun:sqlite";

import { CALL_ENDED, MESSAGE_RECEIVED } from "../events/events";
import { refKeyOf } from "../memory/corrections/deletions";
import type { StandingAgent } from "../memory/matters/held-matters";
import { readMergedInto } from "../memory/matters/matter-index-reads";
import { agentForMatterOf } from "../memory/needs-owner/matter-list";
import type { People } from "../memory/people/read-people";
import type { AgentRow, TurnRow } from "./agent-service-read";
import {
  AGENT_SERVICE_RUN,
  eventRefOf,
  handedCountOf,
  openAssignmentsOf,
  standingAgents,
} from "./agent-service-read";
import { hasTable } from "./agent-service-shape";
import { moveOn } from "./move-read";
import {
  isClosedSubject,
  readIsHeld,
  requestedWakeOf,
  wakingEventsOf,
} from "./requested-work";

// The agent service store's reads behind an agent as read now (`host/agents/agents-now.ts`), the agents on a matter
// (`host/agents/registered-agents.ts`), the action log's acts and his Undo of an answer. Raw rows only;
// the shaping stays with their callers.

/** Unhanded event rowids grouped by open assignment for agent `id`. */
const unhandedRowidsByAssignment = (
  db: Database,
  id: string
): Map<string, Set<number>> => {
  const unhanded = db
    .query<{ assignmentId: string; rowid: number }, [string]>(
      `select e.assignment_id as assignmentId, e.rowid from event e join assignment s on s.id = e.assignment_id where s.agent_id = ? and s.closed_at is null and ${handedCountOf("e")} = 0 and e.consumed_at is null and e.dropped_at is null`
    )
    .all(id);
  const byAssignment = new Map<string, Set<number>>();
  for (const row of unhanded) {
    const ids = byAssignment.get(row.assignmentId) ?? new Set<number>();
    ids.add(row.rowid);
    byAssignment.set(row.assignmentId, ids);
  }
  return byAssignment;
};

/** Deliverable unhanded timestamps on open assignment `s`, matching `assignmentWakeOf`. */
const waitingInstantsOf = (
  db: Database,
  s: ReturnType<typeof openAssignmentsOf>[number],
  rowids: ReadonlySet<number>,
  matterNow?: (id: string) => string,
  isHeld?: ReturnType<typeof readIsHeld>
): { at: number; iso: string }[] => {
  const m = moveOn(db, s);
  if ((m && !m.moved_at) || isClosedSubject(s, matterNow)) {
    return [];
  }
  const visible = wakingEventsOf(
    requestedWakeOf(db, s).events,
    isHeld ? isHeld(s) : false
  );
  return visible.flatMap((e) =>
    rowids.has(e.rowid)
      ? [{ at: Date.parse(e.receivedAt), iso: e.receivedAt }]
      : []
  );
};

/** The payloads of the newest `limit` messages and ended calls the agent service queued for assignment `id`, newest first. */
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

/** Whether `agentId` already has `eventId` queued on any open assignment (one wake per message, #2060). */
export const agentHasEventId = (
  db: Database,
  agentId: string,
  eventId: string
) =>
  db
    .query<{ ok: number }, [string, string]>(
      "select 1 as ok from event e join assignment s on s.id = e.assignment_id where s.agent_id = ? and s.closed_at is null and e.event_id = ? limit 1"
    )
    .get(agentId, eventId) !== null;

/** Whether assignment `assignmentId` itself already has `eventId` recorded in `event`. */
export const assignmentHasEventId = (
  db: Database,
  assignmentId: string,
  eventId: string
) =>
  db
    .query<{ ok: number }, [string, string]>(
      "select 1 as ok from event where assignment_id = ? and event_id = ? limit 1"
    )
    .get(assignmentId, eventId) !== null;

/** Whether any assignment of canonical matter `canonical` (including merged aliases) already has `eventId` recorded in `event`. */
export const matterHasEventId = (
  db: Database,
  canonical: string,
  eventId: string,
  matterNow: (id: string) => string = (id) => id
): boolean =>
  db
    .query<{ matter_id: string }, [string]>(
      "select distinct s.matter_id from event e join assignment s on s.id = e.assignment_id where e.event_id = ? and s.matter_id is not null"
    )
    .all(eventId)
    .some((r) => matterNow(r.matter_id) === canonical);

/**
 * Whether a turn of assignment `assignment` took in a wake of its matter on the message or turn `ref`, as its watch hears
 * one first: consumed, or handed to the turn still open. A wake only queued proves nothing: it may be refused or hidden.
 */
export const isSourceToldTo = (
  db: Database,
  assignment: string,
  ref: string
): boolean =>
  db
    .query<{ ok: number }, [string, string, string]>(
      `select 1 as ok from event e where e.assignment_id = ? and e.name = 'matter.woke' and json_extract(e.payload, '$.source.sourceRef') in (?, ?)
       and (e.consumed_at is not null or exists (
         select 1 from turn t join turn_input i on i.turn_id = t.id
         where t.assignment_id = e.assignment_id and t.ended_at is null and i.source = 'event' and i.ref = ${eventRefOf("e")}
       )) limit 1`
    )
    .get(assignment, ref, refKeyOf(ref)) !== null;

/**
 * Whether assignment `assignment` already has an active (queued, unconsumed, undropped) `matter.woke` event
 * for the same message or turn `ref`. Used by `routeArrivalNews` so a queued watch wake is not duplicated
 * by a second `news` row before handoff (shifting the settle window); `readStandingNews` still relies on
 * `isSourceToldTo` alone so an un-admitted watch wake never masks a `direct` standing ask.
 */
export const isSourceQueuedFor = (
  db: Database,
  assignment: string,
  ref: string
): boolean =>
  db
    .query<{ ok: number }, [string, string, string]>(
      `select 1 as ok from event e where e.assignment_id = ? and e.name = 'matter.woke' and json_extract(e.payload, '$.source.sourceRef') in (?, ?)
       and e.consumed_at is null and e.dropped_at is null limit 1`
    )
    .get(assignment, ref, refKeyOf(ref)) !== null;

/** How many of agent `id`'s last turns failed in a row (3 at most: `agentHealthOf`'s broken). */
export const failedInARowOf = (db: Database, id: string) => {
  const outcomes = db
    .query<{ outcome: string | null }, [string]>(
      `select outcome from turn where agent_id = ? and ended_at is not null and ${AGENT_SERVICE_RUN} order by id desc limit 3`
    )
    .all(id);
  const i = outcomes.findIndex((t) => t.outcome !== "failed");
  return i === -1 ? outcomes.length : i;
};

/** When agent `id`'s oldest deliverable event not yet handed to a turn came, on any of its open assignments. */
export const waitingSinceOf = (db: Database, id: string): string | null => {
  const byAssignment = unhandedRowidsByAssignment(db, id);
  let oldest: { at: number; iso: string } | undefined;
  if (byAssignment.size > 0) {
    const assignments = openAssignmentsOf(db, id).filter((s) =>
      byAssignment.has(s.id)
    );
    const hasMatters = assignments.some((s) => Boolean(s.matter_id));
    const matterNow = hasMatters ? readMergedInto() : undefined;
    const isHeld = hasMatters ? readIsHeld() : undefined;
    const instants = assignments.flatMap((s) => {
      const rowids = byAssignment.get(s.id);
      return rowids ? waitingInstantsOf(db, s, rowids, matterNow, isHeld) : [];
    });
    for (const item of instants) {
      if (oldest === undefined || item.at < oldest.at) {
        oldest = item;
      }
    }
  }
  return oldest?.iso ?? null;
};

/** When the agent's session opened, while it has not ended. */
export const sessionOpeningOf = (
  db: Database,
  agent: string,
  session: string
): { startedAt: string } | undefined =>
  db
    .query<{ startedAt: string }, [string, string]>(
      "select started_at as startedAt from session where agent_id = ? and ref = ? and ended_at is null"
    )
    .get(agent, session) ?? undefined;

/** Agent `id`'s last turn, open or not. */
export const latestTurnOfAgent = (db: Database, id: string) =>
  db
    .query<TurnRow, [string]>(
      `select * from turn where agent_id = ? and ${AGENT_SERVICE_RUN} order by id desc limit 1`
    )
    .get(id) ?? undefined;

/** Assignment `id`'s last turn, open or not. */
export const latestTurnOfAssignment = (db: Database, id: string) =>
  db
    .query<TurnRow, [string]>(
      `select * from turn where assignment_id = ? and ${AGENT_SERVICE_RUN} order by id desc limit 1`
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

/** The agents ever on matter `matter` (`assignment.matter_id`; not those handed over), each with its assignment on it (`on_assignment`), active first, an open assignment first, newest assignment first. */
export const agentRowsOnMatter = (db: Database, matter: string) =>
  db
    .query<AgentRow & { on_assignment: string }, [string]>(
      "select s.id as on_assignment, a.* from assignment s join agent a on a.id = s.agent_id where a.status <> 'handed_over' and s.matter_id = ? order by a.status = 'active' desc, s.closed_at is null desc, s.opened_at desc, a.created_at desc"
    )
    .all(matter);

/** The most recent active worker that already worked on `matter`, or undefined when none. */
export const lastActiveWorkerOnMatter = (db: Database, matter: string) =>
  agentRowsOnMatter(db, matter).find((a) => a.status === "active")?.id;

/** Store-backed worker selector for matters: always threads `lastActiveWorkerOnMatter` so callers cannot skip it. */
export const agentForMatterInStore = (
  db: Database,
  truth: Pick<People["truth"], "projects">,
  standing: readonly StandingAgent[] = standingAgents(db)
): ReturnType<typeof agentForMatterOf> =>
  agentForMatterOf(standing, truth, (id) => lastActiveWorkerOnMatter(db, id));

/** The assignment an act's session was working on at its instant: its agent, and his words or its matter. */
export interface ActTurn {
  agent: string;
  assignment: string;
  matter: string | null;
  name: string | null;
  said: string | null;
}

/** For each act, the turn of its session (T3's thread) that began last at or before its instant, as `ActTurn`; null when none. One batched join over `turn_by_session`. */
export function actTurnsOf(
  db: Database,
  acts: readonly { at: string; session: string }[]
): (ActTurn | null)[] {
  if (acts.length === 0) {
    return [];
  }
  const rows = db
    .query<ActTurn & { idx: number }, [string]>(
      `with input(idx, session, at) as (
         select key, json_extract(value, '$.session'), json_extract(value, '$.at')
         from json_each(?)
       ),
       matched as (
         select i.idx, max(t.id) as turn_id
         from input i
         join turn t on t.session = i.session and t.started_at <= i.at and ${AGENT_SERVICE_RUN}
         group by i.idx
       )
       select m.idx, t.agent_id as agent, t.assignment_id as assignment, s.matter_id as matter, g.name, s.said
       from matched m
       join turn t on t.id = m.turn_id
       join assignment s on s.id = t.assignment_id
       join agent g on g.id = t.agent_id`
    )
    .all(JSON.stringify(acts.map(({ at, session }) => ({ at, session }))));
  const out: (ActTurn | null)[] = Array.from(
    { length: acts.length },
    () => null
  );
  for (const { idx, ...turn } of rows) {
    out[idx] = turn;
  }
  return out;
}

/** What the agent service did with each of `asks` (`agent_change`), by ask id, in one query. */
export function agentChangesOf(db: Database, asks: readonly string[]) {
  const out = new Map<
    string,
    { agent_id: string | null; applied_at: string; error: string | null }
  >();
  if (asks.length === 0) {
    return out;
  }
  const rows = db
    .query<
      {
        agent_id: string | null;
        applied_at: string;
        ask: string;
        error: string | null;
      },
      [string]
    >(
      "select ask, agent_id, applied_at, error from agent_change where ask in (select value from json_each(?))"
    )
    .all(JSON.stringify(asks));
  for (const { ask, ...row } of rows) {
    out.set(ask, row);
  }
  return out;
}

/** Whether the queued event `eventId` was handed to a turn: settled (only a turn it was handed to settles it), or handed to one still open. */
export function isEventHandedToTurn(db: Database, eventId: string) {
  const rows = db
    .query<
      {
        assignment_id: string;
        consumed_at: string | null;
        dropped_at: string | null;
        received_at: string;
      },
      [string]
    >(
      "select assignment_id, received_at, consumed_at, dropped_at from event where event_id = ?"
    )
    .all(eventId);
  if (rows.length === 0) {
    return false;
  }
  if (rows.some((r) => r.consumed_at !== null || r.dropped_at !== null)) {
    return true;
  }
  const check = db.query<{ n: number }, [string, string]>(
    "select 1 as n from turn_input i join turn t on t.id = i.turn_id where i.source = 'event' and i.ref = ? and t.assignment_id = ? limit 1"
  );
  return rows.some(
    (r) => check.get(`${eventId}@${r.received_at}`, r.assignment_id) !== null
  );
}

/** The event ids from `eventIds` already recorded in `event`, using `event_by_event_id`. */
export function seenEventIdsOf(db: Database, eventIds: readonly string[]) {
  if (eventIds.length === 0) {
    return new Set<string>();
  }
  return new Set(
    db
      .query<{ event_id: string }, [string]>(
        "select event_id from event where event_id in (select value from json_each(?1))"
      )
      .all(JSON.stringify(eventIds))
      .map((r) => r.event_id)
  );
}

/** Whether `eventId` was already queued for any assignment of `assignmentId`'s agent, using `event_by_event_id`. */
export const isEventHandedToAssignment = (
  db: Database,
  eventId: string,
  assignmentId: string
) =>
  db
    .query<{ n: number }, [string, string]>(
      "select 1 as n from event e join assignment s on s.id = e.assignment_id where e.event_id = ?1 and s.agent_id = (select agent_id from assignment where id = ?2)"
    )
    .get(eventId, assignmentId) !== null;

export const activeAgentIdForBrief = (
  db: Database,
  brief: string,
  except = ""
): string | undefined =>
  db
    .query<{ id: string }, [string, string]>(
      "select id from agent where status = 'active' and brief = ? and id != ? limit 1"
    )
    .get(brief, except)?.id;

export const openAssignmentsOfStoppedAgents = (
  db: Database,
  matter: string
): { id: string }[] =>
  db
    .query<{ id: string }, [string]>(
      "select s.id from assignment s join agent a on a.id = s.agent_id where a.status = 'stopped' and s.closed_at is null and s.matter_id = ?"
    )
    .all(matter);

export const firstThreadEntryOfTurn = (
  db: Database,
  turn: number
): { askKey: string | null; id: number } | null =>
  db
    .query<{ askKey: string | null; id: number }, [number]>(
      "select id, ask_key as askKey from thread_entry where turn_id = ? order by id limit 1"
    )
    .get(turn);

export const unsettledInactiveAgentTurns = (
  db: Database
): { cause: string; id: number }[] =>
  db
    .query<{ cause: string; id: number }, []>(
      "select t.id, t.cause from turn t join agent a on a.id = t.agent_id where t.ended_at is null and t.outcome is not null and a.status <> 'active'"
    )
    .all();

export const recoverableAgentTurns = (
  db: Database,
  cutCauses: readonly string[]
): (TurnRow & { runtime: string | null })[] =>
  db
    .query<TurnRow & { runtime: string | null }, [string]>(
      "select t.*, a.runtime from turn t left join agent a on a.id = t.agent_id where t.ended_at is null and (t.outcome is null or t.cause in (select value from json_each(?)))"
    )
    .all(JSON.stringify(cutCauses));

/** A turn's task list as its run last wrote it (`recordTurnPlan`): steps done, of how many, the one it runs now; before a plan, its opening subject with zero steps. */
export const turnPlanOf = (db: Database, turnId: number) =>
  hasTable(db, "turn_plan")
    ? (db
        .query<
          { done: number; running: string | null; total: number },
          [number]
        >("select done, total, running from turn_plan where turn_id = ?")
        .get(turnId) ?? undefined)
    : undefined;

/** The turns that ended at or after `since` (ISO, as every `ended_at` is written), latest ended first, `limit` at most:
 * of every agent, the main session's too. A range on `turn_by_ended`, never a scan of the history. */
export const turnsEndedSince = (db: Database, since: string, limit: number) =>
  db
    .query<TurnRow, [string, number]>(
      `select * from turn where ended_at >= ? and ${AGENT_SERVICE_RUN} order by ended_at desc limit ?`
    )
    .all(since, limit);
