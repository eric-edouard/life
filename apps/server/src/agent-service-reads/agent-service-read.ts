import type { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { AgentStatus } from "../core/agent-lifecycle";
import type { AgentRole } from "../core/agent-role";
import { clock, DAY } from "../core/clock";
import { off } from "../core/outputs";
import { pathInside } from "../core/path-inside";
import { AGENT_SERVICE_STORE, LIFE_STATE_DIR } from "../core/paths";
import { slashed } from "../core/platform";
import { settings } from "../core/settings";
import { openReadOnly } from "../core/sqlite";
import { COMPLAINT_RECEIVED, MAIN_QUESTION } from "../events/events";
import type { AgentHold, StandingAgent } from "../memory/matters/held-matters";
import type { BeingFixed } from "../memory/owner-requests/requests-for-owner";
import type { SubmittedRequestForOwner } from "../memory/owner-requests/submitted-request-events";
import { runtimeOfEngine } from "../models/llm";
import type {
  AgentChange,
  OpenedBy,
  WaitFilter,
} from "../records/registered-agent";
import { isWokenOnlyByHisWords } from "../records/registered-agent";
import { hasTable, isOldShape, NOT_MIGRATED } from "./agent-service-shape";
import {
  openAssignmentAgentsOf,
  requestAssignmentsOf,
} from "./owner-request-assignment-reads";

// Every read of the agent service's store (`LIFE_STATE_DIR/desk/desk.sqlite`), its rows' shapes and the rules worked out from
// them: the agent service reads through these, and host reads the store read-only (`readAgentServiceStore`), so the agent service off or its store
// unreadable never breaks a read, the report or the status. Only the agent service writes it (`agent-service/store/agent-service-writes.ts`). Readers are
// bounded: active agents (50 at most), a window of days, or one agent's rows.

/** A registered agent's row: an identity and a session. `status` `active` is running while an agent service turn is open, else waiting. */
export interface AgentRow {
  brief: string;
  created_at: string;
  effort: string | null;
  ended_at: string | null;
  folder: string;
  id: string;
  link: string | null;
  model: string | null;
  /** The name he gave it; null until set. */
  name: string | null;
  /** How it ended: its last assignment's close; null for one never started. */
  outcome: string | null;
  /** Its standing role, one active or stopped at most of each; null for every other agent (a worker). */
  role: AgentRole | null;
  runtime: string;
  session: string | null;
  status: AgentStatus;
  /** When he stopped it; null unless stopped, and for an agent stopped before the column. */
  stopped_at: string | null;
}

/**
 * One subject given to one agent: its anchors (none: the agent's own, its listening), its wait, its notes file, who
 * opened it and how it closed. Open while `closed_at` is null.
 */
export interface AssignmentRow {
  agent_id: string;
  closed_at: string | null;
  id: string;
  /** The matter he (or the hand-out) chose, by its id when it was opened or re-pointed: the finder's tie-breaker between matters sharing its anchors (`matterFinderOf`'s `prefer`). Null: none chosen (an agent's own, or opened before 21 Nov 2026), or an id a re-group has since replaced. */
  matter_id: string | null;
  /** Where its notes are: a file in his agents repo (`desk.agentsRepo`), else under the agent service's folders. */
  notes_path: string;
  opened_at: string;
  opened_by: OpenedBy;
  /** How it closed, in the agent's words (`finish_assignment`) or the agent service's ("its matter is done"); null for one never started. */
  outcome: string | null;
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

/** The turns that answer his own words (his ask of the main session, his question to a worker through it): the spending stop never stops them nor counts them. */
export const HIS_ASK_CAUSES = [MAIN_ASK, MAIN_QUESTION];

/** A spend-only turn's causes: Life's compaction of a session (a claimed turn, `runCompactionTurn`), his own run of it on his Mac (`recordSpendTurn`). */
export const COMPACTION = "compaction";
export const CONTINUED_ON_MAC = "continued_on_mac";
/** A turn row's condition for "a turn the agent service ran": every row but a spend-only turn, which only spending reads. */
export const AGENT_SERVICE_RUN = `cause not in ('${COMPACTION}', '${CONTINUED_ON_MAC}')`;

/** A wake that asks him about a piece of work at its spending stop. */
export const SPENDING_STOP = "spending_stop";

/** The most agents the agent service keeps active, and of each other kind a read lists: every read of them is bounded by it. */
export const MAX_ACTIVE = 50;

/** Whether the agent service keeps its most agents active: no other is registered then. */
export const isFull = (db: Database) =>
  (db
    .query<{ n: number }, []>(
      "select count(*) as n from agent where status = 'active'"
    )
    .get()?.n ?? 0) >= MAX_ACTIVE;

/** The assignments the agent service opened itself from `since` on: when each closed, and why its first turn never began. */
export const readAutomaticAssignmentsSince = (db: Database, since: string) =>
  db
    .query<
      Pick<AssignmentRow, "closed_at" | "id" | "matter_id" | "why_not_started">,
      [string]
    >(
      "select id, closed_at, matter_id, why_not_started from assignment where opened_by = 'desk' and opened_at >= ? order by opened_at"
    )
    .all(since);

/** The open assignments the agent service opened itself, of active agents, each with when its holder's first turn on it began (`first_begun_at`: after the last turn another agent ran on it, so a moved one counts from its new holder; null before). Its limit: moved away and back before the other agent ran a turn, it counts from its first holder's old turn again. */
export const readOpenAutomaticAssignmentsForActiveAgents = (db: Database) =>
  db
    .query<AssignmentRow & { first_begun_at: string | null }, []>(
      "select s.*, min(case when t.id > coalesce(o.last, 0) then t.begun_at end) as first_begun_at from agent a cross join assignment s on s.agent_id = a.id and s.closed_at is null and +s.opened_by = 'desk' " +
        "left join (select x.assignment_id, max(x.id) as last from agent b cross join assignment y on y.agent_id = b.id and y.closed_at is null and +y.opened_by = 'desk' cross join turn x on x.assignment_id = y.id and x.agent_id <> y.agent_id where b.status = 'active' group by x.assignment_id) o on o.assignment_id = s.id left join turn t on t.assignment_id = s.id where a.status = 'active' group by s.id"
    )
    .all();

export const activeAgents = (db: Database) =>
  db
    .query<AgentRow, [number]>(
      "select * from agent where status = 'active' order by created_at limit ?"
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
      "select s.* from assignment s where s.closed_at is null and s.agent_id in (select id from agent where status = 'active' order by created_at limit ?) order by s.opened_at, s.rowid"
    )
    .all(MAX_ACTIVE);

/**
 * The assignment agent `id` works on now: its open turn's, else its first open one, else its newest. Each agent has one
 * until the fold (the agents and matters plan, PR 3): the registered agent tools and the agent-level reads take it.
 */
export const currentAssignmentOf = (db: Database, id: string) =>
  db
    .query<AssignmentRow, [string]>(
      "select s.* from assignment s where s.agent_id = ?1 order by s.id = (select assignment_id from turn where agent_id = ?1 and ended_at is null) desc, s.closed_at is not null, case when s.closed_at is null then s.opened_at end, s.opened_at desc limit 1"
    )
    .get(id);

/** The open assignments of agent `id`, oldest first. */
export const openAssignmentsOf = (db: Database, id: string) =>
  db
    .query<AssignmentRow, [string]>(
      "select * from assignment where agent_id = ? and closed_at is null order by opened_at, rowid"
    )
    .all(id);

/** An assignment's last turns, newest first: enough for its last one and a run of failures. */
export const lastTurns = (db: Database, id: string, n = 4) =>
  db
    .query<TurnRow, [string, number]>(
      `select * from turn where assignment_id = ? and ${AGENT_SERVICE_RUN} order by id desc limit ?`
    )
    .all(id, n);

/** Each of assignments `ids`' last `n` turns, newest first, in one windowed read (`turn_by_assignment`). */
export const lastTurnsOf = (
  db: Database,
  ids: readonly string[],
  n: number
): Map<string, TurnRow[]> => {
  const out = new Map<string, TurnRow[]>();
  const rows =
    ids.length === 0
      ? []
      : db
          .query<TurnRow & { nth: number }, [string, number]>(
            `select * from (select t.*, row_number() over (partition by t.assignment_id order by t.id desc) as nth from turn t where t.assignment_id in (select value from json_each(?1)) and ${AGENT_SERVICE_RUN}) where nth <= ?2 order by assignment_id, id desc`
          )
          .all(JSON.stringify([...new Set(ids)]), n);
  for (const { nth: _, ...t } of rows) {
    out.set(t.assignment_id, [...(out.get(t.assignment_id) ?? []), t]);
  }
  return out;
};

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

/** The agent service turn running now for an agent, if any: its session takes one turn at a time. A compaction is no agent service run: only the claim sees it (`openClaimOf`). */
export const openTurn = (db: Database, id: string) =>
  db
    .query<TurnRow, [string]>(
      `select * from turn where agent_id = ? and ended_at is null and cause <> '${COMPACTION}'`
    )
    .get(id);

/** Any open turn row of an agent, a compaction included: what a new claim waits behind. */
export const openClaimOf = (
  db: Database,
  id: string
): Pick<TurnRow, "cause" | "id"> | undefined =>
  db
    .query<Pick<TurnRow, "cause" | "id">, [string]>(
      "select id, cause from turn where agent_id = ? and ended_at is null"
    )
    .get(id) ?? undefined;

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
  isWaiting(a, s) && s.wait_until && !isWokenOnlyByHisWords(a.role)
    ? {
        events: filtersOf(s),
        isDefault: s.wait_is_default === 1,
        reason: s.wait_reason ?? "(the reason was not recorded)",
        until: s.wait_until,
      }
    : null;

const STATE_AGENT_SERVICE_AGENTS = /(?:^|\/)desk\/agents\/(.+)$/;
const ASSIGNMENTS_SUBPATH = /(?:^|\/)(assignments\/.+)$/;
const EXTERNAL_ASSIGNMENT_NOTES = /(?:^|\/)(assignments\/[^/]+\/NOTES\.md)$/;

const isSafeRelative = (rel: string) => {
  const parts = rel.split("/");
  return (
    parts.length > 0 &&
    parts.every((part) => part !== "" && part !== "." && part !== "..")
  );
};

const rehomeUnder = (root: string, rel: string, original: string) => {
  if (!isSafeRelative(rel)) {
    throw new Error(`invalid assignment notes path: ${original}`);
  }
  const candidate = join(root, rel);
  if (pathInside(root, candidate) === null) {
    throw new Error(`invalid assignment notes path: ${original}`);
  }
  return candidate;
};

/**
 * Resolves a stored assignment `notes_path` against the current state dir and `desk.agentsRepo`:
 * state-internal paths (`.../desk/agents/...`) always rehome under `stateDir`, external assignment notes rehome under
 * `agentsRepo` when configured, and relative `assignments/...` paths resolve under `agentsRepo ?? <stateDir>/desk/agents`.
 * Rejects any traversal (empty, `.`, or `..` segments) or path escaping its target root.
 */
export function resolveNotesPath(
  notesPath: string,
  {
    agentsRepo = settings().desk?.agentsRepo,
    stateDir = LIFE_STATE_DIR,
  }: { agentsRepo?: string; stateDir?: string } = {}
) {
  if (!notesPath) {
    return notesPath;
  }
  const normalized = slashed(notesPath);
  const inAgentServiceAgents = STATE_AGENT_SERVICE_AGENTS.exec(normalized);
  if (inAgentServiceAgents?.[1]) {
    return rehomeUnder(
      join(stateDir, "desk", "agents"),
      inAgentServiceAgents[1],
      notesPath
    );
  }
  if (!isAbsolute(notesPath) && normalized.startsWith("assignments/")) {
    return rehomeUnder(
      agentsRepo ?? join(stateDir, "desk", "agents"),
      normalized,
      notesPath
    );
  }
  const underAssignments = ASSIGNMENTS_SUBPATH.exec(normalized);
  if (underAssignments?.[1]) {
    if (!isSafeRelative(underAssignments[1])) {
      throw new Error(`invalid assignment notes path: ${notesPath}`);
    }
    if (
      agentsRepo &&
      pathInside(agentsRepo, notesPath) === null &&
      EXTERNAL_ASSIGNMENT_NOTES.test(normalized)
    ) {
      return rehomeUnder(agentsRepo, underAssignments[1], notesPath);
    }
  }
  return notesPath;
}

/** An assignment's notes, as its file holds them; none before the agent wrote any. */
export const readNotes = (s: Pick<AssignmentRow, "notes_path">) => {
  const path = resolveNotesPath(s.notes_path);
  return path && existsSync(path) ? readFileSync(path, "utf8") : "";
};

/** Agent `a`'s home in his agents repo (`agentsRepo`): its folder when that sits in the repo, else none. Its rules and know-how live there. */
export const agentHomeOf = (agentsRepo: string, a: Pick<AgentRow, "folder">) =>
  pathInside(agentsRepo, a.folder) ? a.folder : null;

/** Which assignment owns card `d`: delegates to `requestAssignmentsOf` (written once when asked, else its line's assignment, else legacy asker's first assignment; none for a card no registered agent asked). */
export const assignmentOfOwnerRequest = (
  db: Database,
  d: { agent?: string; assignment?: string; id: string }
) => requestAssignmentsOf(db, [d]).get(d.id) ?? null;

/**
 * Where each of `cards` (his open ones) stands with the agent service, by its id: the open assignment that owns it
 * (`requestAssignmentsOf`, legacy cards included) and that assignment's agent, its holder, whoever asked it; none for a card
 * no open assignment owns. The one read of a card's holder: the inbox shows it, and an agent's read finds its open card
 * by its assignment. Batched across `cards`.
 */
export const requestOwnersOf = (
  db: Database,
  cards: readonly { agent?: string; assignment?: string; id: string }[]
): Record<string, { assignment: string; holder: string }> => {
  const owners = requestAssignmentsOf(db, cards);
  if (owners.size === 0) {
    return {};
  }
  const open = openAssignmentAgentsOf(db, owners.values());
  return Object.fromEntries(
    cards.flatMap((d) => {
      const id = owners.get(d.id);
      const holder = id ? open.get(id) : undefined;
      return id && holder ? [[d.id, { assignment: id, holder }]] : [];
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

export const readCursor = (db: Database, name: string) =>
  db
    .query<{ value: string }, [string]>(
      "select value from cursor where name = ?"
    )
    .get(name)?.value ?? null;

/** How many turns event row alias `e` was handed (`turn_input`), as SQL. */
export const handedCountOf = (e: string) =>
  `(select count(*) from turn_input i join turn t on t.id = i.turn_id where i.source = 'event' and i.ref = ${eventRefOf(e)} and t.assignment_id = ${e}.assignment_id)`;

/** The standing intention assignment `id` was opened on (its `ins_…` anchor), or undefined: its matter is its `matter_id`. */
export const intentionOf = (db: Database, id: string) =>
  db
    .query<{ step: string }, [string]>(
      "select step from anchor where assignment_id = ? and step like 'ins\\_%' escape '\\' order by rowid limit 1"
    )
    .get(id)?.step;

/** Whether `s` is its agent's own assignment: no matter, no intention. */
export const isOwnAssignmentOf = (
  db: Database,
  s: Pick<AssignmentRow, "id" | "matter_id">
) => !s.matter_id && intentionOf(db, s.id) === undefined;

/** The open assignment on the matter he chose, by its id (`matter_id`), if one is. */
export const openAssignmentOfMatter = (db: Database, matter: string) =>
  db
    .query<AssignmentRow, [string]>(
      "select * from assignment where matter_id = ? and closed_at is null order by opened_at desc limit 1"
    )
    .get(matter);

/** Active worker registered agents (runtime profiles, oldest first): excludes standing system roles (`main`, `caretaker`). */
export const standingAgents = (db: Database): StandingAgent[] =>
  db
    .query<StandingAgent, [number]>(
      "select id, name, role, runtime from agent where status = 'active' and (role is null or role not in ('main', 'caretaker')) order by created_at limit ?"
    )
    .all(MAX_ACTIVE);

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

/** Cheap stamp of `heldByAgents` for the inbox's cache key. */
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
export const agentInRole = (db: Database, role: AgentRole) =>
  db
    .query<AgentRow & Pick<AssignmentRow, "why_not_started">, [string]>(
      "select a.*, s.why_not_started from agent a left join assignment s on s.agent_id = a.id where a.role = ? order by a.status in ('active', 'stopped') desc, a.created_at desc, s.opened_at desc limit 1"
    )
    .get(role);

/** The newest worker (no role) registered on `brief`, with why its newest assignment's first turn never began, if it did not. None ever: null. */
export const newestWorkerOn = (db: Database, brief: string) =>
  db
    .query<AgentRow & Pick<AssignmentRow, "why_not_started">, [string]>(
      "select a.*, s.why_not_started from agent a left join assignment s on s.agent_id = a.id where a.brief = ? and a.role is null order by a.created_at desc, s.opened_at desc limit 1"
    )
    .get(brief);

/** The caretaker's events named `name`, of every caretaker it ever had: one received by one is received for good. */
const caretakerEventsOf = (name: string) =>
  `select e.*, s.closed_at, s.id as assignment from event e join assignment s on s.id = e.assignment_id join agent a on a.id = s.agent_id where a.role = 'caretaker' and e.name = '${name}'`;

/** Where event `eventId` of a caretaker's event named `name` was received (its event row), or null before. */
export const caretakerReceiptOf = (
  db: Database,
  name: string,
  eventId: string
) =>
  db
    .query<{ assignment: string; received_at: string }, [string]>(
      `${caretakerEventsOf(name)} and e.event_id = ?`
    )
    .get(eventId);

/** Where complaint `ask` was received (its receipt: the event row the agent service queued for a caretaker's assignment), or null before. */
export const complaintReceiptOf = (db: Database, ask: string) =>
  caretakerReceiptOf(db, COMPLAINT_RECEIVED, ask);

/**
 * His complaints the caretaker is at work on, in the order received: each received for an assignment still open, its
 * event not dropped, with that assignment and whether it is all that assignment holds. Bounded: the caretaker's open
 * assignments. A few rows: the inbox's key holds them.
 */
export const complaintsAtWork = (db: Database) =>
  db
    .query<
      { alone: number; ask: string; assignment: string; since: string },
      []
    >(
      `select ask, since, assignment, alone from (select e.event_id as ask, e.received_at as since, s.id as assignment, e.dropped_at, count(*) over (partition by s.id) = 1 as alone from agent a cross join assignment s on s.agent_id = a.id and s.closed_at is null cross join event e on e.assignment_id = s.id and e.name = '${COMPLAINT_RECEIVED}' where a.role = 'caretaker') where dropped_at is null order by since, ask`
    )
    .all();

/**
 * His complaints at work (`complaintsAtWork`) as cards show them (`BeingFixed`): each with the newest open card of
 * `cards` its assignment owns (`requestOwnersOf`), its question as the line and its `context`, only when the complaint is
 * all that assignment holds, so a card is never shown on a complaint it may not be about; else both null. The rows and
 * the owners are read in one transaction: one moment of the agent service.
 */
export function beingFixedOf(
  db: Database,
  cards: readonly Pick<
    SubmittedRequestForOwner,
    "agent" | "assignment" | "context" | "id" | "question" | "state"
  >[]
): BeingFixed[] {
  const open = cards.filter((d) => d.state === "open");
  const [atWork, owners] = db.transaction(() => {
    const rows = complaintsAtWork(db);
    return [
      rows,
      rows.some((w) => w.alone) ? requestOwnersOf(db, open) : {},
    ] as const;
  })();
  return atWork.map(({ alone, ask, assignment, since }) => {
    const card = alone
      ? open.findLast((d) => owners[d.id]?.assignment === assignment)
      : undefined;
    return {
      ask,
      context: card?.context || null,
      line: card?.question ?? null,
      since,
    };
  });
}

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
    (id &&
      db
        .query<AssignmentRow, [string, string | null]>(
          "select * from assignment where agent_id = ?1 and iif(?2 is null, matter_id is null and id not in (select assignment_id from anchor), matter_id = ?2) order by closed_at is not null, opened_at desc limit 1"
        )
        .get(id, matter ?? null)) ||
    null;
  const one = <T>(sql: string, key?: string | null) =>
    (key ? db.query<T, [string]>(sql).get(key) : null) ?? null;
  return {
    agent: id ? agentOf(db, id) : null,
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

/**
 * The runtime a start names, else its role's in the agent service's settings (`roleRuntimes`), else the agent service's default, else the
 * engine's own runtime (`runtimeOfEngine`).
 */
export const runtimeOf = (
  c: Pick<AgentChange, "runtime"> & { role?: AgentRole | null }
) =>
  c.runtime ??
  (c.role ? settings().desk?.roleRuntimes?.[c.role] : undefined) ??
  settings().desk?.defaultRuntime ??
  runtimeOfEngine(settings().engine);

/** The model and effort agent `a` runs with: its own, else its runtime's in the agent service's settings, else the runtime's default (none). */
export function modelOf(a: Pick<AgentRow, "effort" | "model" | "runtime">) {
  const runtimes: Partial<Record<string, { effort?: string; model?: string }>> =
    settings().desk?.runtimes ?? {};
  const set = runtimes[a.runtime];
  return {
    effort: a.effort ?? set?.effort ?? null,
    model: a.model ?? set?.model ?? null,
  };
}

/** What a turn of agent `a` runs on, as the price table names it (`core/prices.ts`): `<runtime>:<model>`, `default` for the runtime's own. */
export const turnModelOf = (
  a: Pick<AgentRow, "effort" | "model" | "runtime">
) => `${a.runtime}:${modelOf(a).model ?? "default"}`;

/** A line a scheduled task or a session posted for the report (`bun life desk report-line`): one per source per day. */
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

/**
 * Each assignment's notes file kept outside `state` (his agents repo, `desk.agentsRepo`), read from the store at `path`:
 * what an export carries beside Life's state and a restore puts back (`stage`, `restore`). None for a store without
 * assignments.
 */
export function notesOutsideOf(path: string, state: string) {
  const db = openReadOnly(path);
  try {
    return hasTable(db, "assignment")
      ? db
          .query<Pick<AssignmentRow, "id" | "notes_path">, []>(
            "select id, notes_path from assignment"
          )
          .all()
          .filter((s) => pathInside(state, s.notes_path) === null)
      : [];
  } finally {
    db.close();
  }
}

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
  if (off("desk") && !isEvenOff) {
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
