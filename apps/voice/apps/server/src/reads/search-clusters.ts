// Search's candidate index: an inverted file over passage embeddings, in SQLite. A model's passages are split into
// about 2√n clusters by k-means over a sample; each passage keeps its nearest centroid (`search_passages.cluster`), and
// a query reads only the passages of its nearest clusters, which search.ts then scores exactly as before. Derived:
// trained again from the stored embeddings when the model has none or its passage count doubled since. Training
// runs between the server's other work: it gives the event loop a turn every CHUNK points, so HTTP, Scribe's
// webhooks and the Mac socket never wait on it (the sweep is single-flight, so no passage lands meanwhile).
import { vectorOf } from "@life/server/src/core/embedder";
import type { Db } from "@voice/db";
import { searchClusters, searchPassages } from "@voice/db/schema";
import { eq, sql } from "drizzle-orm";

// Under this many passages a query scans them all: exact, and already fast.
const INDEXED_FROM = 2000;
// A query reads its nearest clusters until they hold this share of the model's passages.
const PROBED_SHARE = 1 / 7;
// k-means sees at most this many passages per cluster, over this many rounds.
const SAMPLE_PER_CLUSTER = 32;
const ROUNDS = 8;
const PAGE = 1000;
const CHUNK = 64;

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
// Centroids are unit vectors, so the plain dot product ranks them as cosine similarity does.
const dotOf = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += (a[i] as number) * (b[i] as number);
  }
  return dot;
};
const unitOf = (v: Float32Array) => {
  const norm = Math.hypot(...v);
  return norm > 0 ? v.map((x) => x / norm) : v;
};

/** A model's clusters, by id: each centroid and how many passages it held at training; empty before the first. */
export function clustersOf(db: Db, model: string) {
  return db
    .select({
      centroid: searchClusters.centroid,
      passages: searchClusters.passages,
    })
    .from(searchClusters)
    .where(eq(searchClusters.model, model))
    .orderBy(searchClusters.id)
    .all()
    .map((r) => ({
      centroid: new Float32Array(r.centroid),
      passages: r.passages,
    }));
}
export type Cluster = ReturnType<typeof clustersOf>[number];

/** The cluster nearest `vector`, or null with no centroids. */
export function nearestCluster(
  centroids: readonly Float32Array[],
  vector: ArrayLike<number>
) {
  let best: number | null = null;
  let bestSimilarity = Number.NEGATIVE_INFINITY;
  for (const [id, centroid] of centroids.entries()) {
    const similarity = dotOf(vector, centroid);
    if (similarity > bestSimilarity) {
      best = id;
      bestSimilarity = similarity;
    }
  }
  return best;
}

/** The clusters a query reads: its nearest, until they hold PROBED_SHARE of the passages (at least one). */
export function probedClusters(
  clusters: readonly Cluster[],
  query: ArrayLike<number>
) {
  const budget =
    PROBED_SHARE * clusters.reduce((sum, c) => sum + c.passages, 0);
  let held = 0;
  return clusters
    .map((c, id) => ({ id, similarity: dotOf(query, c.centroid) }))
    .sort((a, b) => b.similarity - a.similarity)
    .filter(({ id }) => {
      const take = held === 0 || held < budget;
      held += take ? (clusters[id]?.passages ?? 0) : 0;
      return take;
    })
    .map((c) => c.id);
}

const passageCount = (db: Db, model: string) =>
  db
    .select({ n: sql<number>`count(*)` })
    .from(searchPassages)
    .where(eq(searchPassages.model, model))
    .get()?.n ?? 0;

/** Trains `model`'s clusters when due and puts every passage of it in its nearest; returns whether it trained. */
export async function trainClustersIfDue(db: Db, model: string) {
  const n = passageCount(db, model);
  const trained = clustersOf(db, model);
  const trainedOn = trained.reduce((sum, c) => sum + c.passages, 0);
  if (n < INDEXED_FROM || (trained.length > 0 && n < 2 * trainedOn)) {
    return false;
  }
  const k = Math.round(2 * Math.sqrt(n));
  // Evenly spaced by rowid: the same sample on the same passages.
  const step = Math.max(1, Math.floor(n / (k * SAMPLE_PER_CLUSTER)));
  const sample = db
    .all<{ embedding: Uint8Array }>(
      sql`select embedding from search_passages where model = ${model} and rowid % ${step} = 0`
    )
    .map((r) => unitOf(vectorOf(r.embedding)));
  const centroids = await kMeans(sample, k);
  // A page of embeddings in memory at a time.
  const assigned: { cluster: number; id: string }[] = [];
  for (let after = ""; ; ) {
    const page = db.all<{ embedding: Uint8Array; id: string }>(
      sql`select id, embedding from search_passages where model = ${model} and id > ${after}
        order by id limit ${PAGE}`
    );
    for (const [i, r] of page.entries()) {
      if (i % CHUNK === 0) {
        // biome-ignore lint/performance/noAwaitInLoops: a turn for the server's other work
        await turn();
      }
      assigned.push({
        cluster: nearestCluster(centroids, vectorOf(r.embedding)) ?? 0,
        id: r.id,
      });
    }
    const last = page.at(-1);
    if (!last) {
      break;
    }
    after = last.id;
  }
  const sizes = centroids.map(() => 0);
  for (const { cluster } of assigned) {
    sizes[cluster] = (sizes[cluster] ?? 0) + 1;
  }
  db.transaction((tx) => {
    tx.delete(searchClusters).where(eq(searchClusters.model, model)).run();
    tx.insert(searchClusters)
      .values(
        centroids.map((c, id) => ({
          centroid: [...c],
          id,
          model,
          passages: sizes[id] ?? 0,
        }))
      )
      .run();
    for (const { cluster, id } of assigned) {
      tx.update(searchPassages)
        .set({ cluster })
        .where(eq(searchPassages.id, id))
        .run();
    }
  });
  return true;
}

// Spherical k-means over unit `points`: the first centroids spread evenly over the sample, then each round every
// centroid the normalized mean of its nearest points; one left empty keeps its place.
async function kMeans(points: readonly Float32Array[], k: number) {
  const count = Math.min(k, points.length);
  let centroids = Array.from(
    { length: count },
    (_, i) =>
      points[Math.floor((i * points.length) / count)] ?? new Float32Array()
  );
  for (let round = 0; round < ROUNDS; round += 1) {
    const sums = centroids.map((c) => new Float32Array(c.length));
    for (const [i, p] of points.entries()) {
      if (i % CHUNK === 0) {
        // biome-ignore lint/performance/noAwaitInLoops: a turn for the server's other work
        await turn();
      }
      const nearest = sums[nearestCluster(centroids, p) ?? 0];
      for (let d = 0; nearest && d < p.length; d += 1) {
        nearest[d] = (nearest[d] as number) + (p[d] as number);
      }
    }
    centroids = sums.map((sum, i) =>
      sum.some((x) => x !== 0) ? unitOf(sum) : (centroids[i] ?? sum)
    );
  }
  return centroids;
}
