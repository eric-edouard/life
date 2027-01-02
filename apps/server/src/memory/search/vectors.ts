import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import type { Embedder } from "../../core/embedder";
import {
  EMBEDDER_DIMENSIONS,
  EMBEDDER_MODEL,
  EMBEDDER_URL,
  embedAll,
  embedderAt,
  float16BytesOf,
  float16VectorOf,
  nearestGroups,
  nearestGroupsUnit,
  textHashOf,
  vectorOf,
} from "../../core/embedder";
import { redact } from "../../core/redact";
import { settings } from "../../core/settings";
import { openReadOnly, openWritable } from "../../core/sqlite";
import { thrownErrorOf } from "../../core/thrown-error";
import { VECTORS } from "../store/memory-paths";
import { readUserVersion } from "../store/projection";

// Search by meaning's vectors (LIFE_STATE_DIR/memory/vectors.sqlite): one per text, kept under its hash (`textHashOf`), so a
// text is embedded once whatever holds it and whatever rebuilds the index. Derived and safe to delete: the watcher
// embeds it all again (`embedNew`). Written outside the memory lock: it holds nothing of memory's.

const HOST_EMBEDDER = embedderAt(EMBEDDER_URL);
/** The local embedder, one for the process: null when disabled in settings, and search ranks by words alone. */
export const embedderNow = (): Embedder | null =>
  settings().search?.semanticModel === false ? null : HOST_EMBEDDER;

/** The query's vector, or the one line that says why the search ranks by words alone. */
export async function embedQuery(
  words: string,
  embedder = embedderNow()
): Promise<{ note?: string; vector?: number[] }> {
  if (!embedder) {
    return { note: "(by words only: local semantic search is off)" };
  }
  try {
    const [vector] = await embedder.embed([redact(words)], "query");
    return { vector };
  } catch (error) {
    const err = thrownErrorOf(error);
    return {
      note:
        err.name === "TimeoutError"
          ? "(by words only: the embedder did not answer in time)"
          : `(by words only: the embedder is down: ${err.message})`,
    };
  }
}

const PARTITION_ROWS = 4096;
/** Stored `vectors` blob format in `pragma user_version`: 3 = partitioned normalized float16, no float32 row left. */
const VECTOR_FORMAT = 3;
/** A vector as v0.10 and older kept it: float32, noise when read as float16. */
const FLOAT32_BYTES = EMBEDDER_DIMENSIONS * Float32Array.BYTES_PER_ELEMENT;
const SCHEMA =
  "create table if not exists vectors (hash text primary key, vector blob not null, partition integer not null)";

const normalizedOf = (vector: readonly number[]) => {
  const length = Math.hypot(...vector);
  if (
    !(length > 0 && Number.isFinite(length)) ||
    vector.some((v) => !Number.isFinite(v))
  ) {
    throw new Error("the embedder returned an invalid vector");
  }
  return vector.map((v) => v / length);
};

function prepareVectors(db: Database) {
  db.run(SCHEMA);
  db.run("create index if not exists vectors_partition on vectors(partition)");
  if (readUserVersion(db) !== VECTOR_FORMAT) {
    convertFloat32(db);
    db.run(`pragma user_version = ${VECTOR_FORMAT}`);
  }
}

/** Every float32 row as float16, no model asked; a batch is one transaction and a stop goes on from the rows left. */
function convertFloat32(db: Database) {
  const read = db.query<{ rowid: number; vector: Uint8Array }, number[]>(
    `select rowid, vector from vectors where rowid > ? and length(vector) = ? order by rowid limit ${PARTITION_ROWS}`
  );
  const write = db.query("update vectors set vector = ? where rowid = ?");
  let rows = read.all(0, FLOAT32_BYTES);
  const convert = db.transaction((batch: typeof rows) => {
    for (const { rowid, vector } of batch) {
      write.run(float16BytesOf(normalizedOf([...vectorOf(vector)])), rowid);
    }
  });
  while (rows.length > 0) {
    convert(rows);
    rows = read.all(rows.at(-1)?.rowid ?? 0, FLOAT32_BYTES);
  }
}

/** How many texts it embeds before writing them. */
const WRITE_EVERY = 256;

/**
 * Embeds at most 256 missing texts, newest first; the next tick reselects new arrivals before the historical backlog.
 * A failed batch publishes nothing; its unchanged hashes are retried on the next tick.
 */
export async function embedNew(
  embedder: Embedder,
  readTexts: (db: Database) => boolean
) {
  // Complete the model-free cache conversion before requesting any new embeddings.
  mkdirSync(dirname(VECTORS), { recursive: true });
  const db = openWritable(VECTORS, 30_000, { create: true });
  let count = 0;
  try {
    prepareVectors(db);
    const isWhole = readTexts(db);
    db.run(
      "create temp table searched_hashes (hash text primary key, at text)"
    );
    db.run(
      "insert into searched_hashes select hash, max(at) from searched group by hash"
    );
    if (isWhole) {
      pruneVectors(db);
    }
    const hashes = db
      .query<{ hash: string }, []>(
        `select s.hash from searched_hashes s where not exists (select 1 from vectors v where v.hash = s.hash) order by s.at desc limit ${WRITE_EVERY}`
      )
      .all();
    if (hashes.length === 0) {
      return 0;
    }
    // One scan of `searched` for every missing text (it has no index on `hash`): their hashes in a temp table, the
    // first text read for each kept.
    db.run("create temp table missing (hash text primary key)");
    const add = db.prepare("insert into missing values (?)");
    for (const { hash } of hashes) {
      add.run(hash);
    }
    const texts = new Map<string, string>();
    for (const { hash, text } of db
      .query<{ hash: string; text: string }, []>(
        "select hash, text from searched where hash in (select hash from missing)"
      )
      .all()) {
      if (!texts.has(hash)) {
        texts.set(hash, text);
      }
    }
    const missing = hashes.map(({ hash }) => {
      const text = texts.get(hash);
      if (text === undefined) {
        throw new Error(`missing searched text for ${hash}`);
      }
      return [hash, text] as const;
    });
    count = missing.length;
    const vectors = await embedAll(
      embedder,
      missing.map(([, text]) => redact(text))
    );
    const next =
      db
        .query<{ next: number }, []>(
          "select coalesce(max(rowid), 0) + 1 as next from vectors"
        )
        .get()?.next ?? 1;
    const insert = db.prepare("insert or ignore into vectors values (?, ?, ?)");
    db.transaction(() => {
      for (const [i, [hash]] of missing.entries()) {
        insert.run(
          hash,
          float16BytesOf(normalizedOf(vectors[i] ?? [])),
          Math.floor((next + i - 1) / PARTITION_ROWS)
        );
      }
    })();
  } finally {
    db.close(true);
  }
  return count;
}

/** Drops the vectors of texts no longer searched (a passage that grew, a message past its window). */
function pruneVectors(db: Database) {
  db.run(
    "delete from vectors where not exists (select 1 from searched_hashes s where s.hash = vectors.hash)"
  );
}

type Candidate = { id: string; hash: string } | { id: string; text: string };

// Warm-cache medians (#2486): at 30k hashes, lookup took 321 ms vs 511 ms scanning.
// At 50k scanning won. Leave margin for colder reads and stream the ordered hits.
const POINT_LOOKUP_MAX = 30_000;

function* matchedRows(
  rows: Iterable<{ hash: string; vector: Uint8Array }>,
  idsOf: ReadonlyMap<string, [number, string][]>
) {
  for (const row of rows) {
    const ids = idsOf.get(row.hash);
    if (ids) {
      yield [ids, float16VectorOf(row.vector)] as const;
    }
  }
}

function* scanVectorRows(
  db: Database,
  idsOf: ReadonlyMap<string, [number, string][]>
) {
  if (idsOf.size <= POINT_LOOKUP_MAX) {
    // Sort only rowids before reading the blobs, retaining the scan order for tied scores.
    const found = db
      .query<{ hash: string; vector: Uint8Array }, [string]>(
        "select hash, vector from vectors where rowid in (select rowid from vectors where hash in (select value from json_each(?))) order by rowid"
      )
      .iterate(JSON.stringify([...idsOf.keys()]));
    yield* matchedRows(found, idsOf);
    return;
  }
  const last =
    db
      .query<{ last: number }, []>(
        "select coalesce(max(partition), -1) as last from vectors"
      )
      .get()?.last ?? -1;
  const query = db.query<{ hash: string; vector: Uint8Array }, [number]>(
    "select hash, vector from vectors where partition = ? order by rowid"
  );
  for (let index = 0; index <= last; index += 1) {
    yield* matchedRows(query.all(index), idsOf);
  }
}

const isGroupedResults = <K extends string>(
  groups: Readonly<Record<K, readonly Candidate[]>>,
  value: Record<string, string[]>
): value is Record<K, string[]> =>
  Object.keys(groups).every((key) => Array.isArray(value[key]));

/** One hash-addressed scan for all sections, named as asked; each keeps its own bounded best candidates. */
export function readNearestGroups<K extends string>(
  vector: number[] | undefined,
  groups: Readonly<Record<K, readonly Candidate[]>>
): Record<K, string[]> {
  const entries = Object.entries<readonly Candidate[]>(groups);
  const named = (ranked: string[][]): Record<K, string[]> => {
    const out: Record<string, string[]> = {};
    for (const [i, [name]] of entries.entries()) {
      out[name] = ranked[i] ?? [];
    }
    if (!isGroupedResults(groups, out)) {
      throw new Error("missing vector result group");
    }
    return out;
  };
  if (!(vector && existsSync(VECTORS))) {
    return named([]);
  }
  const idsOf = new Map<string, [number, string][]>();
  for (const [group, [, items]] of entries.entries()) {
    for (const item of items) {
      const hash =
        "hash" in item ? item.hash : textHashOf(EMBEDDER_MODEL, item.text);
      const ids = idsOf.get(hash) ?? [];
      ids.push([group, item.id]);
      idsOf.set(hash, ids);
    }
  }
  if (!idsOf.size) {
    return named([]);
  }
  const db = openReadOnly(VECTORS);
  try {
    const rank =
      readUserVersion(db) === VECTOR_FORMAT ? nearestGroupsUnit : nearestGroups;
    return named(rank(vector, scanVectorRows(db, idsOf), entries.length));
  } finally {
    db.close();
  }
}

/** The single-section read, for matter evidence and callers ranking one kind of passage. */
export function readNearest(
  vector: number[] | undefined,
  items: () => Candidate[]
) {
  return vector && existsSync(VECTORS)
    ? readNearestGroups(vector, { items: items() }).items
    : [];
}
