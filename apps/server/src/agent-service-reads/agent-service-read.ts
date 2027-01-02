import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

import type { AgentStatus } from "../core/agent-lifecycle";
import type { AgentRole } from "../core/agent-role";
import { clock, DAY } from "../core/clock";
import { parseJsonWith } from "../core/json";
import type { AgentSelection, SelectionOption } from "../core/model-selection";
import { optionsOf, selectionKeyOf } from "../core/model-selection";
import { off } from "../core/outputs";
import { pathInside } from "../core/path-inside";
import { AGENT_SERVICE_STORE } from "../core/paths";
import { requestedWorkSince, settings } from "../core/settings";
import { openReadOnly } from "../core/sqlite";
import { MAIN_QUESTION } from "../events/events";
import type { AgentHold, StandingAgent } from "../memory/matters/held-matters";
import { scopeSelectionOf } from "../memory/matters/matter-scope";
import type {
  AgentChange,
  OpenedBy,
  WaitFilter,
} from "../records/registered-agent";
import { isWokenOnlyByHisWords } from "../records/registered-agent";
import { builtInOf, withReasoningOf } from "./agent-choices";
import { isOldShape, NOT_MIGRATED } from "./agent-service-shape";
import {
  openAssignmentAgentsOf,
  requestAssignmentsOf,
} from "./owner-request-assignment-reads";
import { StoredWaitSchedule, waitScheduleCursorOf } from "./reminder-schedule";

export { builtInOf } from "./agent-choices";

// Every read of the agent service's store (`LIFE_STATE_DIR/agent-service/agent-service.sqlite`), its rows' shapes and the rules worked out from
// them: the agent service reads through these, and host reads the store read-only (`readAgentServiceStore`), so the agent service off or its store
// unreadable never breaks a read, the report or the status. Only the agent service writes it (`agent-service/store/agent-service-writes.ts`). Readers are
// bounded: active agents (200 at most), a window of days, or one agent's rows.

/** A registered agent's row: an identity and a session. `status` `active` is running while an agent service turn is open, else waiting. */
export interface AgentRow {
  brief: string;
  created_at: string;
  ended_at: string | null;
  folder: string;
  id: string;
  link: string | null;
  model: string | null;
  /** The name he gave it; null until set. */
  name: string | null;
  /** Its model's options as stored (a JSON array of `SelectionOption`); null takes its setting's (`agentSelectionOf`). */
  options: string | null;
  /** How it ended: its last assignment's close; null for one never started. */
  outcome: string | null;
  /** The project id this worker owns across matters (`truth/` project id); null for ordinary workers and standing roles. */
  project: string | null;
  /** Its standing role, one active or stopped at most of each; null for every other agent (a worker). */
  role: AgentRole | null;
  /** The T3 instance it runs on (`ModelSelection.instanceId`). */
  runtime: string;
  session: string | null;
  status: AgentStatus;
  /** When he stopped it; null unless stopped, and for an agent stopped before the column. */
  stopped_at: string | null;
}

/**
 * One execution subject given to an agent: a Matter (`matter_id`, whose durable state and waits live in `matter-log.jsonl`)
 * or a direct non-Matter task (its own wait columns), who opened it and how it closed. Open while `closed_at` is null.
 */
export interface AssignmentRow {
  agent_id: string;
  closed_at: string | null;
  id: string;
  /** The matter he (or a wake claim) chose, by its id when it was opened or re-pointed. Null for direct non-Matter tasks. */
  matter_id: string | null;
  opened_at: string;
  opened_by: OpenedBy;
  /** How it closed, in the agent's words (`finish_assignment`) or the agent service's ("its matter is done"); null for one never started. */
  outcome: string | null;
  /** The reminder of his it judges (`syncReminderWait`): its turns read only and settle that reminder alone. */
  reminder_id: string | null;
  /** His words when he gave it, when he did. */
  said: string | null;
  wait_events: string;
  wait_is_default: number;
  wait_reason: string | null;
  wait_until: string | null;
  /** Why its first turn never began (`endNotStarted`): it was closed, and its matter is free for a new start. */
  why_not_started: string | null;
}

/** An agent turn's row; `ended_at` null while it runs. A turn works on one assignment; an agent runs one turn at a time. */
export interface TurnRow {
  agent_id: string;
  assignment_id: string;
  /** When its runtime reported it under way; null before, and for turns older than the column. */
  begun_at: string | null;
  cause: string;
  /** The context of its last call, in tokens, kept as a record (no decision reads it); null when its runtime gave none. */
  context_used: number | null;
  ended_at: string | null;
  heard_at: string | null;
  id: number;
  /** The assignment’s matter at claim, null before tracking or for unbound work. */
  matter_id: string | null;
  /** The model it ran on, as `<runtime>:<model>` (`default`: the runtime's own), snapshotted at its start; null before the column. */
  model: string | null;
  /** The move it belongs to: a move's notes turn, or its first turn after the commit; null for every other. */
  move: string | null;
  outcome: string | null;
  reminded_at: string | null;
  session: string | null;
  started_at: string;
  /** 1 when the spending stop ended this turn inside (`spendingStopInTurn`), null otherwise. */
  stopped_spending?: number | null;
}

/** A queued event's row: not yet consumed or dropped. */
export interface EventRow {
  event_id: string;
  name: string;
  payload: string;
  received_at: string;
}

/** A main session turn's cause: his words through Ask Life. */
export const MAIN_ASK = "main_ask";

/** A post-update read-only turn's cause: a verified Life host update (`host_updated:<from>><to>`). */
export const HOST_UPDATED_CAUSE = "host_updated";

/** The turns that answer his own words (his ask of the main session, his question to a worker through it): the spending stop never stops them nor counts them. */
export const HIS_ASK_CAUSES = [MAIN_ASK, MAIN_QUESTION];

/** A spend-only turn's cause: Life's compactions of the main session, recorded until 17 Dec 2026. */
export const COMPACTION = "compaction";
/** A turn row's condition for "a turn the agent service ran": every row but a spend-only turn, which only spending reads. */
export const AGENT_SERVICE_RUN = `cause not in ('${COMPACTION}')`;

/** A wake that asks him about a piece of work at its spending stop. */
export const SPENDING_STOP = "spending_stop";

/** The most agents the agent service keeps active: every read of active agents is bounded by it. */
export const MAX_ACTIVE = 200;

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

/** The assignments the agent service opened itself from `since` on: when each closed, and why its first turn never began. */
export const readAutomaticAssignmentsSince = (db: Database, since: string) =>
  db
    .query<
      Pick<AssignmentRow, "closed_at" | "id" | "matter_id" | "why_not_started">,
      [string]
    >(
      "select id, closed_at, matter_id, why_not_started from assignment where opened_by = 'agent_service' and opened_at >= ? order by opened_at"
    )
    .all(since);

export const activeAgents = (db: Database) =>
  db
    .query<AgentRow, [number]>(
      "select * from agent where status = 'active' order by role is null, created_at limit ?"
    )
    .all(MAX_ACTIVE);

export const agentOf = (db: Database, id: string) =>
  db.query<AgentRow, [string]>("select * from agent where id = ?").get(id);

export const assignmentOf = (db: Database, id: string) =>
  db
    .query<AssignmentRow, [string]>("select * from assignment where id = ?")
    .get(id);

/** The open assignments of the active agents, oldest first: what the clock wakes and the polls queue for. */
export const openAssignments = (db: Database) =>
  db
    .query<AssignmentRow, [number]>(
      "select s.* from assignment s where s.closed_at is null and s.agent_id in (select id from agent where status = 'active' order by role is null, created_at limit ?) order by s.opened_at, s.rowid"
    )
    .all(MAX_ACTIVE);

export const focusCursorOf = (id: string): string => `focus:${id}`;

/** Owner controls follow the selected assignment even as a previous turn winds down. */
export const currentAssignmentOf = (
  db: Database,
  id: string,
  isControl = false
): AssignmentRow | null => {
  const focus =
    requestedWorkSince() === undefined
      ? undefined
      : readCursor(db, focusCursorOf(id));
  return db
    .query<AssignmentRow, [string, string, number]>(
      `select s.* from assignment s where s.agent_id = ?1 order by
     (?3 and s.closed_at is null and s.id = ?2) desc,
     s.id = (select assignment_id from turn where agent_id = ?1 and ended_at is null) desc,
     s.closed_at is not null, s.id = ?2 desc,
     case when s.closed_at is null then s.opened_at end, s.opened_at desc limit 1`
    )
    .get(id, focus ?? "", Number(isControl));
};

/** The open assignments of agent `id`, oldest first. */
export const openAssignmentsOf = (db: Database, id: string) =>
  db
    .query<AssignmentRow, [string]>(
      "select * from assignment where agent_id = ? and closed_at is null order by opened_at, rowid"
    )
    .all(id);

/** Resolves an active non-role worker agent and its open assignment for a T3 session `threadId`. */
export function resolveActiveWorkerBySession(
  db: Database,
  threadId: string
): { agent: AgentRow; assignment: AssignmentRow } | undefined {
  const byTurn = db
    .query<{ agent_id: string; assignment_id: string }, [string]>(
      `select t.agent_id, t.assignment_id
       from turn t
       join agent a on a.id = t.agent_id
       where t.session = ? and a.status = 'active'
       order by t.id desc limit 1`
    )
    .get(threadId);
  const direct = db
    .query<AgentRow, [string]>(
      "select * from agent where session = ? and status = 'active' limit 1"
    )
    .get(threadId);
  const agent =
    (byTurn
      ? db
          .query<AgentRow, [string]>(
            "select * from agent where id = ? and status = 'active' limit 1"
          )
          .get(byTurn.agent_id)
      : null) ?? direct;
  if (!agent || agent.role !== null) {
    return undefined;
  }
  const fromTurn =
    byTurn && byTurn.agent_id === agent.id
      ? assignmentOf(db, byTurn.assignment_id)
      : null;
  const assignment =
    fromTurn && fromTurn.closed_at === null
      ? fromTurn
      : openAssignmentsOf(db, agent.id).at(0);
  if (!assignment || assignment.closed_at !== null) {
    return undefined;
  }
  return { agent, assignment };
}

/** How many matters agent `id` holds open besides `matterId`: the "+2" of its label and its session's title. */
export function otherMatterCountOf(
  db: Database,
  id: string,
  matterId: string | null | undefined
): number {
  const held = new Set(
    openAssignmentsOf(db, id).flatMap((s) => s.matter_id ?? [])
  );
  held.delete(matterId ?? "");
  return held.size;
}

/** Agent `agent`'s own open assignment (no matter_id and no anchors), the first opened: where its role's work goes. */
export const ownAssignmentOf = (db: Database, agent: string) =>
  db
    .query<{ id: string }, [string]>(
      "select id from assignment where agent_id = ? and closed_at is null and matter_id is null and id not in (select assignment_id from anchor) order by opened_at limit 1"
    )
    .get(agent)?.id;

/** An assignment's last turns, newest first: enough for its last one and a run of failures. */
export const previousWorkerSessionOf = (db: Database, id: string) =>
  db
    .query<{ session: string | null }, [string]>(
      `select session from turn where assignment_id = ? and begun_at is not null and ${AGENT_SERVICE_RUN} order by id desc limit 1`
    )
    .get(id)?.session;

export const lastTurns = (db: Database, id: string, n = 4) =>
  db
    .query<TurnRow, [string, number]>(
      `select * from turn where assignment_id = ? and ${AGENT_SERVICE_RUN} order by id desc limit ?`
    )
    .all(id, n);

/**
 * When assignment `id`'s last turn before turn `before` (any, when none) that ran to its end ended: a turn cut by a
 * restart or failed saw nothing through, so what it was shown is new again (the deadline sweep's since-line, his marks).
 */
export const lastSweptEnd = (db: Database, id: string, before?: number) =>
  db
    .query<{ ended_at: string }, [string, number]>(
      "select ended_at from turn where assignment_id = ? and id < ? and ended_at is not null and coalesce(outcome, '') not in ('cut', 'failed') order by id desc limit 1"
    )
    .get(id, before ?? Number.MAX_SAFE_INTEGER)?.ended_at;

export const turnOf = (db: Database, id: number) =>
  db.query<TurnRow, [number]>("select * from turn where id = ?").get(id);

/** The agent service turn running now for an agent, if any: its session takes one turn at a time. */
export const openTurn = (db: Database, id: string) =>
  db
    .query<TurnRow, [string]>(
      "select * from turn where agent_id = ? and ended_at is null"
    )
    .get(id);

/** An assignment's queued events, oldest first. */
export const queuedEvents = (db: Database, id: string) =>
  db
    .query<EventRow, [string]>(
      "select event_id, name, payload, received_at from event where assignment_id = ? and consumed_at is null and dropped_at is null order by rowid"
    )
    .all(id);

/** An exact assignment-scoped event row frozen at selection and revalidated before dispatch. */
export interface SelectedEvent {
  assignmentId: string;
  eventId: string;
  name: string;
  payload: string;
  receivedAt: string;
  rowid: number;
}

/** Freezes the exact queued event rows currently pending for `assignmentId`, oldest first. */
export const selectQueuedEvents = (
  db: Database,
  assignmentId: string
): SelectedEvent[] =>
  db
    .query<EventRow & { rowid: number }, [string]>(
      "select rowid, event_id, name, payload, received_at from event where assignment_id = ? and consumed_at is null and dropped_at is null order by rowid"
    )
    .all(assignmentId)
    .map((r) => ({
      assignmentId,
      eventId: r.event_id,
      name: r.name,
      payload: r.payload,
      receivedAt: r.received_at,
      rowid: r.rowid,
    }));

/** Whether `a` is active and its assignment `s` open: only then does a wait of `s` stand. */
export const isWaiting = (a: AgentRow, s: AssignmentRow) =>
  a.status === "active" && s.closed_at === null;

export const filtersOf = (s: Pick<AssignmentRow, "wait_events">) =>
  JSON.parse(s.wait_events) as WaitFilter[];

/** The agent wait an active agent still holds for this assignment, flagged when it is the default; none for an agent woken only by his words. */
export const agentWaitOf = (a: AgentRow, s: AssignmentRow) =>
  isWaiting(a, s) &&
  s.wait_until !== null &&
  s.wait_until.length > 0 &&
  !isWokenOnlyByHisWords(a.role)
    ? {
        events: filtersOf(s),
        isDefault: s.wait_is_default === 1,
        reason: s.wait_reason ?? "(the reason was not recorded)",
        until: s.wait_until,
      }
    : null;

/** Agent `a`'s home in his agents repo (`agentsRepo`): its folder when that sits in the repo, else none. Its rules and know-how live there. */
export const agentHomeOf = (agentsRepo: string, a: Pick<AgentRow, "folder">) =>
  pathInside(agentsRepo, a.folder) ? a.folder : null;

/** Which assignment owns card `d`: delegates to `requestAssignmentsOf` (durable Matter subject routing, else its line's assignment, else legacy asker's first assignment; none for a card no registered agent asked). */
export const assignmentOfOwnerRequest = (
  db: Database,
  d: { agent?: string; assignment?: string; id: string; matter?: string }
) => requestAssignmentsOf(db, [d]).get(d.id) ?? null;

/**
 * Where each of `cards` (his open ones) stands with the agent service, by its id: the open assignment that owns it
 * (`requestAssignmentsOf`, durable Matter routing and legacy cards included) and that assignment's agent, its holder, whoever asked it; none for a card
 * no open assignment owns. The one read of a card's holder: the open requests show it, and an agent's read finds its open card
 * by its assignment. Batched across `cards`.
 */
export const requestOwnersOf = (
  db: Database,
  cards: readonly {
    agent?: string;
    assignment?: string;
    id: string;
    matter?: string;
  }[]
): Record<string, { assignment: string; holder: string }> => {
  const owners = requestAssignmentsOf(db, cards);
  if (owners.size === 0) {
    return {};
  }
  const open = openAssignmentAgentsOf(db, owners.values());
  return Object.fromEntries(
    cards.flatMap((d) => {
      const id = owners.get(d.id);
      if (id === undefined || id === "") {
        return [];
      }
      const holder = open.get(id);
      return holder === undefined || holder === ""
        ? []
        : [[d.id, { assignment: id, holder }]];
    })
  );
};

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

/** The matter steps assignment `id` was shown, by records and packets of its turns that ended unfailed (`turn_input`). */
export const handedSteps = (db: Database, id: string) =>
  new Set(
    db
      .query<{ ref: string }, [string]>(
        "select i.ref from turn_input i join turn t on t.id = i.turn_id where t.assignment_id = ? and i.source = 'step' and i.applied_at is not null"
      )
      .all(id)
      .map((r) => r.ref)
  );

/** An event's ref in the turn-input ledger, of event row alias `e`: its id and when it came (a given-back one comes again anew). */
export const eventRefOf = (e: string) =>
  `${e}.event_id || '@' || ${e}.received_at`;

export const readCursor = (db: Database, name: string): string | null =>
  db
    .query<{ value: string }, [string]>(
      "select value from cursor where name = ?"
    )
    .get(name)?.value ?? null;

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

/** Whether turn `id` was handed any event (`turn_input`): its wake was not its own time alone. */
export const hasEventInput = (db: Database, id: number) =>
  db
    .query(
      "select 1 from turn_input where turn_id = ? and source = 'event' limit 1"
    )
    .get(id) !== null;

/** How many turns event row alias `e` was handed (`turn_input`), as SQL. */
export const handedCountOf = (e: string) =>
  `(select count(*) from turn_input i join turn t on t.id = i.turn_id where i.source = 'event' and i.ref = ${eventRefOf(e)} and t.assignment_id = ${e}.assignment_id)`;

/** Whether any of `rowids` is still queued (`consumed_at is null and dropped_at is null`) and never handed to a turn. */
export const hasUnhandedEvent = (
  db: Database,
  rowids: readonly number[]
): boolean =>
  rowids.length > 0 &&
  db
    .query(
      `select 1 from event where rowid in (select value from json_each(?)) and consumed_at is null and dropped_at is null and ${handedCountOf("event")} = 0`
    )
    .get(JSON.stringify(rowids)) !== null;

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

/** The active worker that owns `project`, or undefined when none does. */
export const activeProjectOwnerOf = (
  db: Database,
  project: string
): string | undefined =>
  db
    .query<{ id: string }, [string]>(
      "select id from agent where project = ? and status = 'active' limit 1"
    )
    .get(project)?.id;

/** How long an ended agent's subject is read for the hold rule (bounded read). */
export const HOLD_DAYS = 90;

/** Matter assignments (`matter_id`), open or closed in `HOLD_DAYS`. */
const HELD_ROWS =
  "select s.rowid as seq, a.rowid as agent, a.id as agent_id, a.status, s.matter_id, s.closed_at, s.opened_by, s.outcome, s.why_not_started from assignment s join agent a on a.id = s.agent_id where s.matter_id is not null and (s.closed_at is null or s.closed_at >= ?1)";
const heldSince = () =>
  new Date(clock().getTime() - HOLD_DAYS * DAY).toISOString();

/** Matters registered agents hold, as facts (`AgentHold`), keyed by `matterId`. */
export const heldByAgents = (db: Database): AgentHold[] =>
  db
    .query<
      Pick<AgentRow, "status"> &
        Pick<
          AssignmentRow,
          | "closed_at"
          | "matter_id"
          | "opened_by"
          | "outcome"
          | "why_not_started"
        > & { agent_id: string; matter_id: string },
      [string]
    >(`${HELD_ROWS} order by agent, seq`)
    .all(heldSince())
    .map((r) => ({
      agent: r.agent_id,
      closedAt: r.closed_at,
      matterId: r.matter_id,
      openedBy: r.opened_by,
      outcome: r.outcome,
      status: r.status,
      whyNotStarted: r.why_not_started,
    }));

/** Cheap stamp of `heldByAgents` for the open requests' cache key. */
export const heldStampOf = (db: Database) =>
  JSON.stringify(
    db
      .query<unknown, [string]>(
        `select count(*), max(seq), max(agent), max(closed_at) from (${HELD_ROWS})`
      )
      .values(heldSince())
  );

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

/** The newest worker (no role) registered on `brief`, with why its newest assignment's first turn never began, if it did not. None ever: null. */
/** Newest worker registered on `brief` with an off-matter assignment (used by `roleStartBlockOf` to stop orphan-retry loops without blocking a matter worker's one retry). */
export const newestWorkerOn = (
  db: Database,
  brief: string
): (AgentRow & Pick<AssignmentRow, "why_not_started">) | null =>
  db
    .query<AgentRow & Pick<AssignmentRow, "why_not_started">, [string]>(
      "select a.*, s.why_not_started from agent a left join assignment s on s.agent_id = a.id where a.brief = ? and a.role is null and s.matter_id is null order by a.created_at desc, s.opened_at desc limit 1"
    )
    .get(brief);

/** What the agent service did with an ask of his (`change_registered_agent`): the agent it touched, or why it refused; null until applied. */
export const agentChangeOf = (db: Database, ask: string) =>
  db
    .query<
      { agent_id: string | null; applied_at: string; error: string | null },
      [string]
    >("select agent_id, applied_at, error from agent_change where ask = ?")
    .get(ask);

/**
 * What the agent service did with a start (`change_registered_agent`), as facts: the ask's `agent_change` row and, for its agent,
 * the assignment it opened or found (on a matter, its agent's newest on it; else the agent's own), its agent's
 * newest session and that assignment's first turn, each null until written.
 */
export function readStartFacts(
  db: Database,
  ask: string,
  { matter }: { matter?: string } = {}
) {
  const change = agentChangeOf(db, ask);
  const id = change?.agent_id;
  const assignment =
    (id !== undefined && id !== null && id !== ""
      ? db
          .query<AssignmentRow, [string, string | null]>(
            "select * from assignment where agent_id = ?1 and iif(?2 is null, matter_id is null and id not in (select assignment_id from anchor), matter_id = ?2) order by closed_at is not null, opened_at desc limit 1"
          )
          .get(id, matter ?? null)
      : null) ?? null;
  const one = <T>(sql: string, key?: string | null) =>
    (key !== undefined && key !== null && key.length > 0
      ? db.query<T, [string]>(sql).get(key)
      : null) ?? null;
  return {
    agent:
      id !== undefined && id !== null && id.length > 0 ? agentOf(db, id) : null,
    assignment,
    change,
    session: one<{ link: string; ref: string; started_at: string }>(
      "select ref, link, started_at from session where agent_id = ? order by rowid desc limit 1",
      id
    ),
    turn: one<{ begun_at: string | null }>(
      `select begun_at from turn where assignment_id = ? and ${AGENT_SERVICE_RUN} order by id limit 1`,
      assignment?.id
    ),
  };
}

/** A built-in default as a setting reads (`model`, not the constant's `modelId`). */
const selectionOfBuiltIn = (b: ReturnType<typeof builtInOf>) =>
  b && { instanceId: b.instanceId, model: b.modelId, options: b.options };

/** A setup tap binds only T3's primary instance (its driver id). Never search across providers after that tap. */
function settingOf(role?: AgentRole | null) {
  const service = settings().agentService;
  const explicit =
    (role === "main" ? service?.roleSelections?.main : undefined) ??
    service?.defaultSelection;
  if (explicit) return explicit;
  const provider = service?.setupProvider;
  if (!provider) return selectionOfBuiltIn(builtInOf());
  return provider === "none"
    ? undefined
    : {
        instanceId: provider,
        model: undefined,
        options: undefined,
        setupProvider: provider,
      };
}

type NamedSelection = {
  instanceId: string;
  model?: string | undefined;
  options?: SelectionOption[] | undefined;
};

function resolvedModelAndOptionsOf(
  c: Pick<AgentChange, "model" | "options">,
  instanceId: string,
  named: NamedSelection[]
): { model: string | null; options?: SelectionOption[] } {
  const own = settings().agentService?.instanceDefaults?.[instanceId];
  const model =
    c.model ??
    named.find((n) => typeof n.model === "string")?.model ??
    own?.model;
  const builtIn = model === undefined ? builtInOf(instanceId) : undefined;
  const options =
    c.options ??
    named.find((n) => n.options !== undefined)?.options ??
    own?.options ??
    builtIn?.options;
  return {
    model: model ?? builtIn?.modelId ?? null,
    ...(options ? { options } : {}),
  };
}

function setupProviderFor(
  set: ReturnType<typeof settingOf>,
  scoped: ReturnType<typeof scopeSelectionOf>,
  instanceId: string
) {
  return set &&
    "setupProvider" in set &&
    !scoped &&
    set.instanceId === instanceId
    ? { setupProvider: set.setupProvider }
    : {};
}

/**
 * What a start or a turn runs on: the instance it names (`runtime`), else its matter's scope's choice
 * (`scopeSelectionOf` over `scope`), else its role's setting, else the default, else his built-in default; none when
 * nothing is set or listed. Its model and options: its own, else its scope's choice on the same instance, else the
 * role's or default setting's on it, else his `instanceDefaults` for it, else his built-in default for it.
 */
export function selectionOf(
  c: Pick<AgentChange, "model" | "options" | "runtime"> & {
    role?: AgentRole | null;
    scope?: readonly string[];
  }
): AgentSelection | undefined {
  const scoped = scopeSelectionOf(c.scope ?? []);
  const set = settingOf(c.role);
  const instanceId = c.runtime ?? scoped?.instanceId ?? set?.instanceId;
  if (instanceId === undefined || instanceId === "") {
    return undefined;
  }
  const named: NamedSelection[] = [scoped, set].filter(
    (n): n is NonNullable<typeof n> =>
      n !== undefined && n.instanceId === instanceId
  );
  return {
    instanceId,
    ...setupProviderFor(set, scoped, instanceId),
    ...resolvedModelAndOptionsOf(c, instanceId, named),
  };
}

/** The T3 instance a start runs on (`selectionOf`); none when nothing is set. */
export const runtimeOf = (
  c: Pick<AgentChange, "runtime"> & { role?: AgentRole | null }
) => selectionOf(c)?.instanceId;

/** What agent `a` runs on for work in `scope` (`selectionOf`): its instance, its own model and options, else what its scope's choice, its role's or the default setting names on that instance, else his `instanceDefaults` for it, else his built-in default, else the instance's default. */
export function agentSelectionOf(
  a: Pick<AgentRow, "model" | "options" | "role" | "runtime">,
  scope?: readonly string[]
): AgentSelection {
  return selectionOf({
    model: a.model ?? undefined,
    options: optionsOf(a.options),
    role: a.role,
    runtime: a.runtime,
    scope,
  }) as AgentSelection;
}

/** The reasoning the main session runs at when nothing he set names one (`withReasoningOf`): his default, medium. */
const MAIN_REASONING = "medium";

/**
 * Whether standing main agent `agent` (`id`, `runtime`) is currently held on `runtime` by a completed explicit
 * `hand_over` recorded at or after the current configured selection `desired` was last seen in `role_runtime_seen`.
 * Once the configured selection changes, this returns false so a new pending or failed switch is never masked by an
 * older handover.
 */
export function isActiveMainHandOver(
  db: Database,
  agent: Pick<AgentRow, "id" | "runtime">,
  desired: AgentSelection | undefined = selectionOf({ role: "main" })
): boolean {
  const desiredKey = desired ? selectionKeyOf(desired) : "none";
  return (
    db
      .query<{ found: number }, [string, string, string]>(
        `select 1 as found from move m join role_runtime_seen r on r.role = 'main'
     where m.agent_id = ? and m.assignment_id is null and m.to_runtime = ?
     and r.runtime = ? and m.asked_at >= r.seen_at and m.ask not like 'setting:%'
     and m.moved_at is not null and m.failed is null limit 1`
      )
      .get(agent.id, agent.runtime, desiredKey) !== null
  );
}

/**
 * What a turn of agent `a` on work in `scope` runs on: its selection (`agentSelectionOf`), the main session at his
 * default `medium` reasoning when nothing he set names one and T3 offers it (case main-session-quick). Shown as it runs.
 */
export function runSelectionOf(
  a: Pick<AgentRow, "model" | "options" | "role" | "runtime">,
  scope?: readonly string[],
  standing?: { db: Database; id: string }
): AgentSelection {
  const own = agentSelectionOf(a, scope);
  if (a.role !== "main") return own;
  // A previous main session may still stand while a setup change waits for sign-in.
  const service = settings().agentService;
  if (
    service?.setupProvider &&
    !service.defaultSelection &&
    !service.roleSelections?.main
  ) {
    // An explicit switch after this setting took effect wins. Never mistake the previous
    // session, a pending switch or a rolled-back move for a new account choice.
    const isSwitched =
      standing !== undefined &&
      a.runtime !== service.setupProvider &&
      isActiveMainHandOver(standing.db, {
        id: standing.id,
        runtime: a.runtime,
      });
    if (!isSwitched) {
      own.setupProvider = service.setupProvider;
    }
  }
  return withReasoningOf(own, MAIN_REASONING);
}

/** What a turn of agent `a` on work in `scope` runs on, as the price table names it (`core/prices.ts`): `<instance>:<model>`, `default` for the instance's own. */
export const turnModelOf = (
  a: Pick<AgentRow, "model" | "options" | "role" | "runtime">,
  scope?: readonly string[]
) => `${a.runtime}:${agentSelectionOf(a, scope).model ?? "default"}`;

/** A line a scheduled task or a session posted for the report (`bun life agent-service report-line`): one per source per day. */
export interface ReportLine {
  day: string;
  line: string;
  link: string | null;
  source: string;
}

/** The report lines posted since `since` (the last report), by day. */
export const reportLinesSince = (db: Database, since: string) =>
  db
    .query<ReportLine, [string]>(
      "select source, day, line, link from report_line where posted_at > ? order by day, source"
    )
    .all(since);

/** What reading the agent service's store gave: nothing while the agent service is off, why when it could not be read. */
export type AgentServiceRead<T> =
  | { state: "off" }
  | { state: "unreadable"; why: string }
  | { state: "ok"; value: T };

/** A missing store reads as `empty`. Off and unreadable stores return distinct states. */
export function readAgentServiceStore<T>(
  read: (db: Database) => T,
  empty: T,
  // A history read (spending) reads the store even while the agent service is off.
  isEvenOff = false
): AgentServiceRead<T> {
  if (off("agentService") !== undefined && !isEvenOff) {
    return { state: "off" };
  }
  if (!existsSync(AGENT_SERVICE_STORE)) {
    return { state: "ok", value: empty };
  }
  let db: Database | undefined;
  try {
    db = openReadOnly(AGENT_SERVICE_STORE);
    if (isOldShape(db)) {
      return { state: "unreadable", why: NOT_MIGRATED };
    }
    return { state: "ok", value: read(db) };
  } catch (e) {
    return { state: "unreadable", why: (e as Error).message };
  } finally {
    db?.close();
  }
}

/** Whether the agent service has queued the event `eventId` for assignment `id` (`queued`) and then started a turn for it (`woken`, with `by` the agent of the first turn of cause `answer` begun after), else `not_yet`. */
export function eventHeard(
  db: Database,
  id: string,
  eventId: string
): { by?: string; told: "not_yet" | "queued" | "woken" } {
  const e = db
    .query<{ received_at: string }, [string, string]>(
      "select received_at from event where assignment_id = ? and event_id = ?"
    )
    .get(id, eventId);
  if (!e) {
    return { told: "not_yet" };
  }
  const t = db
    .query<{ agent_id: string }, [string, string]>(
      "select agent_id from turn where assignment_id = ? and cause = 'answer' and started_at >= ? order by started_at limit 1"
    )
    .get(id, e.received_at);
  return t ? { by: t.agent_id, told: "woken" } : { told: "queued" };
}
