import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

import type { Embedder } from "../../core/embedder";
import {
  EMBEDDER_URL,
  embedderAt,
  float16BytesOf,
  float16VectorOf,
  similarityOf,
} from "../../core/embedder";
import { redact } from "../../core/redact";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isGone } from "../corrections/deletions";
import { parseScreenWordsRef, screenWordsRefOf } from "../refs/refs";
import type {
  IndexedScreenRow,
  ScreenIndexSearchOptions,
} from "./screen-words-store";
import {
  deletionsStateOf,
  indexRow,
  metaGet,
  metaSet,
  openIndex,
  rangeClauseOf,
  SCREEN_WORDS_SEARCH,
  syncIndex,
} from "./screen-words-store";
import { embedderNow } from "./vectors";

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
