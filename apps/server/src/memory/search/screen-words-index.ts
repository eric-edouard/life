import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { digest } from "../../core/hash";
import { LIFE_STATE_DIR } from "../../core/paths";
import { openWritable } from "../../core/sqlite";
import type { Deletions } from "../corrections/deletions";
import { readUserVersion } from "../store/projection";

// Rebuildable FTS5 search index over screen words (`archive/screen.sqlite`): never memory, never exported,
// rebuilt incrementally on read by `screen-words-read.ts` via callbacks so `screen-words-gate` and
// `memory-read-purity` stay intact. `pragma secure_delete = on` and table reset + `vacuum` on deletion changes
// scrub cut and deleted terms from free pages and FTS segments in one pass.

const SCREEN_WORDS_INDEX_VERSION = 1;
export const SCREEN_WORDS_SEARCH = join(
  LIFE_STATE_DIR,
  "screen-words-search.sqlite"
);

/** Non-space-delimited scripts (Thai, Japanese Kana, CJK Ideographs, Hangul) routed to the selective trigram index. */
export const CJK_OR_THAI =
  /[\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;

const SCREEN_WORDS_INDEX_SCHEMA = `create table if not exists docs (id integer primary key, at text not null, app text not null);
create index if not exists docs_by_at on docs (at, id);
create virtual table if not exists hits using fts5(title, words, appName, tokenize = 'unicode61 remove_diacritics 2', prefix = '1 2 3');
create virtual table if not exists hits_cjk using fts5(title, words, appName, tokenize = 'trigram');
create table if not exists meta (key text primary key, value text not null)`;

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
  readRows: ScreenRowReader;
  to?: string;
  transformRow: (row: IndexedScreenRow) => IndexedScreenRow | undefined;
}

function resetTablesInTx(db: Database) {
  for (const table of ["docs", "hits", "hits_cjk", "meta"]) {
    db.run(`drop table if exists ${table}`);
  }
  db.run(SCREEN_WORDS_INDEX_SCHEMA);
}

function openIndex(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = openWritable(path, 30_000);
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
}

const metaGet = (db: Database, key: string) =>
  db
    .query<{ value: string }, [string]>("select value from meta where key = ?")
    .get(key)?.value;

const metaSet = (db: Database, key: string, value: string) => {
  db.query(
    "insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value"
  ).run(key, value);
};

const indexRow = (db: Database, row: IndexedScreenRow) => {
  db.query("insert into docs (id, at, app) values (?, ?, ?)").run(
    row.id,
    row.at,
    row.app
  );
  db.query(
    "insert into hits (rowid, title, words, appName) values (?, ?, ?, ?)"
  ).run(row.id, row.title, row.words, row.appName);
  if (CJK_OR_THAI.test(`${row.title}\n${row.words}\n${row.appName}`)) {
    db.query(
      "insert into hits_cjk (rowid, title, words, appName) values (?, ?, ?, ?)"
    ).run(row.id, row.title, row.words, row.appName);
  }
};

/** Stable digest of screen-words deletions and cuts so changes trigger scrubbing of indexed terms. */
function deletionsDigestOf(d: Deletions) {
  const refs = [...d.refs].filter((r) => r.startsWith("screen-words:")).sort();
  const cuts = [...d.cuts.entries()]
    .filter(([ref]) => ref.startsWith("screen-words:"))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([ref, list]) => [
      ref,
      [...list].sort(
        (a, b) =>
          a.from - b.from || a.to - b.to || a.digest.localeCompare(b.digest)
      ),
    ]);
  return digest("sha256", JSON.stringify({ cuts, refs }), 16);
}

function syncIndex(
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
  const currentDigest = deletionsDigestOf(deletions);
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

      // Detect shrunk/replaced archive (first row changed or last indexed id vanished) or changed deletions/cuts.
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
      const deletionsChanged = indexedLastId > 0 && applied !== currentDigest;

      let reset = false;
      if (archiveChanged || deletionsChanged) {
        resetTablesInTx(db);
        indexedLastId = 0;
        reset = true;
      }

      let maxSeenId = indexedLastId;
      readRows({ afterId: indexedLastId }, (row) => {
        if (row.id > maxSeenId) {
          maxSeenId = row.id;
        }
        const shown = transformRow(row);
        if (shown) {
          indexRow(db, shown);
        }
        return undefined;
      });

      if (maxSeenId > indexedLastId || applied !== currentDigest) {
        metaSet(db, "first_key", archiveFirstKey);
        metaSet(db, "last_id", String(maxSeenId));
        metaSet(db, "applied", currentDigest);
      }

      return { hasRows: true, needsVacuum: reset };
    })
    .immediate();

  if (needsVacuum) {
    db.run("vacuum");
  }
  return hasRows;
}

const ftsQuote = (term: string) => `"${term.replaceAll('"', '""')}"`;

/**
 * Queries the derived FTS5 index for matching screen-word row IDs (newest first), syncing incrementally first.
 * Returns `undefined` when a CJK/Thai query has a 1–2 char term too short for trigram (caller falls back to scan).
 */
export function searchScreenWordsIndex(
  query: string,
  options: ScreenIndexSearchOptions
): number[] | undefined {
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }
  const isCjkOrThai = CJK_OR_THAI.test(trimmed);
  const terms = isCjkOrThai
    ? trimmed.split(/\s+/).filter(Boolean)
    : (trimmed
        .normalize("NFKD")
        .replaceAll(/\p{M}+/gu, "")
        .match(/[\p{L}\p{N}]+/gu) ?? []);
  if (terms.length === 0) {
    return [];
  }
  if (isCjkOrThai && terms.some((t) => Array.from(t).length < 3)) {
    return undefined;
  }

  const indexPath = options.path ?? SCREEN_WORDS_SEARCH;
  let first: IndexedScreenRow | undefined;
  options.readRows({ afterId: 0 }, (row) => {
    first = row;
    return "stop";
  });
  if (!first && !existsSync(indexPath)) {
    return [];
  }

  const db = openIndex(indexPath);
  try {
    const hasRows = syncIndex(db, options);
    if (!hasRows) {
      return [];
    }
    const table = isCjkOrThai ? "hits_cjk" : "hits";
    const matchExpr = isCjkOrThai
      ? terms.map(ftsQuote).join(" ")
      : terms.map((t) => `${ftsQuote(t)}*`).join(" ");
    const rows = db
      .query<{ id: number }, [string, string, string, number]>(
        `select d.id from ${table} f join docs d on d.id = f.rowid where ${table} match ? and d.at >= ? and d.at < ? order by d.at desc, d.id desc limit ?`
      )
      .all(matchExpr, options.from ?? "", options.to ?? "9999", options.limit);
    return rows.map((r) => r.id);
  } finally {
    db.close();
  }
}
