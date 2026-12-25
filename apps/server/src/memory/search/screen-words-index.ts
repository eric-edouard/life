import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { clock, DAY } from "../../core/clock";
import type { Embedder } from "../../core/embedder";
import {
  EMBEDDER_URL,
  embedderAt,
  float16BytesOf,
  float16VectorOf,
  similarityOf,
} from "../../core/embedder";
import { digest } from "../../core/hash";
import { LIFE_STATE_DIR } from "../../core/paths";
import { openWritable } from "../../core/sqlite";
import type { Deletions } from "../corrections/deletions";
import {
  isRebuildable,
  readUserVersion,
  removeProjection,
} from "../store/projection";
import { embedderNow } from "./vectors";

// Rebuildable FTS5 + bounded local-embedding search index over screen words (`archive/screen.sqlite`): never memory,
// never exported, rebuilt incrementally on read by `screen-words-read.ts` via callbacks so `screen-words-gate` and
// `memory-read-purity` stay intact. `pragma secure_delete = on` and table reset + `vacuum` on deletion changes
// scrub cut and deleted terms and vectors from free pages and FTS segments in one pass.

const SCREEN_WORDS_INDEX_VERSION = 3;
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
create table if not exists stint_vectors (id integer primary key, at text not null, model text not null, vec blob not null);
create index if not exists stint_vectors_by_at on stint_vectors (at, id);
create table if not exists meta (key text primary key, value text not null)`;

/** Rolling horizon for local screen-word embeddings so 10 years of screen text stays compact. */
const SEMANTIC_WINDOW_DAYS = 90;
/** Maximum unembedded recent rows embedded per semantic query pass (keeps latency bounded). */
const SEMANTIC_BATCH_LIMIT = 16;
/** Maximum wait for inline query or passage embedding during a live search. */
const SEMANTIC_TIMEOUT_MS = 2500;
/** Minimum cosine similarity for a semantic screen-word hit (calibrated for EmbeddingGemma 300M asymmetric query/document cosine scores). */
const SEMANTIC_MIN_SIMILARITY = 0.38;

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("embedder timeout")), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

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

function rangeClauseOf(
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
  for (const table of ["docs", "hits", "hits_cjk", "stint_vectors", "meta"]) {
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

function openIndex(path: string) {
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

  const ranges = (
    options.ranges ?? [{ from: options.from, to: options.to }]
  ).map((r) => ({ from: r.from ?? "", to: r.to ?? "9999" }));
  if (ranges.length === 0) {
    return [];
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
    const { clause, params } = rangeClauseOf("d.at", ranges);
    const rows = db
      .query<{ id: number }, (number | string)[]>(
        `select d.id from ${table} f join docs d on d.id = f.rowid where ${table} match ? and ${clause} order by d.at desc, d.id desc limit ?`
      )
      .all(matchExpr, ...params, options.limit);
    return rows.map((r) => r.id);
  } finally {
    db.close();
  }
}

/**
 * Local semantic search over recent screen-word rows (up to 90 days) using the Mac's loopback embedder.
 * Embeds up to 16 unembedded recent rows per pass (bounded to the query timeout), stores float16 vectors in
 * `stint_vectors` of `screen-words-search.sqlite` (scrubbed on any deletion/cut), and returns `[]` gracefully when
 * semantic search is disabled or the local embedder is offline (e.g. Windows).
 */
export async function searchScreenWordsSemantic(
  query: string,
  options: ScreenIndexSearchOptions & {
    embedder?: Embedder;
    minSimilarity?: number;
    now?: Date;
    passageTimeoutMs?: number;
  }
): Promise<number[]> {
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }
  if (!options.embedder && !embedderNow()) {
    return [];
  }
  const passageTimeoutMs = options.passageTimeoutMs ?? SEMANTIC_TIMEOUT_MS;
  const emb =
    options.embedder ??
    embedderAt(EMBEDDER_URL, SEMANTIC_TIMEOUT_MS, passageTimeoutMs);
  const now = options.now ?? clock();
  const minSim = options.minSimilarity ?? SEMANTIC_MIN_SIMILARITY;
  const horizon = new Date(
    now.getTime() - SEMANTIC_WINDOW_DAYS * DAY
  ).toISOString();
  const effectiveRanges = (
    options.ranges ?? [{ from: options.from, to: options.to }]
  )
    .map((r) => ({
      from: r.from !== undefined && r.from > horizon ? r.from : horizon,
      to: r.to ?? "9999",
    }))
    .filter((r) => r.from < r.to);
  if (effectiveRanges.length === 0) {
    return [];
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

  let queryVector: number[];
  try {
    const [vec] = await withTimeout(
      emb.embed([trimmed], "query"),
      SEMANTIC_TIMEOUT_MS
    );
    if (!vec) {
      return [];
    }
    queryVector = vec;
  } catch {
    return [];
  }

  const db = openIndex(indexPath);
  try {
    const hasRows = syncIndex(db, options);
    if (!hasRows) {
      return [];
    }
    db.query("delete from stint_vectors where at < ? or model != ?").run(
      horizon,
      emb.model
    );

    const { clause: docsClause, params: docsParams } = rangeClauseOf(
      "d.at",
      effectiveRanges
    );
    const missingIds = db
      .query<{ id: number }, (number | string)[]>(
        `select d.id from docs d left join stint_vectors v on v.id = d.id
         where v.id is null and ${docsClause}
         order by d.at desc, d.id desc limit ?`
      )
      .all(...docsParams, SEMANTIC_BATCH_LIMIT)
      .map((r) => r.id);

    if (missingIds.length > 0) {
      const toEmbed: IndexedScreenRow[] = [];
      options.readRows({ ids: missingIds }, (row) => {
        const shown = options.transformRow(row);
        if (shown) {
          toEmbed.push(shown);
        }
        return undefined;
      });
      if (toEmbed.length > 0) {
        try {
          const texts = toEmbed.map(
            (r) => `${r.appName} ${r.title}\n${r.words.slice(0, 1200)}`
          );
          const vectors = await withTimeout(
            emb.embed(texts, "passage"),
            passageTimeoutMs
          );
          db.transaction(() => {
            const stmt = db.query(
              "insert or replace into stint_vectors (id, at, model, vec) values (?, ?, ?, ?)"
            );
            for (let i = 0; i < toEmbed.length; i += 1) {
              const row = toEmbed[i];
              const vec = vectors[i];
              if (row && vec) {
                stmt.run(row.id, row.at, emb.model, float16BytesOf(vec));
              }
            }
          }).immediate();
        } catch {
          // Embedder unavailable or slow mid-batch: still score any vectors already stored.
        }
      }
    }

    const limit = Math.max(0, options.limit);
    if (limit === 0) {
      return [];
    }
    const { clause: vecClause, params: vecParams } = rangeClauseOf(
      "at",
      effectiveRanges
    );
    const top: { id: number; sim: number }[] = [];
    const iter = db
      .query<{ id: number; vec: Uint8Array }, string[]>(
        `select id, vec from stint_vectors where model = ? and ${vecClause} order by at desc, id desc`
      )
      .iterate(emb.model, ...vecParams);

    for (const item of iter) {
      const sim = similarityOf(queryVector, float16VectorOf(item.vec));
      if (!(sim >= minSim)) {
        continue;
      }
      if (top.length === limit && (top.at(-1)?.sim ?? 0) >= sim) {
        continue;
      }
      const before = top.findIndex((b) => b.sim < sim);
      if (before === -1) {
        top.push({ id: item.id, sim });
      } else {
        top.splice(before, 0, { id: item.id, sim });
        if (top.length > limit) {
          top.pop();
        }
      }
    }
    return top.map((s) => s.id);
  } finally {
    db.close();
  }
}
