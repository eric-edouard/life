/** Bump on any change to the index schema or to the fold it caches (`foldMatterEvents`, `isEventDeleted`). */
// 2: `MatterNow` holds its reading, its sources and his hold's instant (#2443, E2b-1). 3: a closure's instruction is no
// record a deletion takes (`citedOf`). 4: the fold reads records' own instants (`recordInstantsNow`), so a re-tick ends a
// step past his Undo (#2751). 5: one derived SQLite store (`matter-index.sqlite`) holding closed matters, holds,
// accepted event ids, and `log_refs` for matter-scoped deletions (#2881, PR 2).
// 6: nullable latest source instant; no redundant SQL revision.
// 7: retired owner `pin` events ignored at fold; `control` adds `dismissed`, `reject_close`, and `feedback` (#2905).
// 9: accepted events include their Undo citation; row 5 uses 7 and deletion preview uses 8.
// 10: compact hidden closures for the MatterNow attention gate.
// 11: `notified` lines are no-ops (delivery marks are derived state); `reopenedAt` from his reopen.
// 12: `step_ended` fold-closes open matters when their last actionable step ends.
// 14: the projection engine's cursor and `deletions` stamp replace `meta`; `position` is a log ordinal, not a byte.
// 15: Life's `revised` and `watch` that change nothing are refused.
// 16: `changed_at`, a matter's last event instant, so the sweep reads recently closed matters by index.
// 17: the same watch again keeps its `since`; `MARKED_WHERE` indexes his marked matters (a corrupt row reads unmarked).
export const INDEX_VERSION = 17;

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
  matter_json text not null,
  holds_json text not null,
  accepted_json text not null
);
create index if not exists matters_by_status on matters (status, position);
create index if not exists matters_by_primary_ref on matters (primary_ref, status);
create index if not exists matters_by_changed on matters (status, changed_at);
create index if not exists matters_by_latest_ref on matters (latest_ref_at) where latest_ref_at is not null;
create index if not exists matters_by_feedback on matters (status) where iif(json_valid(matter_json), json_extract(matter_json, '$.feedback'), null) is not null;
create table if not exists hidden_closures (id text primary key, closure_json text not null);
create table if not exists log_refs (
  ref text primary key
) without rowid;
`;
