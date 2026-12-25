export const MEMORY_STORE_VERSION = 8;

const FTS = "tokenize = 'unicode61 remove_diacritics 2'";

export const MEMORY_STORE_SCHEMA = `
create table episode_lines (
  day text not null,
  line_no integer not null,
  id text not null,
  start_day text not null,
  end_day text not null,
  importance integer not null default 0,
  raw_json text not null,
  primary key (day, line_no)
);
create index idx_episode_lines_id on episode_lines (id);
create index idx_episode_lines_span on episode_lines (start_day, end_day);
create index idx_episode_lines_end on episode_lines (end_day);
create table episode_units (
  episode text not null,
  unit text not null,
  primary key (episode, unit)
);
create index idx_episode_units_unit on episode_units (unit);
create table episode_people_raw (
  episode text not null,
  person text not null,
  day text not null,
  importance integer not null default 0,
  primary key (episode, person)
);
create index idx_episode_people_raw_person on episode_people_raw (person, day);

create table life_named_turns (
  ref text primary key,
  at text not null,
  unit text not null,
  person text not null,
  by_life integer not null
);
create index idx_life_named_person on life_named_turns (person);
create index idx_life_named_unit on life_named_turns (unit);

create table observation_lines (
  seq integer primary key autoincrement,
  id text not null unique,
  month text not null,
  unit text not null,
  date text not null,
  at text not null,
  channel text not null,
  type text not null,
  source_ref text not null,
  importance integer not null,
  when_day text,
  made_run text not null,
  made_hash text not null,
  raw_json text not null
);
create index idx_obs_lines_month on observation_lines (month);
create index idx_obs_lines_unit on observation_lines (unit);
create index idx_obs_lines_date on observation_lines (date);
create index idx_obs_lines_when on observation_lines (when_day) where when_day is not null;
create index idx_obs_lines_source_ref on observation_lines (source_ref);
create index idx_obs_lines_importance on observation_lines (importance);
create index idx_obs_lines_type on observation_lines (type);
create table obs_subjects_raw (
  obs_id text not null,
  subject text not null,
  primary key (obs_id, subject)
);
create index idx_obs_subjects_raw_subj on obs_subjects_raw (subject);
create table extracted_lines (
  seq integer primary key autoincrement,
  unit text not null,
  at text not null,
  run text not null,
  unit_hash text not null,
  continues integer not null,
  raw_json text not null
);
create index idx_extracted_lines_unit on extracted_lines (unit);
create table supersession_lines (
  seq integer primary key autoincrement,
  obs_id text not null,
  by_id text not null,
  raw_json text not null
);
create index idx_supersession_lines_obs on supersession_lines (obs_id);
create index idx_supersession_lines_by on supersession_lines (by_id);

create table unit_lines (
  id text primary key,
  date text not null,
  source text not null,
  is_drop integer not null,
  raw_json text not null
);
create index idx_unit_lines_date on unit_lines (date);
create index idx_unit_lines_source on unit_lines (source);
create table unit_people_raw (
  unit text not null,
  person text not null,
  primary key (unit, person)
);
create index idx_unit_people_raw_person on unit_people_raw (person);
create table unit_quotes (
  ref text not null,
  unit text not null,
  date text not null,
  primary key (ref, unit)
);
create index idx_unit_quotes_date on unit_quotes (date);

create table ledger_lines (
  seq integer primary key autoincrement, kind text not null, id text, target text, at text not null,
  todo_key text, has_instruction integer not null, raw_json text not null);
create index idx_ledger_lines_at on ledger_lines (at);
create index idx_ledger_lines_id on ledger_lines (id) where id is not null;
create index idx_ledger_lines_target on ledger_lines (target) where target is not null;
create index idx_ledger_lines_todo on ledger_lines (todo_key) where todo_key is not null;
create index idx_ledger_lines_ask_ins on ledger_lines (kind, has_instruction) where kind = 'ask' and has_instruction = 1;

create table owner_request_lines (
  seq integer primary key autoincrement, id text not null, kind text not null, raw_json text not null);
create index idx_owner_request_lines_id on owner_request_lines (id);
create table owner_request_cards (
  id text primary key, first_seq integer not null, is_settled integer not null, is_typed integer not null,
  subject text, matter text, channel text, chat text, contests text, merges text);
create index idx_owner_request_cards_open on owner_request_cards (is_settled) where is_settled = 0;
create index idx_owner_request_cards_subj on owner_request_cards (subject) where subject is not null;
create index idx_owner_request_cards_matter on owner_request_cards (matter) where matter is not null;
create index idx_owner_request_cards_chat on owner_request_cards (channel, chat);
create index idx_owner_request_cards_contests on owner_request_cards (contests) where contests is not null;
create index idx_owner_request_cards_merges on owner_request_cards (merges) where merges is not null;
create table owner_request_acts (card text not null, act text not null, at text not null, primary key (card, act));
create index idx_owner_request_acts_at on owner_request_acts (at desc, card desc, act desc);
create table owner_request_refs (card text not null, ref text not null, primary key (card, ref));
create index idx_owner_request_refs_ref on owner_request_refs (ref);

create table observations (
  id text primary key, unit text, date text, at text, type text, area text, importance integer, confidence real,
  speaker text, channel text, ref text, text text, quote text, valid_from text, valid_to text, "when" text,
  superseded_by text);
create index idx_observations_ref on observations (ref);
create virtual table search using fts5(id unindexed, text, quote, ${FTS});
create table observation_subjects (observation text, subject text, primary key (observation, subject));
create index observation_subjects_subject on observation_subjects (subject);
create table units (
  id text primary key, date text, source text, title text, importance integer, type text, area text, topics text,
  items integer, chat text);
create index units_date on units (date);
create virtual table unit_search using fts5(id unindexed, title, summary, topics, ${FTS});
create table unit_topics (unit text, topic text, primary key (unit, topic));
create table unit_people (unit text, person text, primary key (unit, person));
create index unit_people_person on unit_people (person);
create index unit_topics_topic on unit_topics (topic);
create table search_hashes (id text primary key, hash text not null);
create table searched_texts (id text primary key, at text, text text);
create table episode_days (episode text, day text, primary key (episode, day));
create table episode_people (episode text, person text, primary key (episode, person));
create index episode_people_person on episode_people (person);
create index observations_speaker on observations (speaker);

create table index_dirty (seq integer primary key autoincrement, kind text not null, id text not null);
create table correction_refs (ref text primary key) without rowid;
create table answered_checks (ref text primary key, at text not null, answer text, note text, seq integer not null);
create index answered_checks_at on answered_checks (at, seq);
create table ending_checks (ref text primary key);
create table person_digests (person text primary key, digest text not null, names text not null);
create table frozen_only (observation text primary key);`;
