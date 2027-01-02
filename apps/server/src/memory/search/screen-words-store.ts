import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { digest } from "../../core/hash";
import { LIFE_STATE_DIR } from "../../core/paths";
import { openWritable } from "../../core/sqlite";
import type { Deletions } from "../corrections/deletions";
import { parseScreenWordsRef, screenWordsRefOf } from "../refs/refs";
import {
  isRebuildable,
  readUserVersion,
  removeProjection,
} from "../store/projection";

// Rebuildable FTS5 + CJK/Thai gram + local-embedding search index over screen words (`archive/screen.sqlite`): never
// memory, never exported, maintained incrementally on capture (`remember-screen.ts`) and read (`screen-words-read.ts`).
// `pragma secure_delete = on` scrubs deleted/cut row data in place without full-archive rebuilds or VACUUM.

const SCREEN_WORDS_INDEX_VERSION = 6;
export const SCREEN_WORDS_SEARCH = join(
  LIFE_STATE_DIR,
  "screen-words-search.sqlite"
);

/** Non-space-delimited scripts (Thai, Japanese Kana, CJK Ideographs, Hangul) routed to trigram + short-gram indexes. */
export const CJK_OR_THAI =
  /[\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;
export const CJK_OR_THAI_RUNS =
  /[\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]+/g;

const SCREEN_WORDS_INDEX_SCHEMA = `create table if not exists docs (id integer primary key, at text not null, app text not null);
create index if not exists docs_by_at on docs (at, id);
create virtual table if not exists hits using fts5(title, words, appName, tokenize = 'unicode61 remove_diacritics 2', prefix = '1 2 3');
create virtual table if not exists hits_cjk using fts5(title, words, appName, tokenize = 'trigram');
create table if not exists cjk_grams (gram text not null, at text not null, id integer not null, primary key (gram, at, id)) without rowid;
create index if not exists cjk_grams_by_id on cjk_grams (id);
create table if not exists stint_vectors (id integer primary key, at text not null, model text not null, vec blob not null, b0 integer not null, b1 integer not null, b2 integer not null, b3 integer not null);
create index if not exists stint_vectors_by_at on stint_vectors (model, at, id);
create index if not exists stint_vectors_b0 on stint_vectors (model, b0, at, id);
create index if not exists stint_vectors_b1 on stint_vectors (model, b1, at, id);
create index if not exists stint_vectors_b2 on stint_vectors (model, b2, at, id);
create index if not exists stint_vectors_b3 on stint_vectors (model, b3, at, id);
create table if not exists meta (key text primary key, value text not null)`;

/** Above this many indexed docs, deletion deltas run bounded incremental FTS5 merges instead of full `optimize`. */
const FTS_FULL_OPTIMIZE_LIMIT = 2000;
/** Pages merged per FTS5 incremental merge step on large archives. */
const FTS_INCREMENTAL_MERGE_PAGES = 128;

export interface IndexedScreenRow {
  app: string;
  appName: string;
  at: string;
  id: number;
  title: string;
  words: string;
}

export type ScreenRowReader = (
  asked: {
    afterId?: number;
    from?: string;
    id?: number;
    ids?: readonly number[];
    to?: string;
  },
  visit: (row: IndexedScreenRow) => "stop" | undefined
) => void;

export interface ScreenIndexSearchOptions {
  deletions: Deletions;
  from?: string;
  limit: number;
  path?: string;
  ranges?: readonly { from?: string; to?: string }[];
  readRows: ScreenRowReader;
  to?: string;
  transformRow: (row: IndexedScreenRow) => IndexedScreenRow | undefined;
}

const SerializedDeletionsStateSchema = z.object({
  cuts: z.array(
    z.tuple([
      z.string(),
      z.array(
        z.object({ digest: z.string(), from: z.number(), to: z.number() })
      ),
    ])
  ),
  refs: z.array(z.string()),
});
export type SerializedDeletionsState = z.infer<
  typeof SerializedDeletionsStateSchema
>;

export function rangeClauseOf(
  column: string,
  ranges: readonly { from: string; to: string }[]
): { clause: string; params: string[] } {
  const parts: string[] = [];
  const params: string[] = [];
  for (const { from, to } of ranges) {
    parts.push(`(${column} >= ? and ${column} < ?)`);
    params.push(from, to);
  }
  return { clause: `(${parts.join(" or ")})`, params };
}

function resetTablesInTx(db: Database) {
  for (const table of [
    "docs",
    "hits",
    "hits_cjk",
    "cjk_grams",
    "stint_vectors",
    "meta",
  ]) {
    db.run(`drop table if exists ${table}`);
  }
  db.run(SCREEN_WORDS_INDEX_SCHEMA);
}

function initIndex(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = openWritable(path, 30_000);
  try {
    db.run("pragma secure_delete = on");
    const needsVacuum = db
      .transaction(() => {
        if (readUserVersion(db) !== SCREEN_WORDS_INDEX_VERSION) {
          resetTablesInTx(db);
          db.run(`pragma user_version = ${SCREEN_WORDS_INDEX_VERSION}`);
          return true;
        }
        db.run(SCREEN_WORDS_INDEX_SCHEMA);
        return false;
      })
      .immediate();
    if (needsVacuum) {
      db.run("vacuum");
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openIndex(path: string) {
  try {
    return initIndex(path);
  } catch (error) {
    if (!isRebuildable(error)) {
      throw error;
    }
    removeProjection(path);
    return initIndex(path);
  }
}

export const metaGet = (db: Database, key: string) =>
  db
    .query<{ value: string }, [string]>("select value from meta where key = ?")
    .get(key)?.value;

export const metaSet = (db: Database, key: string, value: string) => {
  db.query(
    "insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value"
  ).run(key, value);
};

/** Distinct 1-char and 2-char CJK/Thai codepoint grams for fast indexed short-query lookup without full table scans. */
function cjkGramsOf(text: string): string[] {
  const grams = new Set<string>();
  const lower = text.toLowerCase();
  for (const match of lower.matchAll(CJK_OR_THAI_RUNS)) {
    const chars = Array.from(match[0]);
    for (let i = 0; i < chars.length; i += 1) {
      const ch = chars[i];
      if (ch !== undefined) {
        grams.add(ch);
      }
      const next = chars[i + 1];
      if (ch !== undefined && next !== undefined) {
        grams.add(`${ch}${next}`);
      }
    }
  }
  return [...grams];
}

function deleteRowFromIndex(db: Database, id: number) {
  db.query("delete from docs where id = ?").run(id);
  db.query("delete from hits where rowid = ?").run(id);
  db.query("delete from hits_cjk where rowid = ?").run(id);
  db.query("delete from cjk_grams where id = ?").run(id);
  db.query("delete from stint_vectors where id = ?").run(id);
}

export const indexRow = (db: Database, row: IndexedScreenRow) => {
  db.query("insert or replace into docs (id, at, app) values (?, ?, ?)").run(
    row.id,
    row.at,
    row.app
  );
  db.query(
    "insert or replace into hits (rowid, title, words, appName) values (?, ?, ?, ?)"
  ).run(row.id, row.title, row.words, row.appName);
  const combined = `${row.title}\n${row.words}\n${row.appName}`;
  if (CJK_OR_THAI.test(combined)) {
    db.query(
      "insert or replace into hits_cjk (rowid, title, words, appName) values (?, ?, ?, ?)"
    ).run(row.id, row.title, row.words, row.appName);
    const gramStmt = db.query(
      "insert or ignore into cjk_grams (gram, at, id) values (?, ?, ?)"
    );
    for (const gram of cjkGramsOf(combined)) {
      gramStmt.run(gram, row.at, row.id);
    }
  }
};

/** Stable serialized state + digest of screen-words deletions and cuts for incremental index updates. */
export function deletionsStateOf(d: Deletions): {
  digest: string;
  json: string;
  state: SerializedDeletionsState;
} {
  const refs = [...d.refs].filter((r) => r.startsWith("screen-words:")).sort();
  const cuts: SerializedDeletionsState["cuts"] = [...d.cuts.entries()]
    .filter(([ref]) => ref.startsWith("screen-words:"))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([ref, list]) => [
      ref,
      [...list]
        .map((c) => ({ digest: c.digest, from: c.from, to: c.to }))
        .sort(
          (a, b) =>
            a.from - b.from || a.to - b.to || a.digest.localeCompare(b.digest)
        ),
    ]);
  const state: SerializedDeletionsState = { cuts, refs };
  const json = JSON.stringify(state);
  return { digest: digest("sha256", json, 16), json, state };
}

function parseSavedState(
  raw: string | undefined
): SerializedDeletionsState | undefined {
  if (raw === undefined || raw === "") {
    return undefined;
  }
  try {
    const parsed = SerializedDeletionsStateSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    // Corrupted metadata falls back to full rebuild.
    return undefined;
  }
}

function removeDeletedRef(db: Database, ref: string) {
  const parsed = parseScreenWordsRef(ref);
  if (!parsed || "error" in parsed) {
    return;
  }
  if ("id" in parsed) {
    deleteRowFromIndex(db, parsed.id);
    return;
  }
  const { app, from, to } = parsed.span;
  const rows = db
    .query<{ app: string; id: number }, [string, string]>(
      "select id, app from docs where at >= ? and at < ?"
    )
    .all(from, to);
  const appLower = app?.toLowerCase();
  for (const row of rows) {
    if (appLower === undefined || row.app.toLowerCase() === appLower) {
      deleteRowFromIndex(db, row.id);
    }
  }
}

function reindexSingleRow(
  db: Database,
  id: number,
  {
    readRows,
    transformRow,
  }: Pick<ScreenIndexSearchOptions, "readRows" | "transformRow">
) {
  deleteRowFromIndex(db, id);
  readRows({ id }, (row) => {
    const shown = transformRow(row);
    if (shown) {
      indexRow(db, shown);
    }
    return "stop";
  });
}

function restoreRemovedRef(
  db: Database,
  ref: string,
  indexedLastId: number,
  options: Pick<ScreenIndexSearchOptions, "readRows" | "transformRow">
) {
  const parsed = parseScreenWordsRef(ref);
  if (!parsed || "error" in parsed) {
    return;
  }
  if ("id" in parsed) {
    if (parsed.id <= indexedLastId) {
      reindexSingleRow(db, parsed.id, options);
    }
    return;
  }
  const { app, from, to } = parsed.span;
  const appLower = app?.toLowerCase();
  options.readRows({ from, to }, (row) => {
    if (
      row.id <= indexedLastId &&
      (appLower === undefined || row.app.toLowerCase() === appLower)
    ) {
      deleteRowFromIndex(db, row.id);
      const shown = options.transformRow(row);
      if (shown) {
        indexRow(db, shown);
      }
    }
    return undefined;
  });
}

/** Applies only the delta between previous and current deletions/cuts without rebuilding the archive or running VACUUM. */
function applyDeletionDelta(
  db: Database,
  prev: SerializedDeletionsState,
  curr: SerializedDeletionsState,
  indexedLastId: number,
  options: Pick<ScreenIndexSearchOptions, "readRows" | "transformRow">
) {
  let deletedAny = false;
  const prevRefs = new Set(prev.refs);
  const currRefs = new Set(curr.refs);
  for (const ref of prev.refs) {
    if (!currRefs.has(ref)) {
      restoreRemovedRef(db, ref, indexedLastId, options);
    }
  }
  for (const ref of curr.refs) {
    if (!prevRefs.has(ref)) {
      removeDeletedRef(db, ref);
      deletedAny = true;
    }
  }

  const prevCuts = new Map(
    prev.cuts.map(([ref, list]) => [ref, JSON.stringify(list)])
  );
  const currCuts = new Map(
    curr.cuts.map(([ref, list]) => [ref, JSON.stringify(list)])
  );
  const touchedCutRefs = new Set([...prevCuts.keys(), ...currCuts.keys()]);
  for (const ref of touchedCutRefs) {
    if (prevCuts.get(ref) === currCuts.get(ref)) {
      continue;
    }
    const parsed = parseScreenWordsRef(ref);
    if (parsed && "id" in parsed && parsed.id <= indexedLastId) {
      reindexSingleRow(db, parsed.id, options);
      deletedAny = true;
    }
  }
  // Merge FTS5 tombstone segments in place so `secure_delete = on` zeroes deleted/cut terms; bound merge work on multi-year archives.
  if (deletedAny) {
    const docCount =
      db.query<{ n: number }, []>("select count(*) as n from docs").get()?.n ??
      0;
    if (docCount <= FTS_FULL_OPTIMIZE_LIMIT) {
      db.run("insert into hits(hits) values('optimize')");
      db.run("insert into hits_cjk(hits_cjk) values('optimize')");
    } else {
      // Negative N forces SQLite FTS5 to start a bounded merge even with < 4 segments so tombstones scrub on disk.
      db.run(
        `insert into hits(hits, rank) values('merge', -${FTS_INCREMENTAL_MERGE_PAGES})`
      );
      db.run(
        `insert into hits_cjk(hits_cjk, rank) values('merge', -${FTS_INCREMENTAL_MERGE_PAGES})`
      );
    }
  }
}

export function syncIndex(
  db: Database,
  {
    deletions,
    readRows,
    transformRow,
  }: Pick<ScreenIndexSearchOptions, "deletions" | "readRows" | "transformRow">
) {
  let first: IndexedScreenRow | undefined;
  readRows({ afterId: 0 }, (row) => {
    first = row;
    return "stop";
  });

  const archiveFirstKey = first ? `${first.id}:${first.at}` : "";
  const curr = deletionsStateOf(deletions);
  const { hasRows, needsVacuum } = db
    .transaction(() => {
      let indexedLastId = Number(metaGet(db, "last_id") ?? "0");
      const indexedFirstKey = metaGet(db, "first_key") ?? "";
      const applied = metaGet(db, "applied") ?? "";

      if (!first) {
        if (indexedLastId > 0) {
          resetTablesInTx(db);
          return { hasRows: false, needsVacuum: true };
        }
        return { hasRows: false, needsVacuum: false };
      }

      let lastStillExists = indexedLastId === 0;
      if (indexedLastId > 0) {
        readRows({ id: indexedLastId }, () => {
          lastStillExists = true;
          return "stop";
        });
      }
      const archiveChanged =
        !lastStillExists ||
        (indexedFirstKey !== "" && indexedFirstKey !== archiveFirstKey);
      const deletionsChanged = indexedLastId > 0 && applied !== curr.digest;

      let reset = false;
      if (archiveChanged) {
        resetTablesInTx(db);
        indexedLastId = 0;
        reset = true;
      } else if (deletionsChanged) {
        const prevState = parseSavedState(metaGet(db, "applied_state"));
        if (prevState) {
          applyDeletionDelta(db, prevState, curr.state, indexedLastId, {
            readRows,
            transformRow,
          });
        } else {
          resetTablesInTx(db);
          indexedLastId = 0;
          reset = true;
        }
      }

      let maxSeenId = indexedLastId;
      readRows({ afterId: indexedLastId }, (row) => {
        if (row.id > maxSeenId) {
          maxSeenId = row.id;
        }
        const shown = transformRow(row);
        if (shown) {
          if (deletions.cuts.has(screenWordsRefOf(row.id))) {
            // Scrub any pre-cut background vector so semantic search re-embeds only the surviving words.
            db.query("delete from stint_vectors where id = ?").run(row.id);
          }
          indexRow(db, shown);
        } else {
          // Scrub any background vector written before this row was deleted.
          db.query("delete from stint_vectors where id = ?").run(row.id);
        }
        return undefined;
      });

      if (maxSeenId > indexedLastId || applied !== curr.digest) {
        metaSet(db, "first_key", archiveFirstKey);
        metaSet(db, "last_id", String(maxSeenId));
        metaSet(db, "applied", curr.digest);
        metaSet(db, "applied_state", curr.json);
      }

      return { hasRows: true, needsVacuum: reset };
    })
    .immediate();

  if (needsVacuum) {
    db.run("vacuum");
  }
  return hasRows;
}
