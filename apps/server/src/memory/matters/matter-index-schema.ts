/** Bump on any change to the index schema or to the fold it caches (`foldMatterEvents`, `isEventDeleted`). */
// Version 22 bounds the sweep by looks already made, held matters with no date and matters not judged yet (`matter-look.ts`).
export const INDEX_VERSION = 22;

export const MARKED_WHERE =
  "iif(json_valid(matter_json), json_extract(matter_json, '$.feedback'), null) is not null";

export const SCHEMA = `
create table if not exists matters (
  id text primary key,
  position integer not null,
  status text not null,
  merged_into text,
  primary_ref text not null,
  latest_ref_at integer,
  changed_at integer not null,
  sweep_at integer,
  ask_due_at integer,
  quiet_at integer,
  matter_json text not null,
  holds_json text not null,
  accepted_json text not null
);
create index if not exists matters_by_status on matters (status, position);
create index if not exists matters_by_primary_ref on matters (primary_ref, status);
create index if not exists matters_by_changed on matters (status, changed_at);
create index if not exists matters_by_latest_ref on matters (latest_ref_at) where latest_ref_at is not null;
create index if not exists matters_by_feedback on matters (status) where iif(json_valid(matter_json), json_extract(matter_json, '$.feedback'), null) is not null;
create index if not exists matters_by_sweep on matters (sweep_at) where status in ('open', 'closing');
create index if not exists matters_by_ask_due on matters (ask_due_at) where status in ('open', 'closing');
create index if not exists matters_by_quiet on matters (quiet_at) where status = 'open';
create index if not exists matters_by_do on matters (status, position) where iif(json_valid(matter_json), json_extract(matter_json, '$.nextStep.kind'), null) = 'do';
create table if not exists matter_matches (key text not null, id text not null, primary key (key, id)) without rowid;
create index if not exists matter_matches_by_id on matter_matches (id);
create table if not exists hidden_closures (id text primary key, closure_json text not null);
create table if not exists log_refs (
  ref text primary key
) without rowid;
`;
