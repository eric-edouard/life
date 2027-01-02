// Search's candidate index: an inverted file over passage embeddings, in SQLite. A model's passages are split into
// about 2√n clusters by k-means over a sample; each passage keeps its nearest centroid (`search_passages.cluster`), and
// a query reads only the passages of its nearest clusters, which search.ts then scores exactly as before. Derived:
// trained again from the stored embeddings when the model has none or its passage count doubled since. Training
// runs between the server's other work: it gives the event loop a turn every CHUNK points, so HTTP and the Mac socket never wait on it (the sweep is single-flight, so no passage lands meanwhile).

import type { Database } from "bun:sqlite";

import { clock } from "@life/server/src/core/clock";
import { CANDIDATES, dotOf, vectorOf } from "@life/server/src/core/embedder";
import type { Db } from "@voice/db";
import {
  conversations,
  searchClusters,
  searchIndex,
  searchPassagePeople,
  searchPassages,
} from "@voice/db/schema";
import { and, eq, getTableColumns, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

// Under this many passages a query scans them all: exact, and already fast.
const INDEXED_FROM = 2000;
// A query materializes no more than this many passages from its nearest clusters.
export const MAX_PROBED_PASSAGES = 2000;
export const MAX_PROBED_CLUSTERS = 32;
// k-means sees at most this many passages per cluster, over this many rounds.
const SAMPLE_PER_CLUSTER = 32;
const ROUNDS = 8;
const PAGE = 1000;
const CHUNK = 64;

const turn = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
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

/** The clusters a query reads: its nearest, until they hold the absolute probe budget of passages (at least one). */
export function probedClusters(
  clusters: readonly Cluster[],
  query: ArrayLike<number>
) {
  const budget = MAX_PROBED_PASSAGES;
  let held = 0;
  return clusters
    .map((c, id) => ({ id, similarity: dotOf(query, c.centroid) }))
    .sort((a, b) => b.similarity - a.similarity || a.id - b.id)
    .slice(0, MAX_PROBED_CLUSTERS)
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
  for (let after = ""; ;) {
    const page = db.all<{ embedding: Uint8Array; id: string }>(
      sql`select id, embedding from search_passages where model = ${model} and id > ${after}
        order by id limit ${PAGE}`
    );
    for (const [i, r] of page.entries()) {
      if (i % CHUNK === 0) {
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
  // Clear old centroids before chunked updates so concurrent queries fall back to unclustered reads and any mid-loop
  // crash leaves `search_clusters` empty for automatic recovery on the next sweep.
  db.transaction((tx) => {
    tx.delete(searchClusters).where(eq(searchClusters.model, model)).run();
  });
  // Commit cluster assignments in bounded slices so Bun's event loop stays responsive to live HTTP routes.
  const UPDATE_BATCH = 200;
  for (let i = 0; i < assigned.length; i += UPDATE_BATCH) {
    if (i > 0) {
      await turn();
    }
    const slice = assigned.slice(i, i + UPDATE_BATCH);
    db.transaction((tx) => {
      for (const { cluster, id } of slice) {
        tx.update(searchPassages)
          .set({ cluster })
          .where(eq(searchPassages.id, id))
          .run();
      }
    });
  }
  // Publish new centroids only after every passage assignment has committed.
  db.transaction((tx) => {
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
        await turn();
      }
      const nearest = sums[nearestCluster(centroids, p) ?? 0];
      if (!nearest) {
        continue;
      }
      for (let d = 0; d < p.length; d += 1) {
        nearest[d] = (nearest[d] ?? 0) + (p[d] ?? 0);
      }
    }
    const previous = centroids;
    centroids = sums.map((sum, i) =>
      sum.some((x) => x !== 0) ? unitOf(sum) : (previous[i] ?? sum)
    );
  }
  return centroids;
}

export interface PassageFilters {
  from?: Date | undefined;
  people?: string[] | undefined;
  to?: Date | undefined;
}
const filtersOf = (q: PassageFilters) =>
  sql.join(
    [
      sql`not exists (select 1 from conversations r where r.id = p.conversation_id and r.retired_at is not null)`,
      ...(q.from ? [sql`p.captured_from >= ${q.from.getTime()}`] : []),
      ...(q.to ? [sql`p.captured_from < ${q.to.getTime()}`] : []),
      ...(q.people !== undefined && q.people.length > 0
        ? [
            sql`p.id in (select passage_id from search_passage_people where person_id in (select value from json_each(${JSON.stringify(q.people)})))`,
          ]
        : []),
    ],
    sql` and `
  );
/** Production candidate SQL, also explained by the scale gate. */
export const meaningCandidateSql = (
  model: string,
  q: PassageFilters,
  cluster: number | null,
  limit: number
) => sql`
  select p.id, p.embedding from search_passages p where p.model = ${model}
  ${cluster === null ? sql`` : sql`and p.cluster = ${cluster}`}
  and ${filtersOf(q)} order by p.captured_from desc, p.id asc limit ${limit}`;
export function meaningCandidates(
  db: Db,
  model: string,
  vector: number[],
  q: PassageFilters
) {
  const clusters = clustersOf(db, model);
  const probes: (number | null)[] = clusters.length
    ? probedClusters(clusters, vector)
    : [null];
  const rows: { id: string; embedding: Uint8Array }[] = [];
  for (const cluster of probes) {
    rows.push(
      ...db.all<{ id: string; embedding: Uint8Array }>(
        meaningCandidateSql(
          model,
          q,
          cluster,
          MAX_PROBED_PASSAGES - rows.length
        )
      )
    );
    if (rows.length >= MAX_PROBED_PASSAGES) {
      break;
    }
  }
  return rows;
}
const LIKE_SPECIAL = /[\\%_]/g;
const WORDS = /[\p{L}\p{M}\p{N}']+/gu;
export function lexicalPassageIds(
  db: Db,
  q: PassageFilters & { text: string }
) {
  const words = (q.text.match(WORDS) ?? []).filter(
    (w) => Array.from(w).length >= 3
  );
  return (
    words.length
      ? db.all<{
          id: string;
        }>(sql`select p.id from search_text join search_passages p on p.rowid = search_text.rowid
    where search_text match ${words.map((w) => `"${w.replaceAll('"', '""')}"`).join(" AND ")} and ${filtersOf(q)}
    order by search_text.rank limit ${CANDIDATES}`)
      : db.all<{ id: string }>(sql`select p.id from search_passages p
    where ${filtersOf(q)} and p.text like ${`%${q.text.replace(LIKE_SPECIAL, "\\$&")}%`} escape '\\'
    order by p.captured_from desc nulls last limit ${CANDIDATES}`)
  ).map((r) => r.id);
}
// A conversation's passages are inserted together in transcript order.
export const passageRowsQuery = (db: Db, ids: string[]) => {
  const { embedding: _, ...shown } = getTableColumns(searchPassages);
  const prior = alias(searchPassages, "prior");
  return db
    .select({ ...shown, prior: { text: prior.text, speakers: prior.speakers } })
    .from(searchPassages)
    .leftJoin(
      prior,
      sql`prior.rowid = (select p.rowid from search_passages p
      where p.conversation_id = search_passages.conversation_id and p.rowid < search_passages.rowid
      order by p.rowid desc limit 1)`
    )
    .where(inArray(searchPassages.id, ids));
};
export const passageRows = (db: Db, ids: string[]) =>
  ids.length ? passageRowsQuery(db, ids).all() : [];
export const passageEmbeddings = (db: Db, conversationId: string) =>
  db
    .select({
      embedding: searchPassages.embedding,
      textHash: searchPassages.textHash,
    })
    .from(searchPassages)
    .where(eq(searchPassages.conversationId, conversationId))
    .all();
export function deleteConversationPassages(db: Db, id: string) {
  db.delete(searchPassages).where(eq(searchPassages.conversationId, id)).run();
  db.delete(searchIndex).where(eq(searchIndex.conversationId, id)).run();
}
export function replaceConversationPassages(
  db: Db,
  conversationId: string,
  rows: (typeof searchPassages.$inferInsert)[],
  indexed: { model: string; seq: number }
) {
  db.transaction((tx) => {
    deleteConversationPassages(tx, conversationId);
    if (
      !tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.id, conversationId),
            isNull(conversations.retiredAt)
          )
        )
        .get()
    ) {
      return;
    }
    if (rows.length) {
      const inserted = tx
        .insert(searchPassages)
        .values(rows)
        .returning({ id: searchPassages.id, people: searchPassages.personIds })
        .all();
      const links = inserted.flatMap((p) =>
        p.people.map((personId) => ({ passageId: p.id, personId }))
      );
      if (links.length) {
        tx.insert(searchPassagePeople)
          .values(links)
          .onConflictDoNothing()
          .run();
      }
    }
    const set = { ...indexed, indexedAt: clock() };
    tx.insert(searchIndex)
      .values({ ...set, conversationId })
      .onConflictDoUpdate({ set, target: searchIndex.conversationId })
      .run();
  });
}
export function invalidatePassages(db: Db, ids: string[] | null) {
  if (ids === null) {
    db.delete(searchIndex).run();
  } else if (ids.length) {
    db.delete(searchIndex)
      .where(inArray(searchIndex.conversationId, ids))
      .run();
  }
}
export const latestIndexedSeq = (db: Db) =>
  db.all<{ seq: number | null }>(
    sql`select max(seq) as seq from search_index`
  )[0]?.seq ?? null;
export const staleConversations = (db: Db, model: string, limit: number) =>
  db
    .all<{ id: string }>(
      sql`select c.id from conversations c where c.retired_at is null and not exists (select 1 from search_index i where i.conversation_id=c.id and i.model=${model}) limit ${limit}`
    )
    .map((r) => r.id);

export function clearCopiedSearch(copy: Pick<Database, "run">) {
  // Voice samples/profiles are identity evidence, not rebuildable search data.
  copy.run("delete from search_passage_people");
  copy.run("delete from search_passages");
  copy.run("delete from search_index");
  copy.run("vacuum");
  copy.run("insert into search_text(search_text) values ('rebuild')");
}
