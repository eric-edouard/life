-- Frozen synthetic v1 watch/voice.sqlite fixture holding Life-owned seen_at and marks.
create table conversations (
  id text primary key,
  start_at text not null,
  end_at text not null,
  kind text not null,
  state text not null,
  successor text,
  closed integer not null default 0
);
create table turns (
  job_id text not null,
  turn_index integer not null,
  conversation_id text not null,
  start_at text not null,
  person_id text,
  person_name text,
  is_owner integer not null default 0,
  end_at text,
  seen_at text,
  primary key (job_id, turn_index)
);
create table transcription_jobs (
  id text primary key,
  ended_on_silence integer
);
create table marks (
  job_id text not null,
  turn_index integer not null,
  refs text not null,
  primary key (job_id, turn_index)
);
insert into conversations (id, start_at, end_at, kind, state, closed)
  values ('conv_made_up_1', '2026-10-09T10:00:00.000Z', '2026-10-09T10:05:00.000Z', 'live', 'closed', 1);
insert into turns (job_id, turn_index, conversation_id, start_at, person_id, person_name, is_owner, end_at, seen_at)
  values ('job_made_up_1', 0, 'conv_made_up_1', '2026-10-09T10:00:00.000Z', 'person:me', 'Avery', 1, '2026-10-09T10:00:10.000Z', '2026-10-09T10:00:15.000Z');
insert into marks (job_id, turn_index, refs)
  values ('job_made_up_1', 0, '["ask:made-up-1"]');
pragma user_version = 1;
