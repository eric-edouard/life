import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { digest } from "../../core/hash";
import { LIFE_STATE_DIR } from "../../core/paths";
import type { Deletions } from "../corrections/deletions";
import type { ScreenWordsSpan } from "../refs/refs";
import { parseScreenWordsRef, screenWordsRefOf } from "../refs/refs";
import type { DualFtsSpec } from "./fts-dual-table";
import {
  CJK_OR_THAI,
  cjkGramsOf,
  deleteDualFtsRow,
  dualFtsSchemaOf,
  insertDualFtsRow,
  openVersionedFtsDb,
  optimizeDualFts,
  resetFtsTables,
} from "./fts-dual-table";

export { CJK_OR_THAI } from "./fts-dual-table";

// Rebuildable FTS5 + CJK/Thai gram + local-embedding search index over screen words (`archive/screen.sqlite`): never
// memory, never exported, maintained incrementally on capture (`remember-screen.ts`) and read (`screen-words-read.ts`).
// `pragma secure_delete = on` scrubs deleted/cut row data in place without full-archive rebuilds or VACUUM.

const SCREEN_WORDS_INDEX_VERSION = 6;
export const SCREEN_WORDS_SEARCH = join(
  LIFE_STATE_DIR,
  "screen-words-search.sqlite"
);

const SCREEN_WORDS_FTS: DualFtsSpec = {
  columns: ["title", "words", "appName"],
  primary: "hits",
  routePattern: CJK_OR_THAI,
  trigram: "hits_cjk",
};

const SCREEN_WORDS_TABLES = [
  "docs",
  SCREEN_WORDS_FTS.primary,
  SCREEN_WORDS_FTS.trigram,
  "cjk_grams",
  "stint_vectors",
  "meta",
] as const;

const SCREEN_WORDS_INDEX_SCHEMA = `create table if not exists docs (id integer primary key, at text not null, app text not null);
create index if not exists docs_by_at on docs (at, id);
${dualFtsSchemaOf(SCREEN_WORDS_FTS)}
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

const resetTablesInTx = (db: Database) =>
  resetFtsTables(db, SCREEN_WORDS_TABLES, SCREEN_WORDS_INDEX_SCHEMA);

export const openIndex = (path: string) =>
  openVersionedFtsDb(path, {
    dropTables: SCREEN_WORDS_TABLES,
    rebuildOnCorrupt: true,
    schema: SCREEN_WORDS_INDEX_SCHEMA,
    version: SCREEN_WORDS_INDEX_VERSION,
  });

export const metaGet = (db: Database, key: string) =>
  db
    .query<{ value: string }, [string]>("select value from meta where key = ?")
    .get(key)?.value;

export const metaSet = (db: Database, key: string, value: string) => {
  db.query(
    "insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value"
  ).run(key, value);
};

function deleteRowFromIndex(db: Database, id: number) {
  db.query("delete from docs where id = ?").run(id);
  deleteDualFtsRow(db, SCREEN_WORDS_FTS, id);
  db.query("delete from cjk_grams where id = ?").run(id);
  db.query("delete from stint_vectors where id = ?").run(id);
}

export const indexRow = (db: Database, row: IndexedScreenRow) => {
  db.query("insert or replace into docs (id, at, app) values (?, ?, ?)").run(
    row.id,
    row.at,
    row.app
  );
  if (
    insertDualFtsRow(db, SCREEN_WORDS_FTS, row.id, [
      row.title,
      row.words,
      row.appName,
    ])
  ) {
    const gramStmt = db.query(
      "insert or ignore into cjk_grams (gram, at, id) values (?, ?, ?)"
    );
    for (const gram of cjkGramsOf(
      `${row.title}\n${row.words}\n${row.appName}`
    )) {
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

/** Whether a screen-word row falls inside a deletion/fetch span (numeric instant comparison, case-insensitive app). */
export const isRowInScreenSpan = (
  row: Pick<IndexedScreenRow, "app" | "at">,
  span: ScreenWordsSpan
): boolean => {
  const rowAt = Date.parse(row.at);
  return (
    rowAt >= Date.parse(span.from) &&
    rowAt < Date.parse(span.to) &&
    (span.app === undefined || span.app.toLowerCase() === row.app.toLowerCase())
  );
};

/** Parsed screen-word deletion spans in `d.refs`, hoisted once per read or batch. */
export const screenDeletionSpansOf = (d: Deletions): ScreenWordsSpan[] =>
  [...d.refs].flatMap((ref) => {
    const named = parseScreenWordsRef(ref);
    return named && "span" in named ? [named.span] : [];
  });

function removeDeletedRef(db: Database, ref: string) {
  const parsed = parseScreenWordsRef(ref);
  if (!parsed || "error" in parsed) {
    return;
  }
  if ("id" in parsed) {
    deleteRowFromIndex(db, parsed.id);
    return;
  }
  const { span } = parsed;
  const rows = db
    .query<{ app: string; at: string; id: number }, [string, string]>(
      "select id, at, app from docs where at >= ? and at < ?"
    )
    .all(span.from, span.to);
  for (const row of rows) {
    if (isRowInScreenSpan(row, span)) {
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
  const { span } = parsed;
  options.readRows({ from: span.from, to: span.to }, (row) => {
    if (row.id <= indexedLastId && isRowInScreenSpan(row, span)) {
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
    optimizeDualFts(db, SCREEN_WORDS_FTS, {
      docCount,
      fullOptimizeLimit: FTS_FULL_OPTIMIZE_LIMIT,
      mergePages: FTS_INCREMENTAL_MERGE_PAGES,
    });
  }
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

/** Whether any archive row or existing index file exists, so callers skip empty archives before opening SQLite or embedding. */
export function hasScreenIndexOrRows({
  path = SCREEN_WORDS_SEARCH,
  readRows,
}: Pick<ScreenIndexSearchOptions, "path" | "readRows">): boolean {
  let first: IndexedScreenRow | undefined;
  readRows({ afterId: 0 }, (row) => {
    first = row;
    return "stop";
  });
  return first !== undefined || existsSync(path);
}

/** Opens and syncs the derived screen-words index, or returns `undefined` when empty (closing on empty or error). */
export function openSyncedScreenIndex(
  options: Pick<
    ScreenIndexSearchOptions,
    "deletions" | "path" | "readRows" | "transformRow"
  >
): Database | undefined {
  if (!hasScreenIndexOrRows(options)) {
    return undefined;
  }
  const db = openIndex(options.path ?? SCREEN_WORDS_SEARCH);
  try {
    if (syncIndex(db, options)) {
      return db;
    }
  } catch (error) {
    db.close();
    throw error;
  }
  db.close();
  return undefined;
}
