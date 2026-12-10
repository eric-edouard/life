// Search by meaning. Each conversation's turns are cut into passages of about 30 to 60 s and embedded on the Mac
// (Life's core/embedder.ts, voice's `embedder` job), then a query ranks them twice, by meaning and by the passages
// holding every word typed, and the two rankings are fused (Life's core/fusion.ts).
//
// - Indexing is a sweep: any conversation a change touched since the last sweep (its words, range,
//   speaker rows or people's names, by the change log) is rebuilt. A passage whose text is
//   unchanged keeps its embedding, so a rebuild only embeds what changed.
// - Nothing leaves the Mac: the embedder listens on loopback.
import { clock } from "@life/server/src/core/clock";
import {
  CANDIDATES,
  EMBEDDER_URL,
  type Embedder,
  embedAll,
  embedderAt,
  nearestGroups,
  textHashOf,
  vectorOf,
} from "@life/server/src/core/embedder";
import { fuse } from "@life/server/src/core/fusion";
import type { Db } from "@voice/db";
import { searchIndex, searchPassages } from "@voice/db/schema";
import { eq, getTableColumns, inArray, sql } from "drizzle-orm";
import { touchedSince } from "../change-log";
import { reportError } from "../phone/diagnostics";
import { singleFlight } from "../single-flight";
import { type LoadedTurn, loadTurns } from "../transcribe/transcript";
import {
  clustersOf,
  nearestCluster,
  probedClusters,
  trainClustersIfDue,
} from "./search-clusters";

// Search by meaning (search.ts). Measured on the owner's French, English and Thai queries (5 Nov 2026).
const SEARCH = {
  // A passage closes once its turns span this long or hold this much text, and never
  // grows past maxSeconds (a single longer turn stays whole).
  passageChars: 1500,
  passageMaxSeconds: 60,
  passageMinSeconds: 30,
} as const;

// ---- Passages -----------------------------------------------------------------

export interface Passage {
  capturedFrom: Date | null;
  capturedTo: Date | null;
  firstTurn: number;
  jobId: string;
  languageCode: string;
  lastTurn: number;
  personIds: string[];
  speakers: string[];
  text: string;
}

const line = (t: LoadedTurn) =>
  t.person ? `${t.person.name}: ${t.text.trim()}` : t.text.trim();

// Consecutive turns of one part, closed once they span passageMinSeconds or hold
// passageChars, and never grown past passageMaxSeconds.
export function cutPassages(turns: LoadedTurn[]): Passage[] {
  const groups: LoadedTurn[][] = [];
  let open: LoadedTurn[] | null = null;
  for (const turn of turns.filter((t) => t.text.trim() !== "")) {
    const [first] = open ?? [];
    if (
      !(open && first) ||
      first.ref.jobId !== turn.ref.jobId ||
      turn.endSeconds - first.startSeconds > SEARCH.passageMaxSeconds
    ) {
      open = [];
      groups.push(open);
    }
    open.push(turn);
    const [head = turn] = open;
    if (
      turn.endSeconds - head.startSeconds >= SEARCH.passageMinSeconds ||
      open.map(line).join("\n").length >= SEARCH.passageChars
    ) {
      open = null;
    }
  }
  return groups.flatMap((group) => {
    const [first] = group;
    const last = group.at(-1);
    if (!(first && last)) {
      return [];
    }
    const people = group.flatMap((t) => (t.person ? [t.person] : []));
    return {
      capturedFrom: first.ref.capturedAt
        ? new Date(first.ref.capturedAt)
        : null,
      capturedTo: last.endedAt ? new Date(last.endedAt) : null,
      firstTurn: first.ref.turnIndex,
      jobId: first.ref.jobId,
      languageCode: first.languageCode,
      lastTurn: last.ref.turnIndex,
      personIds: [...new Set(people.map((p) => p.id))],
      speakers: [...new Set(people.map((p) => p.name))],
      text: group.map(line).join("\n"),
    };
  });
}

// Rebuilds one conversation's passages from its transcribed jobs, embedding only those whose
// text is new. `seq`: the change log read through before reading it, kept on its index row.
async function indexConversation(
  db: Db,
  embedder: Embedder,
  conversationId: string,
  seq: number,
  centroids: readonly Float32Array[]
): Promise<{ embedded: number; passages: number }> {
  const loaded = loadTurns(db, conversationId);
  const passages = (loaded ? cutPassages(loaded.turns) : []).map((p) => ({
    ...p,
    textHash: textHashOf(embedder.model, p.text),
  }));
  const known = new Map(
    db
      .select({
        embedding: searchPassages.embedding,
        textHash: searchPassages.textHash,
      })
      .from(searchPassages)
      .where(eq(searchPassages.conversationId, conversationId))
      .all()
      .map((r) => [r.textHash, r.embedding])
  );
  const missing = [
    ...new Map(
      passages
        .filter((p) => !known.has(p.textHash))
        .map((p) => [p.textHash, p.text])
    ),
  ];
  if (missing.length > 0) {
    const vectors = await embedAll(
      embedder,
      missing.map(([, text]) => text)
    );
    for (const [i, [hash]] of missing.entries()) {
      const vector = vectors[i];
      if (!vector) {
        throw new Error(`no embedding for passage ${i}`);
      }
      known.set(hash, vector);
    }
  }
  db.transaction((tx) => {
    tx.delete(searchPassages)
      .where(eq(searchPassages.conversationId, conversationId))
      .run();
    if (passages.length > 0) {
      tx.insert(searchPassages)
        .values(
          passages.map((p) => {
            const embedding = known.get(p.textHash) ?? [];
            return {
              ...p,
              cluster: nearestCluster(centroids, embedding),
              conversationId,
              embedding,
              model: embedder.model,
            };
          })
        )
        .run();
    }
    const indexed = { indexedAt: clock(), model: embedder.model, seq };
    tx.insert(searchIndex)
      .values({ ...indexed, conversationId })
      .onConflictDoUpdate({ set: indexed, target: searchIndex.conversationId })
      .run();
  });
  return { embedded: missing.length, passages: passages.length };
}

// Live conversations without an index row for this model: new, touched since (`indexStale`
// deletes their rows), or indexed with another model.
function staleConversations(db: Db, model: string, limit: number) {
  const rows = db.all<{ id: string }>(sql`
    select c.id from conversations c
    where c.retired_at is null and not exists (select 1 from search_index i
      where i.conversation_id = c.id and i.model = ${model})
    limit ${limit}`);
  return rows.map((r) => r.id);
}

// Indexes every conversation a change touched since `since` (null: from the latest seq any row was
// indexed at) and every one not indexed yet; stops at the first failure (the embedder is likely
// down) and leaves the rest for the next sweep. Their rows are deleted first, in one statement, so
// a sweep cut off finds them again. First, passages of conversations that aren't live go: search is
// derived from live conversations only (a retirement deletes its own, this catches anything older).
// Returns the seq read through.
async function indexStale(db: Db, embedder: Embedder, since: number | null) {
  db.run(sql`
    delete from search_passages
    where not exists (select 1 from conversations c
      where c.id = search_passages.conversation_id and c.retired_at is null)`);
  db.run(sql`
    delete from search_index
    where not exists (select 1 from conversations c
      where c.id = search_index.conversation_id and c.retired_at is null)`);
  const [last] = db.all<{ seq: number | null }>(
    sql`select max(seq) as seq from search_index`
  );
  const from = since ?? last?.seq ?? null;
  const touched = touchedSince(db, from);
  if (touched.ids === null) {
    db.delete(searchIndex).run();
  } else if (touched.ids.length > 0) {
    db.delete(searchIndex)
      .where(inArray(searchIndex.conversationId, touched.ids))
      .run();
  }
  const centroids = clustersOf(db, embedder.model).map((c) => c.centroid);
  for (let round = 0; round < 100; round += 1) {
    const ids = staleConversations(db, embedder.model, 20);
    if (ids.length === 0) {
      break;
    }
    for (const id of ids) {
      // biome-ignore lint/performance/noAwaitInLoops: one conversation at a time
      await indexConversation(db, embedder, id, touched.through, centroids);
    }
  }
  await trainClustersIfDue(db, embedder.model);
  return touched.through;
}

// ---- Query --------------------------------------------------------------------

export interface Query {
  from?: Date | undefined;
  limit: number;
  // Person ids: passages where one of them speaks.
  people?: string[] | undefined;
  text: string;
  to?: Date | undefined;
}

export interface Hit {
  capturedFrom: string | null;
  capturedTo: string | null;
  conversationId: string;
  // The passage contains the query as typed.
  exact: boolean;
  firstTurn: number;
  jobId: string;
  languageCode: string;
  lastTurn: number;
  passageId: string;
  score: number;
  speakers: string[];
  text: string;
}

const LIKE_SPECIAL = /[\\%_]/g;
// Words of a query for the keyword ranking: runs of letters (with their marks, so a Thai word stays whole), digits
// and apostrophes, of 3 characters or more, the trigram index's least.
const WORDS = /[\p{L}\p{M}\p{N}']+/gu;

// Two rankings, fused: the passages nearest in meaning (core's `nearestGroups`), and those holding every word
// of 3 characters or more (the FTS5 trigram index, best match first; a query with no such word, the passages
// containing it as typed). Only passages embedded by `model` are compared; with no `vector` (the embedder down), the
// words rank alone.
function rank(
  db: Db,
  model: string,
  vector: number[] | undefined,
  q: Query
): Hit[] {
  // A sweep that ran while the conversation was retired may have put its passages back.
  const conditions = [
    sql`not exists (select 1 from conversations r
      where r.id = p.conversation_id and r.retired_at is not null)`,
  ];
  if (q.from) {
    conditions.push(sql`p.captured_from >= ${q.from.getTime()}`);
  }
  if (q.to) {
    conditions.push(sql`p.captured_from < ${q.to.getTime()}`);
  }
  if (q.people?.length) {
    conditions.push(sql`exists (select 1 from json_each(p.person_ids)
      where value in (select value from json_each(${JSON.stringify(q.people)})))`);
  }
  const filters = sql.join(conditions, sql` and `);
  const [near = []] = vector
    ? nearestGroups(
        vector,
        db
          .all<{ embedding: Uint8Array; id: string }>(
            sql`select p.id, p.embedding from search_passages p
              where ${filters} and p.model = ${model} ${candidatesNear(db, model, vector, q)}`
          )
          .map((r) => [[[0, r.id]], vectorOf(r.embedding)]),
        1
      )
    : [];
  const words = (q.text.match(WORDS) ?? []).filter((w) => [...w].length >= 3);
  const holding = (
    words.length > 0
      ? db.all<{ id: string }>(sql`select p.id from search_text
          join search_passages p on p.rowid = search_text.rowid
          where search_text match ${words.map((w) => `"${w.replaceAll('"', '""')}"`).join(" AND ")}
            and ${filters}
          order by search_text.rank limit ${CANDIDATES}`)
      : db.all<{ id: string }>(sql`select p.id from search_passages p
          where ${filters}
            and p.text like ${`%${q.text.replace(LIKE_SPECIAL, "\\$&")}%`} escape '\\'
          order by p.captured_from desc nulls last limit ${CANDIDATES}`)
  ).map((r) => r.id);
  const fused = fuse([near, holding]).slice(0, q.limit);
  const typed = q.text.toLowerCase();
  const { embedding: _, ...shown } = getTableColumns(searchPassages);
  const rows = new Map(
    db
      .select(shown)
      .from(searchPassages)
      .where(
        inArray(
          searchPassages.id,
          fused.map(([id]) => id)
        )
      )
      .all()
      .map((r) => [r.id, r])
  );
  return fused.flatMap(([id, score]) => {
    const r = rows.get(id);
    return r
      ? {
          capturedFrom: r.capturedFrom?.toISOString() ?? null,
          capturedTo: r.capturedTo?.toISOString() ?? null,
          conversationId: r.conversationId,
          exact: r.text.toLowerCase().includes(typed),
          firstTurn: r.firstTurn,
          jobId: r.jobId,
          languageCode: r.languageCode,
          lastTurn: r.lastTurn,
          passageId: r.id,
          score,
          speakers: r.speakers,
          text: r.text,
        }
      : [];
  });
}

// The meaning ranking's candidates: with no date or people filter and enough passages to have clusters, only the
// passages of the query's nearest clusters (search-clusters.ts); else every passage the filters keep.
function candidatesNear(db: Db, model: string, vector: number[], q: Query) {
  if (q.from || q.to || q.people?.length) {
    return sql``;
  }
  const clusters = clustersOf(db, model);
  if (clusters.length === 0) {
    return sql``;
  }
  return sql`and p.cluster in (select value from json_each(${JSON.stringify(probedClusters(clusters, vector))}))`;
}

// ---- Service ------------------------------------------------------------------

export interface Search {
  // Starts a sweep, or asks the running one to go again; never rejects.
  index: () => Promise<void>;
  // By words alone while the embedder is down.
  query: (q: Query) => Promise<Hit[]>;
}

// At the embedder voice runs (`EMBEDDER_URL`, Life's core/embedder.ts).
export function searchFor(
  db: Db,
  embedder: Embedder = embedderAt(EMBEDDER_URL)
): Search {
  // The change log read through; null until the first sweep.
  let cursor: number | null = null;
  // A sweep runs again when asked during one.
  const sweep = singleFlight(async () => {
    cursor = await indexStale(db, embedder, cursor);
  });
  return {
    index: () =>
      sweep().catch((error: unknown) => reportError(db, "search index", error)),
    query: async (q) => {
      const vector = await embedder.embed([q.text], "query").then(
        ([v]) => v,
        (error: unknown) => reportError(db, "search query", error)
      );
      return rank(db, embedder.model, vector || undefined, q);
    },
  };
}
