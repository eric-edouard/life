import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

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
import { redact } from "../../core/redact";
import { openWritable } from "../../core/sqlite";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isGone } from "../corrections/deletions";
import { parseScreenWordsRef, screenWordsRefOf } from "../refs/refs";
import {
  isRebuildable,
  readUserVersion,
  removeProjection,
} from "../store/projection";
import { embedderNow } from "./vectors";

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
const CJK_OR_THAI_RUNS =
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

/** Rows embedded per batch during live search catch-up or background indexing. */
const SEMANTIC_BATCH_SIZE = 32;
/** Maximum catch-up batches attempted during a single live semantic query before returning stored hits. */
const SEMANTIC_MAX_BATCHES = 8;
/** Maximum wait for inline query or passage embedding during a live search. */
const SEMANTIC_TIMEOUT_MS = 2500;
/** Minimum cosine similarity for a semantic screen-word hit (calibrated for EmbeddingGemma 300M asymmetric query/document cosine scores). */
const SEMANTIC_MIN_SIMILARITY = 0.38;
/** Above this many stored vectors in range, semantic search uses indexed 4-band SimHash LSH instead of a full scan. */
const SEMANTIC_EXACT_SCAN_LIMIT = 2000;
/** Hard upper bound on candidate vectors exact-reranked per multi-year LSH semantic query. */
const SEMANTIC_CANDIDATE_CAP = 4000;
/** Above this many indexed docs, deletion deltas run bounded incremental FTS5 merges instead of full `optimize`. */
const FTS_FULL_OPTIMIZE_LIMIT = 2000;
/** Pages merged per FTS5 incremental merge step on large archives. */
const FTS_INCREMENTAL_MERGE_PAGES = 128;

const LSH_BANDS = 4;
const LSH_BITS_PER_BAND = 8;
const LSH_TOTAL_BITS = LSH_BANDS * LSH_BITS_PER_BAND;
const LSH_BAND_COLUMNS = ["b0", "b1", "b2", "b3"] as const;
const lshPlanesByDim = new Map<number, Float32Array>();

/** Deterministic Gaussian hyperplanes (Charikar SimHash) cached per embedding dimension for O(1) multi-year LSH lookup. */
function lshPlanesOf(dim: number): Float32Array {
  const existing = lshPlanesByDim.get(dim);
  if (existing) {
    return existing;
  }
  const planes = new Float32Array(LSH_TOTAL_BITS * dim);
  // Deterministic Lehmer (Park-Miller) PRNG: pure arithmetic, zero bitwise ops.
  let state = (1_281_975_909 + dim * 7919) % 2_147_483_647;
  if (state <= 0) {
    state += 2_147_483_646;
  }
  const nextUniform = () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  for (let i = 0; i < planes.length; i += 2) {
    const u1 = Math.max(1e-7, nextUniform());
    const u2 = nextUniform();
    const r = Math.sqrt(-2 * Math.log(u1));
    const theta = 2 * Math.PI * u2;
    planes[i] = r * Math.cos(theta);
    if (i + 1 < planes.length) {
      planes[i + 1] = r * Math.sin(theta);
    }
  }
  lshPlanesByDim.set(dim, planes);
  return planes;
}

function lshBandsOf(vec: readonly number[]): [number, number, number, number] {
  const dim = vec.length;
  if (dim === 0) {
    return [0, 0, 0, 0];
  }
  const planes = lshPlanesOf(dim);
  const bands: [number, number, number, number] = [0, 0, 0, 0];
  for (let band = 0; band < LSH_BANDS; band += 1) {
    let code = 0;
    for (let bit = 0; bit < LSH_BITS_PER_BAND; bit += 1) {
      const offset = (band * LSH_BITS_PER_BAND + bit) * dim;
      let dot = 0;
      for (let d = 0; d < dim; d += 1) {
        dot += (vec[d] ?? 0) * (planes[offset + d] ?? 0);
      }
      if (dot >= 0) {
        code += 2 ** bit;
      }
    }
    bands[band] = code;
  }
  return bands;
}

function oneBitNeighborsOf(band: number): number[] {
  const out: number[] = [];
  for (let bit = 0; bit < LSH_BITS_PER_BAND; bit += 1) {
    const bitValue = 2 ** bit;
    const hasBit = Math.floor(band / bitValue) % 2 === 1;
    out.push(hasBit ? band - bitValue : band + bitValue);
  }
  return out;
}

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
type SerializedDeletionsState = z.infer<typeof SerializedDeletionsStateSchema>;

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

const indexRow = (db: Database, row: IndexedScreenRow) => {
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
function deletionsStateOf(d: Deletions): {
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

const ftsQuote = (term: string) => `"${term.replaceAll('"', '""')}"`;

interface ParsedQueryTerms {
  latinTerms: string[];
  shortGrams: string[];
  trigramTerms: string[];
}

function parseQueryTerms(trimmed: string): ParsedQueryTerms {
  const latinTerms: string[] = [];
  const shortGrams: string[] = [];
  const trigramTerms: string[] = [];
  for (const part of trimmed.split(/\s+/).filter(Boolean)) {
    if (!CJK_OR_THAI.test(part)) {
      const tokens =
        part
          .normalize("NFKD")
          .replaceAll(/\p{M}+/gu, "")
          .match(/[\p{L}\p{N}]+/gu) ?? [];
      latinTerms.push(...tokens);
      continue;
    }
    const lower = part.toLowerCase();
    // Route any >=3-char token containing CJK/Thai whole to trigram FTS5 so mixed tokens like "東京駅Beta" or "ไทย2026" match.
    if (Array.from(lower).length >= 3) {
      trigramTerms.push(lower);
      continue;
    }
    for (const run of lower.matchAll(CJK_OR_THAI_RUNS)) {
      shortGrams.push(run[0]);
    }
  }
  return {
    latinTerms: [...new Set(latinTerms)],
    shortGrams: [...new Set(shortGrams)],
    trigramTerms: [...new Set(trigramTerms)],
  };
}

function runIndexedQuery(
  db: Database,
  parsed: ParsedQueryTerms,
  ranges: readonly { from: string; to: string }[],
  limit: number
): number[] {
  const { latinTerms, shortGrams, trigramTerms } = parsed;
  if (
    shortGrams.length === 0 &&
    trigramTerms.length === 0 &&
    latinTerms.length > 0
  ) {
    const matchExpr = latinTerms.map((t) => `${ftsQuote(t)}*`).join(" ");
    const { clause, params } = rangeClauseOf("d.at", ranges);
    return db
      .query<{ id: number }, (number | string)[]>(
        `select d.id from hits f join docs d on d.id = f.rowid where hits match ? and ${clause} order by d.at desc, d.id desc limit ?`
      )
      .all(matchExpr, ...params, limit)
      .map((r) => r.id);
  }

  if (
    shortGrams.length === 0 &&
    latinTerms.length === 0 &&
    trigramTerms.length > 0
  ) {
    const matchExpr = trigramTerms.map(ftsQuote).join(" ");
    const { clause, params } = rangeClauseOf("d.at", ranges);
    return db
      .query<{ id: number }, (number | string)[]>(
        `select d.id from hits_cjk f join docs d on d.id = f.rowid where hits_cjk match ? and ${clause} order by d.at desc, d.id desc limit ?`
      )
      .all(matchExpr, ...params, limit)
      .map((r) => r.id);
  }

  if (
    shortGrams.length === 1 &&
    trigramTerms.length === 0 &&
    latinTerms.length === 0
  ) {
    const gram = shortGrams[0] ?? "";
    const { clause, params } = rangeClauseOf("at", ranges);
    return db
      .query<{ id: number }, (number | string)[]>(
        `select id from cjk_grams where gram = ? and ${clause} order by at desc, id desc limit ?`
      )
      .all(gram, ...params, limit)
      .map((r) => r.id);
  }

  const { clause: gramClause, params: gramParams } = rangeClauseOf(
    "g.at",
    ranges
  );
  const predicates: string[] = [];
  const params: (number | string)[] = [];

  // Drive from `cjk_grams` when any short gram is present so multi-gram queries never scan `docs_by_at`.
  let fromClause = "from docs d";
  if (shortGrams.length > 0) {
    const firstGram = shortGrams[0] ?? "";
    const { clause: g0Clause, params: g0Params } = rangeClauseOf(
      "g0.at",
      ranges
    );
    fromClause = "from cjk_grams g0 join docs d on d.id = g0.id";
    predicates.push(`g0.gram = ? and ${g0Clause}`);
    params.push(firstGram, ...g0Params);
    for (const gram of shortGrams.slice(1)) {
      predicates.push(
        `exists (select 1 from cjk_grams g where g.gram = ? and g.id = d.id and ${gramClause})`
      );
      params.push(gram, ...gramParams);
    }
  } else {
    const { clause: docsClause, params: docsParams } = rangeClauseOf(
      "d.at",
      ranges
    );
    predicates.push(docsClause);
    params.push(...docsParams);
  }
  if (trigramTerms.length > 0) {
    predicates.push(
      "d.id in (select rowid from hits_cjk where hits_cjk match ?)"
    );
    params.push(trigramTerms.map(ftsQuote).join(" "));
  }
  if (latinTerms.length > 0) {
    predicates.push("d.id in (select rowid from hits where hits match ?)");
    params.push(latinTerms.map((t) => `${ftsQuote(t)}*`).join(" "));
  }

  return db
    .query<{ id: number }, (number | string)[]>(
      `select d.id ${fromClause} where ${predicates.join(" and ")} order by d.at desc, d.id desc limit ?`
    )
    .all(...params, limit)
    .map((r) => r.id);
}

/**
 * Queries the derived FTS5 + CJK/Thai gram index for matching screen-word row IDs (newest first), syncing
 * incrementally first. Every query class (including 1–2 char CJK/Thai and mixed terms) uses an index.
 */
export function searchScreenWordsIndex(
  query: string,
  options: ScreenIndexSearchOptions
): number[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }
  const parsed = parseQueryTerms(trimmed);
  if (
    parsed.latinTerms.length === 0 &&
    parsed.shortGrams.length === 0 &&
    parsed.trigramTerms.length === 0
  ) {
    return [];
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
    return runIndexedQuery(db, parsed, ranges, options.limit);
  } finally {
    db.close();
  }
}

const passageTextOf = (r: IndexedScreenRow) =>
  `${r.appName} ${r.title}\n${r.words.slice(0, 1200)}`;

function storeVectorsInTx(
  db: Database,
  rows: readonly IndexedScreenRow[],
  vectors: readonly (number[] | undefined)[],
  model: string
) {
  db.transaction(() => {
    const stmt = db.query(
      "insert or replace into stint_vectors (id, at, model, vec, b0, b1, b2, b3) values (?, ?, ?, ?, ?, ?, ?, ?)"
    );
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const vec = vectors[i];
      if (row && vec) {
        const [b0, b1, b2, b3] = lshBandsOf(vec);
        stmt.run(row.id, row.at, model, float16BytesOf(vec), b0, b1, b2, b3);
      }
    }
  }).immediate();
}

const isDeletedOrCut = (row: IndexedScreenRow, d: Deletions): boolean => {
  const ref = screenWordsRefOf(row.id);
  if (isGone(ref, d) || d.cuts.has(ref)) {
    return true;
  }
  const rowAt = Date.parse(row.at);
  for (const deletedRef of d.refs) {
    const parsed = parseScreenWordsRef(deletedRef);
    if (!parsed || !("span" in parsed)) {
      continue;
    }
    const { app, from, to } = parsed.span;
    if (
      rowAt >= Date.parse(from) &&
      rowAt < Date.parse(to) &&
      (app === undefined || app.toLowerCase() === row.app.toLowerCase())
    ) {
      return true;
    }
  }
  return false;
};

/**
 * Incrementally indexes and locally embeds newly captured screen rows on the capture path (`remember-screen.ts`) so
 * semantic recall stays warm across bursts without blocking search or making any cloud calls.
 */
export async function indexScreenWordRowsInBackground(
  rows: readonly IndexedScreenRow[],
  {
    deletions,
    embedder,
    path = SCREEN_WORDS_SEARCH,
    timeoutMs = SEMANTIC_TIMEOUT_MS,
  }: {
    deletions?: Deletions;
    embedder?: Embedder;
    path?: string;
    timeoutMs?: number;
  } = {}
): Promise<void> {
  if (rows.length === 0) {
    return;
  }
  const sorted = [...rows]
    .sort((a, b) => a.id - b.id)
    .map((row) => ({
      ...row,
      title: redact(row.title),
      words: redact(row.words),
    }));
  const emb =
    embedder ??
    (embedderNow()
      ? embedderAt(EMBEDDER_URL, timeoutMs, timeoutMs)
      : undefined);

  let vectors: (number[] | undefined)[] | undefined;
  if (emb) {
    try {
      vectors = await withTimeout(
        emb.embed(sorted.map(passageTextOf), "passage"),
        timeoutMs
      );
    } catch {
      // Embedder busy or offline: still index lexical rows when contiguous.
    }
  }

  // Re-read deletions after the async embed call so rows deleted or cut mid-flight are never written back.
  const currentDeletions = deletions ?? deletionsNow();
  const curr = deletionsStateOf(currentDeletions);

  const db = openIndex(path);
  try {
    db.transaction(() => {
      const startingLastId = Number(metaGet(db, "last_id") ?? "0");
      let lastId = startingLastId;
      const vectorStmt = db.query(
        "insert or replace into stint_vectors (id, at, model, vec, b0, b1, b2, b3) values (?, ?, ?, ?, ?, ?, ?, ?)"
      );
      const hasDocStmt = db.query<{ id: number }, [number]>(
        "select id from docs where id = ?"
      );

      for (let i = 0; i < sorted.length; i += 1) {
        const row = sorted[i];
        if (!row) {
          continue;
        }
        const blocked = isDeletedOrCut(row, currentDeletions);
        if (blocked) {
          // Leave cut rows before `last_id` so the next `syncIndex` indexes their surviving words via `transformRow`.
          if (
            !currentDeletions.cuts.has(screenWordsRefOf(row.id)) &&
            ((lastId === 0 && row.id === 1) ||
              (lastId > 0 && row.id === lastId + 1))
          ) {
            if (lastId === 0) {
              metaSet(db, "first_key", `${row.id}:${row.at}`);
            }
            lastId = row.id;
          }
          continue;
        }
        // Skip writing a vector if a concurrent search already synced and deleted this row.
        const alreadyDropped =
          row.id <= startingLastId && hasDocStmt.get(row.id) === null;
        if (!alreadyDropped && emb && vectors) {
          const vec = vectors[i];
          if (vec) {
            const [b0, b1, b2, b3] = lshBandsOf(vec);
            vectorStmt.run(
              row.id,
              row.at,
              emb.model,
              float16BytesOf(vec),
              b0,
              b1,
              b2,
              b3
            );
          }
        }
        // Advance lexical tables only when contiguous with the synced cursor so no earlier rows are skipped.
        if (
          (lastId === 0 && row.id === 1) ||
          (lastId > 0 && row.id === lastId + 1)
        ) {
          indexRow(db, row);
          if (lastId === 0) {
            metaSet(db, "first_key", `${row.id}:${row.at}`);
          }
          lastId = row.id;
        }
      }
      if (lastId > startingLastId) {
        metaSet(db, "last_id", String(lastId));
        if (startingLastId === 0) {
          metaSet(db, "applied", curr.digest);
          metaSet(db, "applied_state", curr.json);
        }
      }
    }).immediate();
  } finally {
    db.close();
  }
}

async function catchUpMissingVectors(
  db: Database,
  emb: Embedder,
  ranges: readonly { from: string; to: string }[],
  options: Pick<ScreenIndexSearchOptions, "readRows" | "transformRow">,
  passageTimeoutMs: number
) {
  const { clause: docsClause, params: docsParams } = rangeClauseOf(
    "d.at",
    ranges
  );
  const deadline = performance.now() + passageTimeoutMs;
  for (let batch = 0; batch < SEMANTIC_MAX_BATCHES; batch += 1) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      break;
    }
    const missingIds = db
      .query<{ id: number }, (number | string)[]>(
        `select d.id from docs d left join stint_vectors v on v.id = d.id
         where v.id is null and ${docsClause}
         order by d.at desc, d.id desc limit ?`
      )
      .all(...docsParams, SEMANTIC_BATCH_SIZE)
      .map((r) => r.id);
    if (missingIds.length === 0) {
      break;
    }
    const toEmbed: IndexedScreenRow[] = [];
    options.readRows({ ids: missingIds }, (row) => {
      const shown = options.transformRow(row);
      if (shown) {
        toEmbed.push(shown);
      }
      return undefined;
    });
    if (toEmbed.length === 0) {
      break;
    }
    try {
      const vectors = await withTimeout(
        emb.embed(toEmbed.map(passageTextOf), "passage"),
        remaining
      );
      storeVectorsInTx(db, toEmbed, vectors, emb.model);
    } catch {
      // Embedder unavailable or slow mid-batch: still score any vectors already stored.
      break;
    }
  }
}

/**
 * Local semantic search across the full screen-word archive using the Mac's loopback embedder.
 * Stores compact float16 vectors in `stint_vectors` of `screen-words-search.sqlite` (scrubbed incrementally on
 * deletion/cut, never age-pruned), catches up unembedded rows in time-bounded batches, and returns `[]` gracefully
 * when semantic search is disabled or the local embedder is offline (e.g. Windows).
 */
export async function searchScreenWordsSemantic(
  query: string,
  options: ScreenIndexSearchOptions & {
    embedder?: Embedder;
    minSimilarity?: number;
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
  const minSim = options.minSimilarity ?? SEMANTIC_MIN_SIMILARITY;
  const effectiveRanges = (
    options.ranges ?? [{ from: options.from, to: options.to }]
  )
    .map((r) => ({
      from: r.from ?? "",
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
    db.query("delete from stint_vectors where model != ?").run(emb.model);
    await catchUpMissingVectors(
      db,
      emb,
      effectiveRanges,
      options,
      passageTimeoutMs
    );

    const limit = Math.max(0, options.limit);
    if (limit === 0) {
      return [];
    }
    const { clause: vecClause, params: vecParams } = rangeClauseOf(
      "at",
      effectiveRanges
    );
    const totalInRange =
      db
        .query<{ n: number }, (number | string)[]>(
          `select count(*) as n from (select 1 from stint_vectors where model = ? and ${vecClause} limit ?)`
        )
        .get(emb.model, ...vecParams, SEMANTIC_EXACT_SCAN_LIMIT + 1)?.n ?? 0;

    const top: { id: number; sim: number }[] = [];
    const seen = new Set<number>();
    const consider = (id: number, vecBytes: Uint8Array) => {
      if (seen.has(id)) {
        return;
      }
      seen.add(id);
      const sim = similarityOf(queryVector, float16VectorOf(vecBytes));
      if (!(sim >= minSim)) {
        return;
      }
      if (top.length === limit && (top.at(-1)?.sim ?? 0) >= sim) {
        return;
      }
      const before = top.findIndex((b) => b.sim < sim);
      if (before === -1) {
        top.push({ id, sim });
      } else {
        top.splice(before, 0, { id, sim });
        if (top.length > limit) {
          top.pop();
        }
      }
    };

    if (totalInRange <= SEMANTIC_EXACT_SCAN_LIMIT) {
      const iter = db
        .query<{ id: number; vec: Uint8Array }, string[]>(
          `select id, vec from stint_vectors where model = ? and ${vecClause} order by at desc, id desc`
        )
        .iterate(emb.model, ...vecParams);
      for (const item of iter) {
        consider(item.id, item.vec);
      }
      return top.map((s) => s.id);
    }

    // Multi-year scale path: bounded 4-band SimHash LSH index lookup (exact buckets first, then 1-bit multi-probe).
    const qBands = lshBandsOf(queryVector);
    const exactPerBand = Math.ceil(SEMANTIC_CANDIDATE_CAP / LSH_BANDS);
    for (let b = 0; b < LSH_BANDS; b += 1) {
      if (seen.size >= SEMANTIC_CANDIDATE_CAP) {
        break;
      }
      const col = LSH_BAND_COLUMNS[b];
      const code = qBands[b];
      if (col === undefined || code === undefined) {
        continue;
      }
      const rows = db
        .query<{ id: number; vec: Uint8Array }, (number | string)[]>(
          `select id, vec from stint_vectors where model = ? and ${col} = ? and ${vecClause} order by at desc, id desc limit ?`
        )
        .all(emb.model, code, ...vecParams, exactPerBand);
      for (const item of rows) {
        if (seen.size >= SEMANTIC_CANDIDATE_CAP) {
          break;
        }
        consider(item.id, item.vec);
      }
    }
    if (seen.size < SEMANTIC_CANDIDATE_CAP) {
      const remainingPerBand = Math.max(
        1,
        Math.ceil((SEMANTIC_CANDIDATE_CAP - seen.size) / LSH_BANDS)
      );
      for (let b = 0; b < LSH_BANDS; b += 1) {
        if (seen.size >= SEMANTIC_CANDIDATE_CAP) {
          break;
        }
        const col = LSH_BAND_COLUMNS[b];
        const code = qBands[b];
        if (col === undefined || code === undefined) {
          continue;
        }
        const neighbors = oneBitNeighborsOf(code);
        const placeholders = neighbors.map(() => "?").join(", ");
        const rows = db
          .query<{ id: number; vec: Uint8Array }, (number | string)[]>(
            `select id, vec from stint_vectors where model = ? and ${col} in (${placeholders}) and ${vecClause} order by at desc, id desc limit ?`
          )
          .all(emb.model, ...neighbors, ...vecParams, remainingPerBand);
        for (const item of rows) {
          if (seen.size >= SEMANTIC_CANDIDATE_CAP) {
            break;
          }
          consider(item.id, item.vec);
        }
      }
    }
    return top.map((s) => s.id);
  } finally {
    db.close();
  }
}
