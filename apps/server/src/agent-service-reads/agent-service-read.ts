import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

import { z } from "zod";

import type { AgentStatus } from "../core/agent-lifecycle";
import type { AgentRole } from "../core/agent-role";
import { clock, DAY } from "../core/clock";
import { parseJsonWith } from "../core/json";
import { off } from "../core/outputs";
import { AGENT_SERVICE_STORE } from "../core/paths";
import { requestedWorkSince } from "../core/settings";
import { openReadOnly } from "../core/sqlite";
import type { AgentHold } from "../memory/matters/held-matters";
import type { OpenedBy } from "../records/registered-agent";
import { isWokenOnlyByHisWords, WaitFilter } from "../records/registered-agent";
import { isOldShape, NOT_MIGRATED } from "./agent-service-shape";
import {
  openAssignmentAgentsOf,
  requestAssignmentsOf,
} from "./owner-request-assignment-reads";

// External host callers still import these four selection helpers through `agent-service-read.ts`.
export {
  agentSelectionOf,
  runSelectionOf,
  runtimeOf,
  selectionOf,
} from "./agent-selection-read";

// Core reads of the agent service's store (`LIFE_STATE_DIR/agent-service/agent-service.sqlite`), its row shapes, and the
// read-only store opener (`readAgentServiceStore`). Domain-specific internal reads live in `turn-event-reads.ts` and `assignment-reads.ts`.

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

/** A spend-only turn's cause: Life's compactions of the main session, recorded until 17 Dec 2026. */
export const COMPACTION = "compaction";
/** A turn row's condition for "a turn the agent service ran": every row but a spend-only turn, which only spending reads. */
export const AGENT_SERVICE_RUN = `cause not in ('${COMPACTION}')`;

/** The most agents the agent service keeps active: every read of active agents is bounded by it. */
export const MAX_ACTIVE = 200;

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

export const turnOf = (db: Database, id: number) =>
  db.query<TurnRow, [number]>("select * from turn where id = ?").get(id);

/** The agent service turn running now for an agent, if any: its session takes one turn at a time. */
export const openTurn = (db: Database, id: string) =>
  db
    .query<TurnRow, [string]>(
      "select * from turn where agent_id = ? and ended_at is null"
    )
    .get(id);

/** Whether `a` is active and its assignment `s` open: only then does a wait of `s` stand. */
export const isWaiting = (a: AgentRow, s: AssignmentRow) =>
  a.status === "active" && s.closed_at === null;

export const filtersOf = (
  s: Pick<AssignmentRow, "wait_events">
): WaitFilter[] =>
  parseJsonWith(s.wait_events, z.array(WaitFilter), "assignment wait_events");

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

export const readCursor = (db: Database, name: string): string | null =>
  db
    .query<{ value: string }, [string]>(
      "select value from cursor where name = ?"
    )
    .get(name)?.value ?? null;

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

/** A line a scheduled task or a session posted for the report (`bun life agent-service report-line`): one per source per day. */
interface ReportLine {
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
    return {
      state: "unreadable",
      why: e instanceof Error ? e.message : String(e),
    };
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
