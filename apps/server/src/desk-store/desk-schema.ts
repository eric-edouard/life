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
