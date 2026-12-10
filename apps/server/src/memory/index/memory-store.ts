import type { Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import { LIFE_STATE_DIR } from "../../core/paths";
import { Episode } from "../../records/episode";
import { Extracted } from "../../records/extracted";
import { Observation } from "../../records/observation";
import { Supersession } from "../../records/supersession";
import { Unit } from "../../records/unit";
import { messageRefOf, refKeyOf, sourceRefOf } from "../corrections/deletions";
import {
  EPISODES,
  EXTRACTED,
  OBSERVATIONS,
  SUPERSESSIONS,
  UNITS,
} from "../store/memory-paths";
import {
  openProjection,
  readProjectionStamp,
  syncFile,
  syncFolder,
  writeProjectionStamp,
} from "../store/projection";

// Unified rebuildable SQLite store (`derived/memory/index.sqlite`): raw JSONL lines (as stored, no deletion/correction
// state baked in) maintained incrementally by the projection engine (`memory/store/projection.ts`), alongside the projected
// search tables (`observations`, `search`, `units`, `unit_search`, `episode_days`, `episode_people`, `search_hashes`,
// `searched_texts`). Any `PRAGMA user_version` mismatch or corrupt DB deletes and rebuilds cleanly.

export const MEMORY_STORE_VERSION = 4;

const OUT_DIR = join(LIFE_STATE_DIR, "memory");
export const INDEX_PATH = join(OUT_DIR, "index.sqlite");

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
  id text primary key, first_seq integer not null, is_settled integer not null, is_typed integer not null,
  subject text, matter text, channel text, chat text, contests text, merges text);
create index idx_decision_cards_open on decision_cards (is_settled) where is_settled = 0;
create index idx_decision_cards_subj on decision_cards (subject) where subject is not null;
create index idx_decision_cards_matter on decision_cards (matter) where matter is not null;
create index idx_decision_cards_chat on decision_cards (channel, chat);
create index idx_decision_cards_contests on decision_cards (contests) where contests is not null;
create index idx_decision_cards_merges on decision_cards (merges) where merges is not null;
create table decision_acts (card text not null, act text not null, at text not null, primary key (card, act));
create index idx_decision_acts_at on decision_acts (at desc, card desc, act desc);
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

/** Opens `index.sqlite` (`openProjection`): a store made again drops the retired `unit-quotes.sqlite` beside it. */
export function openMemoryStore(path = INDEX_PATH, busyMs = 10_000) {
  const opened = openProjection(path, {
    busyMs,
    schema: MEMORY_STORE_SCHEMA,
    version: MEMORY_STORE_VERSION,
  });
  if (opened.rebuilt && path === INDEX_PATH) {
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(join(OUT_DIR, `unit-quotes.sqlite${suffix}`), { force: true });
    }
  }
  if (opened.rebuilt || !readProjectionStamp(opened.db, "db_id")) {
    writeProjectionStamp(opened.db, "db_id", crypto.randomUUID());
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

/**
 * `syncFile` of one log into `index.sqlite`: a reset drops its rows (`onReset`) and bumps `epochKey`, so in-process folds
 * keyed on the epoch start again.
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
  return syncFile(db, file, schema, (rows, reset) => {
    if (reset) {
      o.onReset();
      const prev = Number(readProjectionStamp(db, o.epochKey) ?? "0");
      writeProjectionStamp(db, o.epochKey, String(prev + 1));
    }
    o.onRows(rows);
  });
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
  const touched = new Set<string>();
  const dropDay = (day: string) => {
    for (const r of db
      .query<{ id: string }, [string]>(
        "select distinct id from episode_lines where day = ?"
      )
      .all(day)) {
      touched.add(r.id);
    }
    db.run("delete from episode_lines where day = ?", [day]);
  };
  const changed = syncFolder(db, dir, Episode, {
    done: () => rebuildTouchedEpisodeRefs(db, touched),
    removed: (name) => dropDay(dayOf(name)),
    rows: (name, rows, reset) => {
      const day = dayOf(name);
      if (reset) {
        dropDay(day);
      }
      let lineNo =
        (db
          .query<{ n: number }, [string]>(
            "select coalesce(max(line_no), -1) as n from episode_lines where day = ?"
          )
          .get(day)?.n ?? -1) + 1;
      const insLine = db.query(
        "insert into episode_lines values (?, ?, ?, ?, ?, ?, ?)"
      );
      for (const ep of rows) {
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
    },
  });
  return { changed, episodeIds: touched };
}

/** A day's or month's file name without its `.jsonl`. */
const dayOf = (name: string) => name.slice(0, -".jsonl".length);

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
  const unitIds = new Set<string>();
  const dates = new Set<string>();
  const dropDate = (date: string) => {
    const oldIds = db
      .query<{ id: string }, [string]>(
        "select id from unit_lines where date = ?"
      )
      .all(date)
      .map((r) => r.id);
    for (const id of oldIds) {
      unitIds.add(id);
    }
    if (oldIds.length > 0) {
      db.run(
        "delete from unit_people_raw where unit in (select value from json_each(?))",
        [JSON.stringify(oldIds)]
      );
    }
    db.run("delete from unit_lines where date = ?", [date]);
    db.run("delete from unit_quotes where date = ?", [date]);
    dates.add(date);
  };
  const stmts = () => ({
    insPerson: db.query("insert or ignore into unit_people_raw values (?, ?)"),
    insQuote: db.query("insert or replace into unit_quotes values (?, ?, ?)"),
    insUnit: db.query(
      "insert or replace into unit_lines values (?, ?, ?, ?, ?)"
    ),
  });
  const changed = syncFolder(db, dir, Unit, {
    removed: (name) => dropDate(dayOf(name)),
    rows: (name, rows, reset) => {
      const date = dayOf(name);
      if (reset) {
        dropDate(date);
      } else {
        dates.add(date);
      }
      const ins = stmts();
      for (const u of rows) {
        unitIds.add(u.id);
        insertUnitRow(u, ins);
      }
    },
  });
  return { changed, dates, unitIds };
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
  const obsIds = new Set<string>();
  const unitIds = new Set<string>();
  const dropMonth = (month: string) => {
    const old = db
      .query<{ id: string; unit: string }, [string]>(
        "select id, unit from observation_lines where month = ?"
      )
      .all(month);
    for (const r of old) {
      obsIds.add(r.id);
      unitIds.add(r.unit);
    }
    if (old.length > 0) {
      db.run(
        "delete from obs_subjects_raw where obs_id in (select value from json_each(?))",
        [JSON.stringify(old.map((r) => r.id))]
      );
    }
    db.run("delete from observation_lines where month = ?", [month]);
  };
  // One transaction for the three: a bad line in one leaves every cursor where it was.
  return db
    .transaction(() => {
      const obsChanged = syncFolder(db, paths.observationsDir, Observation, {
        removed: (name) => dropMonth(dayOf(name)),
        rows: (name, rows, reset) => {
          const month = dayOf(name);
          if (reset) {
            dropMonth(month);
          }
          const insObs = db.query(
            "insert or replace into observation_lines (id, month, unit, date, at, channel, source_ref, importance, when_day, made_run, made_hash, raw_json) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
          );
          const insSubj = db.query(
            "insert or ignore into obs_subjects_raw values (?, ?)"
          );
          for (const o of rows) {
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
            for (const subject of o.subjects) {
              insSubj.run(o.id, subject);
            }
            if (o.about) {
              insSubj.run(o.id, o.about);
            }
          }
        },
      });
      const extChanged = syncFile(
        db,
        paths.extracted,
        Extracted,
        (rows, reset) => {
          if (reset) {
            for (const r of db
              .query<{ unit: string }, []>(
                "select distinct unit from extracted_lines"
              )
              .all()) {
              unitIds.add(r.unit);
            }
            db.run("delete from extracted_lines");
          }
          const insExt = db.query(
            "insert into extracted_lines (unit, at, run, unit_hash, continues, raw_json) values (?, ?, ?, ?, ?, ?)"
          );
          for (const e of rows) {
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
        }
      );
      const supChanged = syncFile(
        db,
        paths.supersessions,
        Supersession,
        (rows, reset) => {
          if (reset) {
            for (const r of db
              .query<{ obs_id: string }, []>(
                "select obs_id from supersession_lines"
              )
              .all()) {
              obsIds.add(r.obs_id);
            }
            db.run("delete from supersession_lines");
          }
          const insSup = db.query(
            "insert into supersession_lines (obs_id, by_id, raw_json) values (?, ?, ?)"
          );
          for (const sup of rows) {
            obsIds.add(sup.observation);
            obsIds.add(sup.by);
            insSup.run(sup.observation, sup.by, JSON.stringify(sup));
          }
        }
      );
      return {
        changed: obsChanged || extChanged || supChanged,
        obsIds,
        unitIds,
      };
    })
    .immediate();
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
