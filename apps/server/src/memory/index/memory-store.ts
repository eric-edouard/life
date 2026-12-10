import type { Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import {
  type FileCursor,
  readFolderSince,
  readLogSince,
} from "../../core/files";
import { withSyncLock } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { openIncrementalStore } from "../../core/sqlite";
import { Episode } from "../../records/episode";
import {
  Extracted,
  Observation,
  Supersession,
} from "../../records/observation";
import { Unit } from "../../records/unit";
import { messageRefOf, refKeyOf, sourceRefOf } from "../corrections/deletions";
import {
  EPISODES,
  EXTRACTED,
  OBSERVATIONS,
  SUPERSESSIONS,
  UNITS,
} from "../store/memory-paths";

// Unified rebuildable SQLite store (`derived/memory/index.sqlite`): raw JSONL lines (as stored, no deletion/correction
// state baked in) maintained incrementally by `FileCursor` (`readLogSince`/`readFolderSince`), alongside the projected
// search tables (`observations`, `search`, `units`, `unit_search`, `episode_days`, `episode_people`, `search_hashes`,
// `searched_texts`). Any `PRAGMA user_version` mismatch or corrupt DB deletes and rebuilds cleanly.

export const MEMORY_STORE_VERSION = 2;

const OUT_DIR = join(LIFE_STATE_DIR, "memory");
export const INDEX_PATH = join(OUT_DIR, "index.sqlite");

const FTS = "tokenize = 'unicode61 remove_diacritics 2'";

export const MEMORY_STORE_SCHEMA = `
create table file_cursors (
  path text primary key,
  ino integer not null,
  birthtime_ms real not null,
  mtime_ms real not null,
  size integer not null,
  offset integer not null,
  tail_digest text not null
);
create table state_stamps (
  name text primary key,
  value text not null
);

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

create table observation_lines (
  seq integer primary key autoincrement,
  id text not null unique,
  month text not null,
  unit text not null,
  date text not null,
  at text not null,
  channel text not null,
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

create table decision_lines (
  seq integer primary key autoincrement, id text not null, kind text not null, raw_json text not null);
create index idx_decision_lines_id on decision_lines (id);
create table decision_cards (
  id text primary key, first_seq integer not null, is_settled_raw integer not null, has_act integer not null,
  is_typed integer not null, subject text, matter text, chat_key text, contests text, merges text,
  latest_seq integer not null);
create index idx_decision_cards_open on decision_cards (is_settled_raw) where is_settled_raw = 0;
create index idx_decision_cards_subj on decision_cards (subject) where subject is not null;
create index idx_decision_cards_matter on decision_cards (matter) where matter is not null;
create index idx_decision_cards_chat on decision_cards (chat_key) where chat_key is not null;
create index idx_decision_cards_contests on decision_cards (contests) where contests is not null;
create index idx_decision_cards_merges on decision_cards (merges) where merges is not null;
create table decision_refs (card text not null, ref text not null, primary key (card, ref));
create index idx_decision_refs_ref on decision_refs (ref);

create table observations (
  id text primary key, unit text, date text, at text, type text, area text, importance integer, confidence real,
  speaker text, channel text, ref text, text text, quote text, valid_from text, valid_to text, "when" text,
  superseded_by text);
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
create index episode_people_person on episode_people (person);`;

interface CursorRow {
  birthtime_ms: number;
  ino: number;
  mtime_ms: number;
  offset: number;
  path: string;
  size: number;
  tail_digest: string;
}

const rowToCursor = (r: CursorRow): FileCursor => ({
  birthtimeMs: r.birthtime_ms,
  ino: r.ino,
  mtimeMs: r.mtime_ms,
  offset: r.offset,
  size: r.size,
  tailDigest: r.tail_digest,
});

export function openMemoryStore(path = INDEX_PATH, busyMs = 10_000) {
  const opened = openIncrementalStore(
    path,
    MEMORY_STORE_VERSION,
    MEMORY_STORE_SCHEMA,
    busyMs,
    (run) => withSyncLock(`${path}.lock`, run, 10, busyMs)
  );
  if (opened.rebuilt && path === INDEX_PATH) {
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(join(OUT_DIR, `unit-quotes.sqlite${suffix}`), { force: true });
    }
  }
  if (opened.rebuilt || !readStateStamp(opened.db, "db_id")) {
    writeStateStamp(opened.db, "db_id", crypto.randomUUID());
  }
  return opened;
}

export function withMemoryStore<T>(
  run: (db: Database) => T,
  path = INDEX_PATH
): T {
  const { db } = openMemoryStore(path);
  try {
    return run(db);
  } finally {
    db.close();
  }
}

export function readStateStamp(db: Database, name: string): string | undefined {
  return (
    db
      .query<{ value: string }, [string]>(
        "select value from state_stamps where name = ?"
      )
      .get(name)?.value ?? undefined
  );
}

export function writeStateStamp(db: Database, name: string, value: string) {
  db.run("insert or replace into state_stamps values (?, ?)", [name, value]);
}

function bumpEpoch(db: Database, name: string) {
  const prev = Number(readStateStamp(db, name) ?? "0");
  writeStateStamp(db, name, String(prev + 1));
}

export function readFileCursor(
  db: Database,
  path: string
): FileCursor | undefined {
  const r = db
    .query<CursorRow, [string]>(
      "select path, ino, birthtime_ms, mtime_ms, size, offset, tail_digest from file_cursors where path = ?"
    )
    .get(path);
  return r ? rowToCursor(r) : undefined;
}

export function writeFileCursor(db: Database, path: string, c: FileCursor) {
  db.run("insert or replace into file_cursors values (?, ?, ?, ?, ?, ?, ?)", [
    path,
    c.ino,
    c.birthtimeMs,
    c.mtimeMs,
    c.size,
    c.offset,
    c.tailDigest,
  ]);
}

export function deleteFileCursor(db: Database, path: string) {
  db.run("delete from file_cursors where path = ?", [path]);
}

function setFileCursor(
  db: Database,
  path: string,
  c: FileCursor | null | undefined
) {
  if (c) {
    writeFileCursor(db, path, c);
  } else {
    deleteFileCursor(db, path);
  }
}

const sameCursor = (a: FileCursor | undefined, b: FileCursor | undefined) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.ino === b.ino &&
    a.birthtimeMs === b.birthtimeMs &&
    a.offset === b.offset &&
    a.tailDigest === b.tailDigest);

/**
 * Shared cursor-checked `BEGIN IMMEDIATE` log sync into `index.sqlite`: reads `file` outside the write lock, reuses the
 * parsed rows when the cursor didn't race, resets + bumps `epochKey` on file replacement/truncation, and commits rows
 * plus cursor atomically.
 */
export function syncLogInDb<T>(
  db: Database,
  file: string,
  schema: z.ZodType<T>,
  o: {
    epochKey: string;
    onReset: () => void;
    onRows: (rows: readonly T[]) => void;
  }
): boolean {
  const before = readFileCursor(db, file);
  const pre = readLogSince(file, before, schema);
  if (!pre.reset && pre.rows.length === 0) {
    return false;
  }
  db.transaction(() => {
    const cur = readFileCursor(db, file);
    const got = sameCursor(cur, before) ? pre : readLogSince(file, cur, schema);
    if (!got.reset && got.rows.length === 0) {
      return;
    }
    if (got.reset) {
      o.onReset();
      bumpEpoch(db, o.epochKey);
    }
    o.onRows(got.rows);
    setFileCursor(db, file, got.cursor);
  }).immediate();
  return true;
}

function readFolderCursors(
  db: Database,
  prefix: string
): Map<string, FileCursor> {
  const rows = db
    .query<CursorRow, [string, string]>(
      "select path, ino, birthtime_ms, mtime_ms, size, offset, tail_digest from file_cursors where path >= ? and path < ?"
    )
    .all(prefix, `${prefix}\uffff`);
  const map = new Map<string, FileCursor>();
  for (const r of rows) {
    map.set(r.path.slice(prefix.length), rowToCursor(r));
  }
  return map;
}

function indexOneEpisodeRefs(
  id: string,
  list: readonly Episode[],
  insUnit: ReturnType<Database["prepare"]>,
  insPerson: ReturnType<Database["prepare"]>
) {
  let maxEndDay = "";
  let maxImp = 0;
  const peopleRefs = new Set<string>();
  for (const ep of list) {
    for (const u of ep.units) {
      insUnit.run(id, u);
    }
    const endDay = (ep.end ?? ep.start ?? ep.day).slice(0, 10);
    if (endDay > maxEndDay) {
      maxEndDay = endDay;
    }
    maxImp = Math.max(maxImp, ep.importance);
    for (const p of ep.people) {
      peopleRefs.add(p.ref);
    }
  }
  for (const ref of peopleRefs) {
    insPerson.run(id, ref, maxEndDay, maxImp);
  }
}

function rebuildTouchedEpisodeRefs(db: Database, touched: ReadonlySet<string>) {
  if (touched.size === 0) {
    return;
  }
  const idsJson = JSON.stringify([...touched]);
  db.run(
    "delete from episode_units where episode in (select value from json_each(?))",
    [idsJson]
  );
  db.run(
    "delete from episode_people_raw where episode in (select value from json_each(?))",
    [idsJson]
  );
  const rows = db
    .query<{ id: string; raw_json: string }, [string]>(
      "select id, raw_json from episode_lines where id in (select value from json_each(?)) order by day, line_no"
    )
    .all(idsJson);
  const insUnit = db.prepare(
    "insert or ignore into episode_units values (?, ?)"
  );
  const insPerson = db.prepare(
    "insert or replace into episode_people_raw values (?, ?, ?, ?)"
  );
  const byId = new Map<string, Episode[]>();
  for (const r of rows) {
    const list = byId.get(r.id) ?? [];
    list.push(JSON.parse(r.raw_json) as Episode);
    byId.set(r.id, list);
  }
  for (const [id, list] of byId) {
    indexOneEpisodeRefs(id, list, insUnit, insPerson);
  }
}

/** Syncs `memory/episodes/*.jsonl` into `episode_lines`/`episode_units`/`episode_people_raw`. Returns touched episode IDs. */
export function syncEpisodesInDb(
  db: Database,
  dir = EPISODES
): { changed: boolean; episodeIds: Set<string> } {
  const prefix = `${dir}/`;
  const preScan = readFolderSince(dir, readFolderCursors(db, prefix), Episode);
  if (preScan.changed.length === 0 && preScan.removed.length === 0) {
    return { changed: false, episodeIds: new Set() };
  }
  const touched = new Set<string>();
  db.transaction(() => {
    const { changed, removed } = readFolderSince(
      dir,
      readFolderCursors(db, prefix),
      Episode
    );
    if (changed.length === 0 && removed.length === 0) {
      return;
    }
    const delDay = db.prepare("delete from episode_lines where day = ?");
    const idsOnDay = db.prepare(
      "select distinct id from episode_lines where day = ?"
    );
    const maxLineOnDay = db.prepare(
      "select coalesce(max(line_no), -1) as n from episode_lines where day = ?"
    );
    const insLine = db.prepare(
      "insert into episode_lines values (?, ?, ?, ?, ?, ?, ?)"
    );
    const dropDay = (day: string) => {
      for (const r of idsOnDay.all(day) as { id: string }[]) {
        touched.add(r.id);
      }
      delDay.run(day);
    };
    for (const name of removed) {
      dropDay(name.slice(0, -".jsonl".length));
      deleteFileCursor(db, `${prefix}${name}`);
    }
    for (const file of changed) {
      const day = file.name.slice(0, -".jsonl".length);
      let lineNo = 0;
      if (file.reset) {
        dropDay(day);
      } else {
        lineNo = ((maxLineOnDay.get(day) as { n: number } | null)?.n ?? -1) + 1;
      }
      for (const ep of file.rows) {
        const startDay = (ep.start ?? ep.day).slice(0, 10);
        const endDay = (ep.end ?? ep.start ?? ep.day).slice(0, 10);
        insLine.run(
          day,
          lineNo,
          ep.id,
          startDay,
          endDay,
          ep.importance,
          JSON.stringify(ep)
        );
        lineNo += 1;
        touched.add(ep.id);
      }
      writeFileCursor(db, `${prefix}${file.name}`, file.cursor);
    }
    rebuildTouchedEpisodeRefs(db, touched);
  }).immediate();
  return { changed: true, episodeIds: touched };
}

function insertUnitRow(
  u: Unit,
  stmts: {
    insPerson: ReturnType<Database["prepare"]>;
    insQuote: ReturnType<Database["prepare"]>;
    insUnit: ReturnType<Database["prepare"]>;
  }
) {
  stmts.insUnit.run(u.id, u.date, u.source, u.drop ? 1 : 0, JSON.stringify(u));
  for (const p of u.people) {
    stmts.insPerson.run(u.id, p);
  }
  for (const q of u.quotes ?? []) {
    stmts.insQuote.run(messageRefOf(u.source, q), u.id, u.date);
  }
}

/** Syncs `memory/units/*.jsonl` into `unit_lines`, `unit_people_raw`, `unit_quotes`. Returns touched unit IDs & dates. */
export function syncUnitsInDb(
  db: Database,
  dir = UNITS
): { changed: boolean; dates: Set<string>; unitIds: Set<string> } {
  const prefix = `${dir}/`;
  const preScan = readFolderSince(dir, readFolderCursors(db, prefix), Unit);
  if (preScan.changed.length === 0 && preScan.removed.length === 0) {
    return { changed: false, dates: new Set(), unitIds: new Set() };
  }
  const unitIds = new Set<string>();
  const dates = new Set<string>();
  db.transaction(() => {
    const { changed, removed } = readFolderSince(
      dir,
      readFolderCursors(db, prefix),
      Unit
    );
    if (changed.length === 0 && removed.length === 0) {
      return;
    }
    const idsOnDate = db.prepare("select id from unit_lines where date = ?");
    const delUnits = db.prepare("delete from unit_lines where date = ?");
    const delQuotes = db.prepare("delete from unit_quotes where date = ?");
    const delPeople = db.prepare(
      "delete from unit_people_raw where unit in (select value from json_each(?))"
    );
    const stmts = {
      insPerson: db.prepare(
        "insert or ignore into unit_people_raw values (?, ?)"
      ),
      insQuote: db.prepare(
        "insert or replace into unit_quotes values (?, ?, ?)"
      ),
      insUnit: db.prepare(
        "insert or replace into unit_lines values (?, ?, ?, ?, ?)"
      ),
    };
    const dropDate = (date: string) => {
      const oldIds = (idsOnDate.all(date) as { id: string }[]).map((r) => r.id);
      for (const id of oldIds) {
        unitIds.add(id);
      }
      if (oldIds.length > 0) {
        delPeople.run(JSON.stringify(oldIds));
      }
      delUnits.run(date);
      delQuotes.run(date);
      dates.add(date);
    };
    for (const name of removed) {
      dropDate(name.slice(0, -".jsonl".length));
      deleteFileCursor(db, `${prefix}${name}`);
    }
    for (const file of changed) {
      const date = file.name.slice(0, -".jsonl".length);
      if (file.reset) {
        dropDate(date);
      } else {
        dates.add(date);
      }
      for (const u of file.rows) {
        unitIds.add(u.id);
        insertUnitRow(u, stmts);
      }
      writeFileCursor(db, `${prefix}${file.name}`, file.cursor);
    }
  }).immediate();
  return { changed: true, dates, unitIds };
}

function syncObsFolderInTx(
  db: Database,
  observationsDir: string,
  obsIds: Set<string>,
  unitIds: Set<string>
) {
  const prefix = `${observationsDir}/`;
  const obsScan = readFolderSince(
    observationsDir,
    readFolderCursors(db, prefix),
    Observation
  );
  const idsInMonth = db.prepare(
    "select id, unit from observation_lines where month = ?"
  );
  const delMonth = db.prepare("delete from observation_lines where month = ?");
  const delSubj = db.prepare(
    "delete from obs_subjects_raw where obs_id in (select value from json_each(?))"
  );
  const insObs = db.prepare(
    "insert or replace into observation_lines (id, month, unit, date, at, channel, source_ref, importance, when_day, made_run, made_hash, raw_json) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  );
  const insSubj = db.prepare(
    "insert or ignore into obs_subjects_raw values (?, ?)"
  );
  const dropMonth = (month: string) => {
    const old = idsInMonth.all(month) as { id: string; unit: string }[];
    for (const r of old) {
      obsIds.add(r.id);
      unitIds.add(r.unit);
    }
    if (old.length > 0) {
      delSubj.run(JSON.stringify(old.map((r) => r.id)));
    }
    delMonth.run(month);
  };
  for (const name of obsScan.removed) {
    dropMonth(name.slice(0, -".jsonl".length));
    deleteFileCursor(db, `${prefix}${name}`);
  }
  for (const file of obsScan.changed) {
    const month = file.name.slice(0, -".jsonl".length);
    if (file.reset) {
      dropMonth(month);
    }
    for (const o of file.rows) {
      obsIds.add(o.id);
      unitIds.add(o.unit);
      insObs.run(
        o.id,
        month,
        o.unit,
        o.date,
        o.at,
        o.source.channel,
        refKeyOf(sourceRefOf(o.source.channel, o.source.ref)),
        o.importance,
        o.when ?? null,
        o.madeBy.run,
        o.madeBy.unitHash,
        JSON.stringify(o)
      );
      for (const s of o.subjects) {
        insSubj.run(o.id, s);
      }
      if (o.about) {
        insSubj.run(o.id, o.about);
      }
    }
    writeFileCursor(db, `${prefix}${file.name}`, file.cursor);
  }
}

function syncExtractedInTx(
  db: Database,
  extractedPath: string,
  unitIds: Set<string>
) {
  const ext = readLogSince(
    extractedPath,
    readFileCursor(db, extractedPath),
    Extracted
  );
  if (!ext.reset && ext.rows.length === 0) {
    return;
  }
  if (ext.reset) {
    for (const r of db
      .query<{ unit: string }, []>("select distinct unit from extracted_lines")
      .all()) {
      unitIds.add(r.unit);
    }
    db.run("delete from extracted_lines");
  }
  const insExt = db.prepare(
    "insert into extracted_lines (unit, at, run, unit_hash, continues, raw_json) values (?, ?, ?, ?, ?, ?)"
  );
  for (const e of ext.rows) {
    unitIds.add(e.unit);
    insExt.run(
      e.unit,
      e.at,
      e.run,
      e.unitHash,
      e.continues ? 1 : 0,
      JSON.stringify(e)
    );
  }
  setFileCursor(db, extractedPath, ext.cursor);
}

function syncSupersessionsInTx(
  db: Database,
  supersessionsPath: string,
  obsIds: Set<string>
) {
  const sup = readLogSince(
    supersessionsPath,
    readFileCursor(db, supersessionsPath),
    Supersession
  );
  if (!sup.reset && sup.rows.length === 0) {
    return;
  }
  if (sup.reset) {
    for (const r of db
      .query<{ obs_id: string }, []>("select obs_id from supersession_lines")
      .all()) {
      obsIds.add(r.obs_id);
    }
    db.run("delete from supersession_lines");
  }
  const insSup = db.prepare(
    "insert into supersession_lines (obs_id, by_id, raw_json) values (?, ?, ?)"
  );
  for (const s of sup.rows) {
    obsIds.add(s.observation);
    obsIds.add(s.by);
    insSup.run(s.observation, s.by, JSON.stringify(s));
  }
  setFileCursor(db, supersessionsPath, sup.cursor);
}

/** Syncs `memory/observations/*.jsonl`, `extracted.jsonl`, and `supersessions.jsonl`. Returns touched obs & unit IDs. */
export function syncObservationsInDb(
  db: Database,
  paths = {
    extracted: EXTRACTED,
    observationsDir: OBSERVATIONS,
    supersessions: SUPERSESSIONS,
  }
): { changed: boolean; obsIds: Set<string>; unitIds: Set<string> } {
  const preObs = readFolderSince(
    paths.observationsDir,
    readFolderCursors(db, `${paths.observationsDir}/`),
    Observation
  );
  const preExt = readLogSince(
    paths.extracted,
    readFileCursor(db, paths.extracted),
    Extracted
  );
  const preSup = readLogSince(
    paths.supersessions,
    readFileCursor(db, paths.supersessions),
    Supersession
  );
  if (
    preObs.changed.length === 0 &&
    preObs.removed.length === 0 &&
    !preExt.reset &&
    preExt.rows.length === 0 &&
    !preSup.reset &&
    preSup.rows.length === 0
  ) {
    return { changed: false, obsIds: new Set(), unitIds: new Set() };
  }
  const obsIds = new Set<string>();
  const unitIds = new Set<string>();
  db.transaction(() => {
    syncObsFolderInTx(db, paths.observationsDir, obsIds, unitIds);
    syncExtractedInTx(db, paths.extracted, unitIds);
    syncSupersessionsInTx(db, paths.supersessions, obsIds);
  }).immediate();
  return { changed: true, obsIds, unitIds };
}

/** Reads `unit_quotes` days from `index.sqlite` after syncing `memory/units/`. Replaces `unit-quotes.sqlite`. */
export function readUnitQuoteDaysIndexed(
  refs: readonly string[],
  path = INDEX_PATH
): string[] {
  if (!refs.some((r) => r.startsWith("msg:"))) {
    return [];
  }
  return withMemoryStore((db) => {
    syncUnitsInDb(db);
    return db
      .query<{ date: string }, [string]>(
        "select distinct date from unit_quotes where ref in (select value from json_each(?)) order by date"
      )
      .all(JSON.stringify(refs))
      .map((r) => r.date);
  }, path);
}
