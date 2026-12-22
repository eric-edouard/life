-- Frozen synthetic v8 agent-service.sqlite fixture (pre-T3-selection, retired tables & columns).
-- Used to prove runStoreSteps() upgrades v8 -> current STORE_VERSION at exact schema parity.
create table agent (
  id text primary key,
  brief text not null,
  runtime text not null,
  folder text not null,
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
create unique index one_agent_per_role on agent (role) where role is not null and status in ('active', 'stopped');
create index agent_by_status on agent (status, ended_at);
create table assignment (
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
  check (closed_at is not null or matter_id is not null or wait_until is not null)
);
create index assignment_by_agent on assignment (agent_id, closed_at);
create index assignment_by_matter on assignment (matter_id);
create table session (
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
create index session_by_ref on session (ref, runtime);
create index session_by_agent on session (agent_id, ended_at);
create table event (
  assignment_id text not null,
  event_id text not null,
  name text not null,
  payload text not null,
  received_at text not null,
  consumed_at text,
  dropped_at text,
  unique (assignment_id, event_id)
);
create index event_pending on event (assignment_id) where consumed_at is null and dropped_at is null;
create index event_by_event_id on event (event_id);
create index event_by_name_received on event (name, received_at);
create table turn (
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
  stopped_spending integer,
  matter_id text,
  runtime text,
  cap_matter_id text
);
create index turn_by_agent on turn (agent_id, id);
create index turn_by_assignment on turn (assignment_id, id);
create index turn_by_ended on turn (ended_at);
create index turn_by_session on turn (session, started_at, cause, id);
create index turn_by_matter on turn (matter_id);
create table turn_input (
  turn_id integer not null,
  source text not null check (source in ('event', 'step')),
  ref text not null,
  handed_at text not null,
  applied_at text,
  primary key (turn_id, source, ref)
);
create index turn_input_by_ref on turn_input (source, ref);
create table cursor (name text primary key, value text not null);
create table anchor (
  assignment_id text not null,
  step text not null,
  added_at text not null,
  primary key (assignment_id, step)
);
create index anchor_by_step on anchor (step);
create index event_dropped on event (assignment_id, dropped_at) where dropped_at is not null;
create table report_line (
  source text not null,
  day text not null,
  line text not null,
  link text,
  posted_at text not null,
  primary key (source, day)
);
create index report_line_by_posted on report_line (posted_at);
create table agent_change (
  ask text primary key,
  agent_id text,
  error text,
  applied_at text not null
);
create index agent_change_by_applied on agent_change (applied_at);
create table spending_stop_request (
  request_id text primary key,
  assignment_id text not null,
  turn_id integer not null,
  approve_option text not null,
  asked_at text not null
);
create index spending_stop_request_by_assignment on spending_stop_request (assignment_id, turn_id);
create table main_question (
  id text primary key,
  assignment_id text not null,
  asked_at text not null,
  entry integer,
  words text not null,
  read_at text
);
create table thread_entry (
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
  told text not null default '[]'
);
create index thread_entry_by_asked on thread_entry (asked_at);
create index thread_entry_by_deleted on thread_entry (deleted_at) where deleted_at is not null;
create index thread_entry_reacted on thread_entry (id) where reactions != '[]' and deleted_at is null;
create table thread_entry_file (
  entry_id integer not null,
  position integer not null,
  file_id text not null,
  name text not null,
  type text not null,
  primary key (entry_id, position)
);
create index thread_entry_file_by_file on thread_entry_file (file_id);
create table handed_work (
  entry_id integer not null,
  assignment_id text not null,
  kind text not null,
  handed_at text not null,
  ended_at text,
  primary key (entry_id, assignment_id)
);
create index handed_work_by_kind on handed_work (kind, handed_at);
create index handed_work_by_assignment on handed_work (assignment_id, handed_at);
create table quiet_line (
  assignment_id text primary key,
  doing text not null,
  eta text,
  at text not null,
  rev text not null
);
create table move (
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
create index move_by_assignment on move (assignment_id);
create index move_by_agent on move (agent_id);
create table runtime_block (
  runtime text primary key,
  why text,
  checked_at text not null
);
create table role_runtime_seen (
  role text primary key,
  runtime text not null,
  seen_at text not null
);
create table t3_thread (
  assignment_id text primary key,
  thread_id text not null,
  link text not null,
  sent_at text not null,
  sent_turn integer,
  taken_at text,
  seen text not null default ''
);
create table life_work_handoff (
  key text primary key,
  thread text not null,
  handed_at text not null,
  error text
);
create table life_work_follow (
  id text primary key,
  what text not null,
  entry integer not null,
  asked_at text not null,
  told_at text
);
create table native_session (
  native_id text primary key,
  session text not null,
  seen_at text not null
);
create table runtime_fallback (
  agent_id text primary key,
  from_runtime text not null,
  from_model text,
  from_effort text,
  at text not null
);
create index event_by_assignment_name on event (assignment_id, name);
create index turn_by_session_ended on turn (session, ended_at);
create index turn_by_assignment_started on turn (assignment_id, started_at);
create index thread_entry_by_turn on thread_entry (turn_id);
create index thread_entry_settings_offer on thread_entry (id) where instr(answer, '```life:settings') > 0;
create index thread_entry_reacted_at on thread_entry (unixepoch(json_extract(reactions, '$[#-1].at'))) where reactions != '[]' and deleted_at is null;
create index main_question_by_assignment on main_question (assignment_id);
create index assignment_by_opened on assignment (opened_by, opened_at);
create index assignment_by_closed_matter on assignment (closed_at, matter_id);

insert into agent (id, brief, runtime, folder, model, effort, status, name, role, created_at)
  values ('agt_made_up_1', 'Made-up brief', 'codex', '/tmp/made-up', 'gpt-5', 'medium', 'active', 'Made-up agent', 'worker', '2026-10-09T10:00:00.000Z');
insert into assignment (id, agent_id, opened_at, opened_by, said, matter_id)
  values ('asg_made_up_1', 'agt_made_up_1', '2026-10-09T10:00:00.000Z', 'owner', 'Handle made-up work', 'matter_0123456789ab');
insert into thread_entry (id, ask_key, asked_at, words, answer)
  values (1, 'ask_made_up_1', '2026-10-09T10:00:00.000Z', 'Made-up question', 'Made-up answer');
insert into turn (id, agent_id, assignment_id, cause, started_at, ended_at, tokens_in, tokens_cached, tokens_out, search_usd, runtime)
  values (1, 'agt_made_up_1', 'asg_made_up_1', 'tick', '2026-10-09T10:00:00.000Z', '2026-10-09T10:01:00.000Z', 100, 20, 30, 0.01, 'codex');

pragma user_version = 8;
