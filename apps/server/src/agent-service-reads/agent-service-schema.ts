// The agent service's store (`LIFE_STATE_DIR/agent-service/agent-service.sqlite`, WAL): the one state of the agent service. Every rule reads its rows and
// `clock()` (`wake-rule.ts`); nothing about an agent is kept in memory between ticks. Readers are bounded: active
// agents, or one agent's rows. The Life thread's entries are here too (`thread_entry`: one per ask of his to the main
// session, its words and answer blankable in place, the row, its time and `deleted_at` kept), with the work each handed
// on (`handed_work`): never `memory/`, since Life's own words are never read back as his life. Any change to it, a new table or index included, is one
// numbered store step (`agent-service/store/store-step.ts`) making the same change; `store-step.test.ts` fails a store stepped
// from any version that differs from a fresh one.

/** The store's whole shape: `openAgentServiceStore` makes a fresh store from it (stamped `STORE_VERSION`), and the shape check (`agent-service-shape.ts`) derives each table's columns from it. */
const SCHEMA_BEFORE_TURN_INDEX = `
-- An agent's role is code's one list (\`AgentRole\`), never a check here, so a new role needs no store step.
create table if not exists agent (
  id text primary key,
  brief text not null,
  runtime text not null,
  folder text not null,
  model text,
  options text,
  session text,
  link text,
  status text not null check (status in ('active', 'stopped', 'handed_over', 'ended')),
  name text,
  role text,
  created_at text not null,
  ended_at text,
  outcome text,
  stopped_at text,
  project text
);
create unique index if not exists one_agent_per_role on agent (role) where role is not null and status in ('active', 'stopped');
create unique index if not exists one_agent_per_project on agent (project) where project is not null and status = 'active';
create index if not exists agent_by_status on agent (status, ended_at);
create table if not exists assignment (
  id text primary key,
  agent_id text not null,
  opened_at text not null,
  opened_by text not null check (opened_by in ('owner', 'agent_service')),
  said text,
  wait_events text not null default '[]',
  wait_until text,
  wait_reason text,
  wait_is_default integer not null default 0,
  closed_at text,
  outcome text,
  why_not_started text,
  matter_id text,
  reminder_id text,
  check (closed_at is not null or matter_id is not null or wait_until is not null)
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
  rules_digest text,
  is_reads integer not null default 0
);
create index if not exists session_by_ref on session (ref, runtime);
create index if not exists session_by_agent on session (agent_id, ended_at);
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
create index if not exists event_pending on event (assignment_id) where consumed_at is null and dropped_at is null;
create index if not exists event_by_event_id on event (event_id);
create index if not exists event_by_name_received on event (name, received_at);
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
  delegated_usd real,
  stopped_spending integer,
  matter_id text,
  runtime text,
  cap_matter_id text
);
create index if not exists turn_by_agent on turn (agent_id, id);
create index if not exists turn_by_assignment on turn (assignment_id, id);
create index if not exists turn_by_ended on turn (ended_at);
create index if not exists turn_by_session on turn (session, started_at, cause, id);
-- What each turn was handed, one row a thing (the turn-input ledger): an \`event\` (\`ref\` its \`event_id@received_at\`) or a
-- matter \`step\` its packet showed; \`applied_at\` when the turn took it in (\`claimAgentTurn\`, \`handSteeredEventsTo\`, \`applyRefusal\`, \`matterRecordOf\`).
create table if not exists turn_input (
  turn_id integer not null,
  source text not null check (source in ('event', 'step')),
  ref text not null,
  handed_at text not null,
  applied_at text,
  primary key (turn_id, source, ref)
);
create index if not exists turn_input_by_ref on turn_input (source, ref);
create table if not exists cursor (name text primary key, value text not null);
-- An intention's assignment's anchor: the standing intention it was opened on (\`ins_…\`), nothing else. A matter's
-- assignment is bound by \`matter_id\` alone, an agent's own by neither.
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
create table if not exists spending_stop_request (
  request_id text primary key,
  assignment_id text not null,
  turn_id integer not null,
  approve_option text not null,
  asked_at text not null
);
create index if not exists spending_stop_request_by_assignment on spending_stop_request (assignment_id, turn_id);
create table if not exists main_question (
  id text primary key,
  assignment_id text not null,
  asked_at text not null,
  entry integer,
  words text not null,
  read_at text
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
  follows integer,
  -- The cards its prompt was told were posted (a JSON list of ids), written with the prompt: told once (\`postedSinceOf\`).
  told text not null default '[]',
  -- What its turn's writes confirmed, in order (a JSON list of \`MainSessionAct\`), kept as each write lands (\`keepAct\`).
  acts text not null default '[]',
  -- The "Hey Life" wake (its phone mark's \`start\`) whose live words he sent by his tap in the bubble: the later spoken
  -- ask of that wake is then already sent (\`spoken-and-told-ask-intake.ts\`).
  wake_start text,
  -- When he tapped that Send (his phone's clock, \`wroteAt\`): with \`wake_start\`, the span his tap sent.
  wake_sent_at text,
  -- What an entry that answers no ask is: \`first_message\`, what Life said first when he opened the app; \`reminder\`, one ring of a reminder. Null on every other.
  kind text
);
-- A reminder (docs/glossary.md): what he asked to be told, and when. Its next ring is worked out, never stored
-- (\`reminder-schedule.ts\`). \`last\`: the newest time considered, with the zone he was in. \`asked_entry\`: the ask that set it, \`entry_id\`: its ring on the thread,
-- \`due_at\`: the time that ring was for, \`since_ring\`: the first ring for that time. \`before\`: the row before his newest change or answer
-- (JSON), what Undo puts back until it rings again.
create table if not exists reminder (
  id text primary key,
  said text not null,
  title text not null,
  line text,
  schedule text not null,
  zone text,
  again_minutes integer,
  stale_minutes integer,
  state text not null,
  revision integer not null,
  last text not null,
  again_at text,
  entry_id integer,
  asked_entry integer,
  ring integer not null default 0,
  since_ring integer not null default 0,
  due_at text,
  answered text,
  created_at text not null,
  ended_at text,
  deleted_at text,
  answered_at text,
  before text,
  -- 1: it rings as an alarm on his iPhone, through silent mode and Focus; null: as a notification.
  alarm integer,
  -- What its ring plays (\`core/notification-sound.ts\`); null: his choice for reminders, else the phone's own.
  sound text
);
create index if not exists reminder_by_state on reminder (state, ended_at);
create index if not exists reminder_by_entry on reminder (entry_id) where entry_id is not null;
create index if not exists thread_entry_by_kind on thread_entry (kind, asked_at) where kind is not null;
create index if not exists thread_entry_by_wake on thread_entry (wake_start) where wake_start is not null;
create index if not exists thread_entry_by_asked on thread_entry (asked_at);
create index if not exists thread_entry_by_deleted on thread_entry (deleted_at) where deleted_at is not null;
create index if not exists thread_entry_reacted on thread_entry (id) where reactions != '[]' and deleted_at is null;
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
  ask text not null primary key,
  entry_id integer not null,
  assignment_id text not null,
  kind text not null,
  handed_at text not null,
  ended_at text
);
create index if not exists handed_work_by_entry on handed_work (entry_id);
create index if not exists handed_work_by_kind on handed_work (kind, handed_at);
create index if not exists handed_work_by_assignment on handed_work (assignment_id, handed_at);
create table if not exists quiet_line (
  assignment_id text primary key,
  doing text not null,
  eta text,
  at text not null,
  rev text not null
);
-- A running turn's task list as its run last wrote it (\`recordTurnPlan\`): steps done, of how many, the one it runs now.
create table if not exists turn_plan (
  turn_id integer primary key,
  done integer not null,
  total integer not null,
  running text,
  at text not null
);
create table if not exists move (
  ask text primary key,
  agent_id text not null,
  assignment_id text,
  to_agent text,
  to_runtime text,
  from_runtime text,
  from_model text,
  from_options text,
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
create table if not exists role_runtime_seen (
  role text primary key,
  runtime text not null,
  seen_at text not null
);
-- Store step 3 (\`agent-service/store/store-step.ts\`): the indexes of the tick's and the ask's reads.
create index if not exists event_by_assignment_name on event (assignment_id, name);
create index if not exists turn_by_session_ended on turn (session, ended_at);
create index if not exists turn_by_assignment_started on turn (assignment_id, started_at);
create index if not exists thread_entry_by_turn on thread_entry (turn_id);
create index if not exists thread_entry_settings_offer on thread_entry (id) where instr(answer, '\`\`\`life:settings') > 0;
create index if not exists thread_entry_reacted_at on thread_entry (unixepoch(json_extract(reactions, '$[#-1].at'))) where reactions != '[]' and deleted_at is null;
create index if not exists main_question_by_assignment on main_question (assignment_id);
create index if not exists assignment_by_opened on assignment (opened_by, opened_at);
create index if not exists assignment_by_closed_matter on assignment (closed_at, matter_id);`;

export const TURN_MATTER_INDEX =
  "create index if not exists turn_by_matter on turn (matter_id);";
export const SCHEMA: string = SCHEMA_BEFORE_TURN_INDEX + TURN_MATTER_INDEX;

/** `assignment.outcome` when Life closed it past its failed retries. */
export const FAILED_WITHOUT_RESULT =
  "failed: released compute without default timer";
/** `assignment.outcome` when its last turn ended with neither a wait nor a finish. */
export const ENDED_WITHOUT_RESULT = "released compute without default timer";
/** The outcomes of an assignment closed with its work undone (beside none: it never started). */
export const WITHOUT_RESULT = [FAILED_WITHOUT_RESULT, ENDED_WITHOUT_RESULT];
