import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Embedder } from "../../core/embedder";
import {
  bytesOf,
  EMBEDDER_MODEL,
  EMBEDDER_URL,
  embedAll,
  embedderAt,
  nearestGroups,
  textHashOf,
  vectorOf,
} from "../../core/embedder";
import { openReadOnly, openWritable } from "../../core/sqlite";
import { VECTORS } from "../store/memory-paths";
import { listening } from "../units/sources";

// Search by meaning's vectors (derived/memory/vectors.sqlite): one per text, kept under its hash (`textHashOf`), so a
// text is embedded once whatever holds it and whatever rebuilds the index. Derived and safe to delete: the watcher
// embeds it all again (`embedNew`). Written outside the memory lock: it holds nothing of memory's.

const HOST_EMBEDDER = embedderAt(EMBEDDER_URL);
/** The embedder, voice's, one for the process: none when it isn't running, and search ranks by words alone. */
export const embedderNow = (): Embedder | null =>
  listening() ? HOST_EMBEDDER : null;

/** The query's vector, or the one line that says why the search ranks by words alone. */
export async function embedQuery(
  words: string,
  embedder = embedderNow()
): Promise<{ note?: string; vector?: number[] }> {
  if (!embedder) {
    return { note: "(by words only: no voice source, so no embedder)" };
  }
  try {
    const [vector] = await embedder.embed([words], "query");
    return { vector };
  } catch (e) {
    return {
      note: `(by words only: the embedder is down: ${(e as Error).message})`,
    };
  }
}

const PARTITION_ROWS = 4096;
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

/** Existing hashes survive the derived cache's reshape; each conversion holds at most one partition. */
function prepareVectors(db: Database) {
  db.run(SCHEMA);
  const columns = db
    .query<{ name: string }, []>("pragma table_info(vectors)")
    .all();
  if (columns.some((c) => c.name === "partition")) {
    db.run(
      "create index if not exists vectors_partition on vectors(partition)"
    );
    return;
  }
  db.transaction(() => {
    db.run("alter table vectors add column partition integer");
    let after = 0;
    const write = db.prepare(
      "update vectors set vector = ?, partition = ? where rowid = ?"
    );
    const last =
      db
        .query<{ last: number }, []>(
          "select coalesce(max(rowid), 0) as last from vectors"
        )
        .get()?.last ?? 0;
    while (after < last) {
      const rows = db
        .query<{ rowid: number; vector: Uint8Array }, [number]>(
          `select rowid, vector from vectors where rowid > ? order by rowid limit ${PARTITION_ROWS}`
        )
        .all(after);
      if (rows.length === 0) {
        break;
      }
      for (const row of rows) {
        write.run(
          bytesOf(normalizedOf([...vectorOf(row.vector)])),
          Math.floor((row.rowid - 1) / PARTITION_ROWS),
          row.rowid
        );
        after = row.rowid;
      }
    }
  })();
  db.run("create index if not exists vectors_partition on vectors(partition)");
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
      missing.map(([, text]) => text)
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
          bytesOf(normalizedOf(vectors[i] ?? [])),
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

/**
 * Up to this many unique hashes, primary-key lookup beats scanning all vector partitions. Measured 9 Dec 2026 on a
 * synthetic 400k-row cache (1.7 GB), median of 3, warm / cold page cache: the lookup took 1.1 / 2.6 s at 10k hashes
 * against the scan's 1.7 / 4.8 s, and lost at 20k (4.1 / 5.4 s against 3.9 / 3.8 s). A search with a vector and no
 * day range asks for every unit's hash, so both ends happen.
 */
const POINT_LOOKUP_MAX = 10_000;

function* matchedRows(
  rows: readonly { hash: string; vector: Uint8Array }[],
  idsOf: ReadonlyMap<string, [number, string][]>
) {
  for (const row of rows) {
    const ids = idsOf.get(row.hash);
    if (ids) {
      yield [ids, vectorOf(row.vector)] as const;
    }
  }
}

function* scanVectorRows(
  db: Database,
  idsOf: ReadonlyMap<string, [number, string][]>
) {
  if (idsOf.size <= POINT_LOOKUP_MAX) {
    const found = db
      .query<{ hash: string; vector: Uint8Array }, [string]>(
        "select hash, vector from vectors where hash in (select value from json_each(?)) order by rowid"
      )
      .all(JSON.stringify([...idsOf.keys()]));
    yield* matchedRows(found, idsOf);
    return;
  }
  const hasPartitions = db
    .query<{ name: string }, []>("pragma table_info(vectors)")
    .all()
    .some((c) => c.name === "partition");
  // The old cache is readable before its next write reshapes it without re-embedding.
  const partition = hasPartitions
    ? "partition"
    : `(rowid - 1) / ${PARTITION_ROWS}`;
  const last =
    db
      .query<{ last: number }, []>(
        `select coalesce(max(${partition}), -1) as last from vectors`
      )
      .get()?.last ?? -1;
  const query = db.query<{ hash: string; vector: Uint8Array }, number[]>(
    `select hash, vector from vectors where ${hasPartitions ? "partition = ?" : "rowid > ? and rowid <= ?"} order by rowid`
  );
  for (let index = 0; index <= last; index += 1) {
    const args = hasPartitions
      ? [index]
      : [index * PARTITION_ROWS, (index + 1) * PARTITION_ROWS];
    yield* matchedRows(query.all(...args), idsOf);
  }
}

/** One hash-addressed scan for all sections, named as asked; each keeps its own bounded best candidates. */
export function readNearestGroups<K extends string>(
  vector: number[] | undefined,
  groups: Readonly<Record<K, readonly Candidate[]>>
): Record<K, string[]> {
  const names = Object.keys(groups) as K[];
  const named = (ranked: string[][]) =>
    Object.fromEntries(
      names.map((name, i) => [name, ranked[i] ?? []])
    ) as Record<K, string[]>;
  if (!(vector && existsSync(VECTORS))) {
    return named([]);
  }
  const idsOf = new Map<string, [number, string][]>();
  for (const [group, name] of names.entries()) {
    for (const item of groups[name]) {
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
    return named(
      nearestGroups(vector, scanVectorRows(db, idsOf), names.length)
    );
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
