import type { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { clock } from "../../core/clock";
import type { Embedder } from "../../core/embedder";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { DESK_STORE, DESK_WRITTEN } from "../../core/paths";
import { openWritable } from "../../core/sqlite";
import {
  type AgentRow,
  assignmentOfDecision,
  handedCountOf,
  readCursor,
} from "../../desk-store/desk-read";
import { isOldShape, NOT_MIGRATED } from "../../desk-store/desk-shape";
import {
  HANDED_KINDS,
  type HandedKind,
} from "../../desk-store/desk-turn-reads";
import type { EventChannel } from "../../events/event-channels";
import type { Messaging } from "../../events/events";
import {
  ASK_SPOKEN,
  COMPLAINT_RECEIVED,
  IMPORT_PAUSED,
} from "../../events/events";
import type { AgentQuestion } from "../../memory/decisions/agent-question-lines";
import { askPlaceOf } from "../../memory/memory-files";
import type { LedgerEntry } from "../../records/ledger-entry";
import type { AgentWait, QuietLine } from "../../records/registered-agent";
import { writeDoorFile } from "../door/door-keys";
import type { Runtime } from "../runtimes/contract";

// The desk's store (`LIFE_STATE_DIR/desk/desk.sqlite`, WAL): the one state of the desk. Every rule reads its rows and
// `clock()` (`agent-wait.ts`); nothing about an agent is kept in memory between ticks. Readers are bounded: active
// agents, or one agent's rows. The Life thread's entries are here too (`thread_entry`: one per ask of his to the main
// session, its words and answer blankable in place, the row, its time and `deleted_at` kept), with the work each handed
// on (`handed_work`): never `memory/`, since Life's own words are never read back as his life. Per-matter worker state
// lives in `matter_work` (one row per leased `matter_id`). A new table needs no store step: `SCHEMA` makes it on open.

/** At most one active or stopped agent of each role: the fresh schema's, `stepRoles`' and `stepRoleCheck`'s. */
export const ONE_AGENT_PER_ROLE =
  "create unique index if not exists one_agent_per_role on agent (role) where role is not null and status in ('active', 'stopped')";

/** A move's tables (`desk/door/agent-moves.ts`, the store step `stepMoves`): its row, each runtime's last block, and each agent on pi by the fallback (`desk/runtime-fallback.ts`). */
export const MOVE_TABLES = `
create table if not exists move (
  ask text primary key,
  agent_id text not null,
  assignment_id text,
  to_agent text,
  to_runtime text,
  from_runtime text,
  from_model text,
  from_effort text,
  from_session text,
  from_link text,
  asked_at text not null,
  moved_at text,
  failed_at text,
  failed text
);
create index if not exists move_by_assignment on move (assignment_id);
create index if not exists move_by_agent on move (agent_id);
create table if not exists runtime_block (
  runtime text primary key,
  why text,
  checked_at text not null
);
create table if not exists runtime_fallback (
  agent_id text primary key,
  from_runtime text not null,
  from_model text,
  from_effort text,
  at text not null
);
`;

/** The agents' table: its role is code's one list (`AgentRole`), never a check here, so a new role needs no store step. */
export const AGENT_TABLE = `
create table if not exists agent (
  id text primary key,
  brief text not null,
  runtime text not null,
  folder text not null,
  project text,
  model text,
  effort text,
  session text,
  link text,
  status text not null check (status in ('active', 'stopped', 'handed_over', 'ended')),
  name text,
  role text,
  created_at text not null,
  ended_at text,
  outcome text,
  stopped_at text
);
`;

/** The agents' indexes (`stepRoleCheck` makes them again on the rebuilt table). */
export const AGENT_INDEXES = `
${ONE_AGENT_PER_ROLE};
create index if not exists agent_by_project on agent (project);
create index if not exists agent_by_status on agent (status, ended_at);
`;

/**
 * What each turn was handed, one row a thing (the turn-input ledger): `event`, a queued event (`ref` its
 * `event_id@received_at` on the turn's assignment), at its wake or steered in (`handEventsTo`); `step`, a matter step its
 * packet showed (`matterRecordOf`). `applied_at`: when the turn took it in: an event at once, except his words steered
 * in, applied by the refusal that makes the worker read them (`applyRefusal`); a step once the turn ends unfailed. Kept
 * once settled: an event's rows are how many turns it was handed (`handedCountOf`), a step's what the assignment was
 * shown (`handedSteps`).
 */
/** Who asked each decision, and the spending stops' decisions (`stepDecisionTables` moved them from `card`). */
export const DECISION_TABLES = `create table if not exists decision_owner (
  decision_id text primary key,
  assignment_id text not null
);
create table if not exists spending_stop_decision (
  decision_id text primary key,
  assignment_id text not null,
  turn_id integer not null,
  approve_option text not null,
  asked_at text not null
);
create index if not exists spending_stop_decision_by_assignment on spending_stop_decision (assignment_id, turn_id);`;

export const TURN_INPUT_TABLE = `create table if not exists turn_input (
  turn_id integer not null,
  source text not null check (source in ('event', 'step')),
  ref text not null,
  handed_at text not null,
  applied_at text,
  primary key (turn_id, source, ref)
);
create index if not exists turn_input_by_ref on turn_input (source, ref);`;

/** Per-matter desk work (`#2443`, `stepMatterWork`): binds live worker state directly by `matter_id`. */
export const MATTER_WORK_TABLE = `create table if not exists matter_work (
  matter_id text primary key,
  agent_id text not null,
  session text,
  lease text not null default 'idle' check (lease in ('idle', 'running', 'parked')),
  last_result text,
  last_turn_at text
);
create index if not exists matter_work_by_agent on matter_work (agent_id, lease);`;

export const SCHEMA = `
${AGENT_TABLE}
${AGENT_INDEXES}
create table if not exists assignment (
  id text primary key,
  agent_id text not null,
  opened_at text not null,
  opened_by text not null check (opened_by in ('owner', 'desk')),
  said text,
  wait_events text not null default '[]',
  wait_until text,
  wait_reason text,
  wait_is_default integer not null default 0,
  notes_path text not null,
  plan_done integer,
  plan_total integer,
  plan_now text,
  closed_at text,
  outcome text,
  why_not_started text,
  matter_id text,
  check (closed_at is not null or wait_until is not null)
);
create index if not exists assignment_by_agent on assignment (agent_id, closed_at);
create index if not exists assignment_by_matter on assignment (matter_id);
create table if not exists session (
  agent_id text not null,
  runtime text not null,
  ref text not null,
  link text not null,
  started_at text not null,
  ended_at text,
  why_ended text,
  context_at_first_call integer,
  rules_digest text
);
create table if not exists event (
  assignment_id text not null,
  event_id text not null,
  name text not null,
  payload text not null,
  received_at text not null,
  consumed_at text,
  dropped_at text,
  unique (assignment_id, event_id)
);
create table if not exists turn (
  id integer primary key,
  agent_id text not null,
  assignment_id text not null,
  session text,
  cause text not null,
  started_at text not null,
  begun_at text,
  heard_at text,
  reminded_at text,
  ended_at text,
  outcome text,
  tokens_in integer,
  tokens_cached integer,
  tokens_out integer,
  context_used integer,
  model text,
  move text,
  cost_usd real,
  search_usd real,
  stopped_spending integer
);
create index if not exists turn_by_agent on turn (agent_id, id);
create index if not exists turn_by_assignment on turn (assignment_id, id);
create index if not exists turn_by_ended on turn (ended_at);
${TURN_INPUT_TABLE}
create table if not exists cursor (name text primary key, value text not null);
create table if not exists anchor (
  assignment_id text not null,
  step text not null,
  added_at text not null,
  primary key (assignment_id, step)
);
create index if not exists anchor_by_step on anchor (step);
create index if not exists event_dropped on event (assignment_id, dropped_at) where dropped_at is not null;
create table if not exists report_line (
  source text not null,
  day text not null,
  line text not null,
  link text,
  posted_at text not null,
  primary key (source, day)
);
create index if not exists report_line_by_posted on report_line (posted_at);
create table if not exists agent_change (
  ask text primary key,
  agent_id text,
  error text,
  applied_at text not null
);
create index if not exists agent_change_by_applied on agent_change (applied_at);
${DECISION_TABLES}
create table if not exists main_question (
  id text primary key,
  assignment_id text not null,
  asked_at text not null,
  entry integer,
  words text not null,
  read_at text
);
create table if not exists answerer_event (
  event_id text primary key,
  name text not null,
  payload text not null,
  handed_at text not null
);
create table if not exists thread_entry (
  id integer primary key,
  ask_key text unique,
  asked_at text not null,
  words text,
  screen text,
  turn_id integer,
  answer text,
  error text,
  refs text not null default '[]',
  reactions text not null default '[]',
  answered_at text,
  deleted_at text,
  follows integer
);
create index if not exists thread_entry_by_asked on thread_entry (asked_at);
create table if not exists thread_entry_file (
  entry_id integer not null,
  position integer not null,
  file_id text not null,
  name text not null,
  type text not null,
  primary key (entry_id, position)
);
create index if not exists thread_entry_file_by_file on thread_entry_file (file_id);
create table if not exists handed_work (
  entry_id integer not null,
  assignment_id text not null,
  kind text not null,
  handed_at text not null,
  primary key (entry_id, assignment_id)
);
create index if not exists handed_work_by_kind on handed_work (kind, handed_at);
create index if not exists handed_work_by_assignment on handed_work (assignment_id, handed_at);
create table if not exists quiet_line (
  assignment_id text primary key,
  doing text not null,
  eta text,
  at text not null,
  rev text not null
);
${MATTER_WORK_TABLE}
-- A matter's coding step in T3 Code (\`desk/t3/t3-thread.ts\`): its one thread, Life's last send, and what Life last saw of it.
create table if not exists t3_thread (
  assignment_id text primary key,
  thread_id text not null,
  link text not null,
  sent_at text not null,
  sent_turn integer,
  taken_at text,
  seen text not null default ''
);
-- Life work's one hand-off per ask (\`desk/t3/life-work.ts\`): its thread; \`error\` until T3 confirms it took it.
create table if not exists life_work_handoff (
  key text primary key,
  thread text not null,
  handed_at text not null,
  error text
);
create table if not exists life_work_follow (
  id text primary key,
  what text not null,
  entry integer not null,
  asked_at text not null,
  told_at text
);
${MOVE_TABLES}`;

/** The desk: its store, the runtimes it drives by name, and the message sources it polls (all that are on, unless a test gives its own). */
export interface Desk {
  /** The event channels the desk reads; none given: `EVENT_CHANNELS`. */
  channels?: EventChannel[];
  db: Database;
  /** The wide net's embedder (`matter-net.ts`); none given: voice's (`embedderNow`), null: none. */
  embedder?: Embedder | null;
  runtimes: Record<string, Runtime>;
  sources?: Messaging[];
}

/**
 * Opens (and makes) the desk's store; one of the old shape is refused, never migrated here. Each commit is synced to disk
 * (`synchronous = full`): a card's owner row must survive a crash of the Mac before its card is written.
 */
export function openDesk(path = DESK_STORE) {
  mkdirSync(dirname(path), { recursive: true });
  const db = openWritable(path, 5000, { strict: true });
  db.run("pragma synchronous = full");
  if (isOldShape(db)) {
    db.close();
    throw new Error(NOT_MIGRATED);
  }
  db.run(SCHEMA);
  return db;
}

export const saveCursor = (db: Database, name: string, value: string | null) =>
  value === null
    ? db.run("delete from cursor where name = ?", [name])
    : db.run(
        "insert into cursor (name, value) values (?, ?) on conflict (name) do update set value = excluded.value",
        [name, value]
      );

/** The desk's cursor over the ledger for his complaints (`desk/caretaker/complaint-intake.ts`): how many lines it has read. */
export const COMPLAINTS_CURSOR = "complaints";

/**
 * The desk's cursor over the ledger for his spoken asks (`desk/main-session/spoken-ask-intake.ts`): how many lines it has read, and
 * the asks read that still wait for a place (`waiting`), so one that waits never holds the scan.
 */
const SPOKEN_ASKS_CURSOR = "spoken-asks";
export interface SpokenAsksCursor {
  line: number;
  waiting: string[];
}
export const readSpokenAsksCursor = (db: Database): SpokenAsksCursor =>
  JSON.parse(readCursor(db, SPOKEN_ASKS_CURSOR) ?? '{"line":0,"waiting":[]}');
export const saveSpokenAsksCursor = (db: Database, c: SpokenAsksCursor) =>
  saveCursor(db, SPOKEN_ASKS_CURSOR, JSON.stringify(c));

/**
 * Gives back what assignment `id` received from an intake and never handed to a turn (its agent finished, or its first
 * turn never began, while one came): his complaints, his spoken asks and paused imports. Their receipts (the event rows) go, and each
 * intake takes them again on its next tick, for an agent that will read them: the complaints' cursor steps back to the
 * first of them, the spoken asks join the asks that wait, a paused import is received again once its receipt is gone.
 * In the caller's transaction.
 */
function giveBack(db: Database, id: string) {
  const back = db
    .query<
      { event_id: string; name: string },
      [string, string, string, string]
    >(
      `delete from event where assignment_id = ? and name in (?, ?, ?) and ${handedCountOf("event")} = 0 and consumed_at is null and dropped_at is null returning event_id, name`
    )
    .all(id, COMPLAINT_RECEIVED, ASK_SPOKEN, IMPORT_PAUSED);
  const complaints = back.flatMap((e) =>
    e.name === COMPLAINT_RECEIVED ? (askPlaceOf(e.event_id) ?? []) : []
  );
  if (complaints.length > 0) {
    saveCursor(
      db,
      COMPLAINTS_CURSOR,
      String(
        Math.min(Number(readCursor(db, COMPLAINTS_CURSOR) ?? 0), ...complaints)
      )
    );
  }
  const asks = back.flatMap((e) => (e.name === ASK_SPOKEN ? e.event_id : []));
  if (asks.length > 0) {
    const c = readSpokenAsksCursor(db);
    saveSpokenAsksCursor(db, {
      ...c,
      waiting: [...new Set([...c.waiting, ...asks])],
    });
  }
}

/** Writes assignment `id`'s wait: one its agent set, or the default one. */
export const writeWait = (
  db: Database,
  id: string,
  w: AgentWait,
  isDefault: boolean
) =>
  db.run(
    "update assignment set wait_events = ?, wait_until = ?, wait_reason = ?, wait_is_default = ? where id = ?",
    [JSON.stringify(w.events), w.until, w.reason, isDefault ? 1 : 0, id]
  );

const quietLineTurns = new WeakMap<Database, Map<string, Promise<void>>>();

/** Serializes `set_wait` and `write_notes` per assignment in submission order across concurrent door calls. */
export async function inQuietLineOrder<T>(
  db: Database,
  assignmentId: string,
  run: () => T | Promise<T>
): Promise<T> {
  let byAssignment = quietLineTurns.get(db);
  if (!byAssignment) {
    byAssignment = new Map();
    quietLineTurns.set(db, byAssignment);
  }
  const prev = byAssignment.get(assignmentId) ?? Promise.resolve();
  const { promise: next, resolve: release } = Promise.withResolvers<void>();
  byAssignment.set(assignmentId, next);
  await prev;
  try {
    return await run();
  } finally {
    release();
    if (byAssignment.get(assignmentId) === next) {
      byAssignment.delete(assignmentId);
    }
  }
}

/** Writes assignment `id`'s quiet line when its agent gave `doing` (its `eta` with it, none: no eta), under a fresh `rev` (what a deletion names); nothing given keeps the last. */
export const writeQuietLine = (
  db: Database,
  id: string,
  q: QuietLine,
  at: Date
) =>
  q.doing &&
  db.run(
    "insert or replace into quiet_line (assignment_id, doing, eta, at, rev) values (?, ?, ?, ?, ?)",
    [id, q.doing, q.eta ?? null, at.toISOString(), crypto.randomUUID()]
  );

/**
 * Ends agent `agent` (`status`, `outcome`) when it holds no open assignment and no matter it gave away by a move that
 * may still roll back to it (committed, not failed, its new holder's first turn not begun: decision 78): the one ending
 * rule, after a close or a move.
 */
export const endWhenIdle = (
  db: Database,
  agent: string,
  status: "ended" | "handed_over",
  outcome: string | null
) =>
  db.run(
    `update agent set status = ?, stopped_at = null, ended_at = ?, outcome = ? where id = ?
      and not exists (select 1 from assignment s where s.agent_id = agent.id and s.closed_at is null)
      and not exists (select 1 from move m join agent_change c on c.ask = m.ask where m.agent_id = agent.id
        and m.assignment_id is not null and m.moved_at is not null and c.error is null and m.failed is null
        and not exists (select 1 from turn t where t.move = m.ask and t.begun_at is not null))`,
    [status, clock().toISOString(), outcome, agent]
  );

/** Work handed on from his thread entry `entry` to assignment `assignment` (`handed_work`), its `kind`, at `at`: once per entry and assignment. The one writer of `handed_work`. */
export const recordHandedWork = (
  db: Database,
  entry: number,
  assignment: string,
  kind: HandedKind,
  at: string
) =>
  db.run(
    "insert or ignore into handed_work (entry_id, assignment_id, kind, handed_at) values (?, ?, ?, ?)",
    [entry, assignment, kind, at]
  );

/**
 * The work told ask `a` handed on (`tell_agent`: his thread entry and its kind, `after.entry` and `after.kind`, kept with
 * the ask): written by `tellAgent` at once and again by the intake when it queues the ask, so a crash between the ledger
 * and the store loses nothing. An ask from before they were kept writes nothing.
 */
export function recordToldWork(db: Database, a: LedgerEntry) {
  const { entry, kind, to } = a.after;
  if (typeof entry === "number" && typeof to === "string") {
    const k = HANDED_KINDS.find((x) => x === kind) ?? "other";
    recordHandedWork(db, entry, to, k, a.at);
  }
}

/** Binds `matterId` to `agentId` in `matter_work`, preserving `last_result`/`last_turn_at` across updates. */
export const upsertMatterWork = (
  db: Database,
  w: {
    agentId: string;
    lease?: "idle" | "parked" | "running";
    matterId: string;
    session?: string | null;
  }
) =>
  db.run(
    `insert into matter_work (matter_id, agent_id, session, lease)
      values (?, ?, ?, ?)
      on conflict (matter_id) do update set
        agent_id = excluded.agent_id,
        session = coalesce(excluded.session, matter_work.session),
        lease = excluded.lease`,
    [w.matterId, w.agentId, w.session ?? null, w.lease ?? "idle"]
  );

/** Updates the lease (and optionally session) of `matterId` in `matter_work`. */
export const setMatterWorkLease = (
  db: Database,
  matterId: string,
  lease: "idle" | "parked" | "running",
  session?: string | null
) =>
  db.run(
    "update matter_work set lease = ?, session = coalesce(?, session) where matter_id = ?",
    [lease, session ?? null, matterId]
  );

/** Records a completed turn's outcome and instant on `matterId` in `matter_work`. */
export const recordMatterWorkTurn = (
  db: Database,
  matterId: string,
  t: {
    lastResult: string | null;
    lastTurnAt: string;
    lease: "idle" | "parked";
    session?: string | null;
  }
) =>
  db.run(
    "update matter_work set lease = ?, last_result = ?, last_turn_at = ?, session = coalesce(?, session) where matter_id = ?",
    [t.lease, t.lastResult, t.lastTurnAt, t.session ?? null, matterId]
  );

/** Releases `matterId`'s active lease from `matter_work` (when closed); optionally scoped to `agentId`. */
export const releaseMatterWork = (
  db: Database,
  matterId: string,
  agentId?: string
) =>
  agentId
    ? db.run("delete from matter_work where matter_id = ? and agent_id = ?", [
        matterId,
        agentId,
      ])
    : db.run("delete from matter_work where matter_id = ?", [matterId]);

/** Parks every `matter_work` lease held by `agentId` when that agent stops. */
export const parkAgentMatterWork = (db: Database, agentId: string) =>
  db.run("update matter_work set lease = 'parked' where agent_id = ?", [
    agentId,
  ]);

/** Resumes every parked `matter_work` lease held by `agentId` when that agent resumes. */
export const unparkAgentMatterWork = (db: Database, agentId: string) =>
  db.run(
    "update matter_work set lease = 'idle' where agent_id = ? and lease = 'parked'",
    [agentId]
  );

/**
 * Closes assignment `id` once (`outcome`, or `whyNotStarted` for one whose first turn never began), releases its
 * `matter_work` lease, gives back the complaints and spoken asks it never handed (`giveBack`), and ends its agent when
 * it holds no open assignment after: the one way anything closes, in the caller's transaction. Its agent must be
 * active, or, for a stopped agent he replaced by a new start (`replaced`), stopped: it then ends `handed_over`.
 * Whether it closed.
 */
export function closeAssignmentRow(
  db: Database,
  id: string,
  end: { outcome: string | null; replaced?: true; whyNotStarted?: string }
) {
  const s = db
    .query<{ agent_id: string; matter_id: string | null }, [string, string]>(
      "select agent_id, matter_id from assignment where id = ? and closed_at is null and (select status from agent where agent.id = assignment.agent_id) = ?"
    )
    .get(id, end.replaced ? "stopped" : "active");
  if (!s) {
    return false;
  }
  db.run(
    "update assignment set closed_at = ?, outcome = ?, why_not_started = ? where id = ?",
    [clock().toISOString(), end.outcome, end.whyNotStarted ?? null, id]
  );
  if (s.matter_id) {
    releaseMatterWork(db, s.matter_id, s.agent_id);
  }
  giveBack(db, id);
  endWhenIdle(
    db,
    s.agent_id,
    end.replaced ? "handed_over" : "ended",
    end.outcome
  );
  return true;
}

/**
 * Moves open assignment `id` to agent `to`, rebinding `matter_work`, with its wait, times, events, notes file and cards: both agents'
 * cards asked before the desk kept owners are pinned to their owners first (`assignmentOfDecision` over `decisions`), since
 * a move changes which assignment is either agent's first. What the old agent's sessions were shown of it is shown
 * again to the new one (`forgetShownSteps`). The agent it leaves is the caller's to end (`endWhenIdle`). In the caller's
 * transaction. The agent it left, or null when nothing moved.
 */
export function moveAssignment(
  db: Database,
  id: string,
  to: string,
  decisions: readonly Pick<AgentQuestion, "agent" | "id">[]
) {
  const row = db
    .query<{ agent_id: string; matter_id: string | null }, [string]>(
      "select agent_id, matter_id from assignment where id = ? and closed_at is null"
    )
    .get(id);
  const from = row?.agent_id;
  if (!from || from === to) {
    return null;
  }
  for (const d of decisions) {
    const owner =
      (d.agent === from || d.agent === to) && assignmentOfDecision(db, d);
    if (owner) {
      db.run(
        "insert or ignore into decision_owner (decision_id, assignment_id) values (?, ?)",
        [d.id, owner]
      );
    }
  }
  db.run("update assignment set agent_id = ? where id = ?", [to, id]);
  if (row.matter_id) {
    const toSession =
      db
        .query<{ session: string | null }, [string]>(
          "select session from agent where id = ?"
        )
        .get(to)?.session ?? null;
    upsertMatterWork(db, {
      agentId: to,
      lease: "idle",
      matterId: row.matter_id,
      session: toSession,
    });
  }
  forgetShownSteps(db, id);
  return from;
}

/** Forgets the matter steps assignment `id`'s turns were shown (`turn_input`): its next turn is shown them again. */
export const forgetShownSteps = (db: Database, id: string) =>
  db.run(
    "delete from turn_input where source = 'step' and turn_id in (select id from turn where assignment_id = ?)",
    [id]
  );

/** Posts a line for the report (`life desk report-line`): one per source per day, a second that day replacing it. */
export const postReportLine = (
  db: Database,
  r: { day: string; line: string; link?: string; source: string }
) =>
  db.run(
    "insert into report_line (source, day, line, link, posted_at) values (?, ?, ?, ?, ?) on conflict (source, day) do update set line = excluded.line, link = excluded.link, posted_at = excluded.posted_at",
    [r.source, r.day, r.line, r.link ?? null, clock().toISOString()]
  );

/**
 * Records the fresh session turn `turn` of `a` started (`started`): the one before it ended as `fresh`, the agent and the
 * turn pointed at it, and its door file written (`writeDoorFile`). A write that fails is logged: its run goes on, watched.
 */
export function recordSession(
  { db }: Desk,
  a: Pick<AgentRow, "id" | "runtime">,
  turn: number,
  started: { link: string; ref: string }
) {
  const at = clock().toISOString();
  try {
    db.transaction(() => {
      db.run(
        "update session set ended_at = ?, why_ended = 'fresh' where agent_id = ? and ended_at is null",
        [at, a.id]
      );
      db.run(
        "insert into session (agent_id, runtime, ref, link, started_at) values (?, ?, ?, ?, ?)",
        [a.id, a.runtime, started.ref, started.link, at]
      );
      db.run("update agent set session = ?, link = ? where id = ?", [
        started.ref,
        started.link,
        a.id,
      ]);
      db.run("update turn set session = ? where id = ?", [started.ref, turn]);
      db.run("update matter_work set session = ? where agent_id = ?", [
        started.ref,
        a.id,
      ]);
    })();
    writeDoorFile(a.id, started.ref);
  } catch (error) {
    log("desk.runtime", {
      agent: a.id,
      ...errorOf(error),
      ok: false,
      what: "session",
    });
  }
}

/** Tells a held `events/poll` the desk stored an ask or an arrival it waits on (`DESK_WRITTEN`), once committed. */
export function markDeskWritten() {
  try {
    writeFileSync(DESK_WRITTEN, "");
  } catch {
    // Never fails what was stored: the held poll's re-poll finds it.
  }
}
