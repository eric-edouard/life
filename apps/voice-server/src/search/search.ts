import type { Embedder } from "@life/server/src/core/embedder";
import {
  EMBEDDER_URL,
  embedderAt,
  nearestGroups,
  textHashOf,
  vectorOf,
} from "@life/server/src/core/embedder";
import { fuse } from "@life/server/src/core/fusion";
import {
  redactSpokenTurns,
  redactSpokenSecrets,
} from "@life/server/src/core/redact";
import type { Db } from "@voice/db";

import { singleFlight } from "../shared/index";
import {
  clustersOf,
  invalidatePassages,
  latestIndexedSeq,
  lexicalPassageIds,
  meaningCandidates,
  nearestCluster,
  passageEmbeddings,
  passageRows,
  replaceConversationPassages,
  reportError,
  staleConversations,
  touchedSince,
  trainClustersIfDue,
} from "../store/index";
import type { LoadedTurn } from "../transcribe/index";
import { loadTurns } from "../transcribe/index";

const SEARCH = {
  // A passage closes once its turns span this long or hold this much text, and never
  // grows past maxSeconds (a single longer turn stays whole).
  passageChars: 1500,
  passageMaxSeconds: 60,
  passageMinSeconds: 30,
  // How long a query waits for its vector before its words rank alone. Life gives a whole search 5 s
  // (`voice-server-search.ts`), so this ends well inside it: with both at 5 s, a busy embedder left no answer at all.
  queryEmbedMs: 2500,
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
      capturedFrom:
        first.ref.capturedAt !== null && first.ref.capturedAt !== ""
          ? new Date(first.ref.capturedAt)
          : null,
      capturedTo:
        last.endedAt !== null && last.endedAt !== ""
          ? new Date(last.endedAt)
          : null,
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

type PassageWords = Pick<Passage, "text" | "speakers">;

// Strip attribution before carrying prompts, then check again in case a name was itself a label.
function protectedPassages(passages: PassageWords[]) {
  const prefixes: string[] = [];
  const content = passages.map(({ text, speakers }) => {
    const names = speakers
      .map((name) => `${name}: `)
      .sort((a, b) => b.length - a.length);
    return text.split("\n").map((row) => {
      const prefix = names.find((name) => row.startsWith(name)) ?? "";
      prefixes.push(prefix);
      return row.slice(prefix.length);
    });
  });
  const safe = redactSpokenTurns(content.flat());
  let i = 0;
  return redactSpokenTurns(
    content.map((lines) =>
      lines.map(() => (prefixes[i] ?? "") + (safe[i++] ?? "")).join("\n")
    )
  );
}

// Rebuilds one conversation's passages from its transcribed jobs, embedding only those whose
// text is new. `seq`: the change log read through before reading it, kept on its index row.
async function indexConversation(
  db: Db,
  embedder: Embedder,
  conversationId: string,
  seq: number,
  centroids: readonly Float32Array[],
  beforeBackgroundEmbed?: () => Promise<void>
): Promise<{ embedded: number; passages: number }> {
  const loaded = loadTurns(db, conversationId);
  const raw = loaded ? cutPassages(loaded.turns) : [];
  const protectedText = protectedPassages(raw);
  const passages = raw.map((p, i) => ({
    ...p,
    textHash: textHashOf(embedder.model, protectedText[i] ?? ""),
  }));
  const known = new Map(
    passageEmbeddings(db, conversationId).map((r) => [r.textHash, r.embedding])
  );
  const missing = [
    ...new Map(
      passages
        .map((p, i) => [p.textHash, protectedText[i] ?? ""] as const)
        .filter(([hash]) => !known.has(hash))
    ),
  ];
  if (missing.length > 0) {
    const texts = missing.map(([, text]) => text);
    const BATCH = 32;
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      await beforeBackgroundEmbed?.();
      vectors.push(
        ...(await embedder.embed(texts.slice(i, i + BATCH), "passage"))
      );
    }
    for (const [i, [hash]] of missing.entries()) {
      const vector = vectors[i];
      if (!vector) {
        throw new Error(`no embedding for passage ${i}`);
      }
      known.set(hash, vector);
    }
  }
  replaceConversationPassages(
    db,
    conversationId,
    passages.map((p) => {
      const embedding = known.get(p.textHash) ?? [];
      return {
        ...p,
        cluster: nearestCluster(centroids, embedding),
        conversationId,
        embedding,
        model: embedder.model,
      };
    }),
    { model: embedder.model, seq }
  );
  return { embedded: missing.length, passages: passages.length };
}

// Indexes every conversation a change touched since `since` (null: from the latest seq any row was
// indexed at) and every one not indexed yet; stops at the first failure (the embedder is likely
// down) and leaves the rest for the next sweep. Their rows are deleted first, in one statement, so
// a sweep cut off finds them again. First, passages of conversations that aren't live go: search is
// derived from live conversations only (a retirement deletes its own, this catches anything older).
// Returns the seq read through.
async function indexStale(
  db: Db,
  embedder: Embedder,
  since: number | null,
  beforeBackgroundEmbed?: () => Promise<void>
) {
  const from = since ?? latestIndexedSeq(db);
  const touched = touchedSince(db, from);
  invalidatePassages(db, touched.ids);
  const centroids = clustersOf(db, embedder.model).map((c) => c.centroid);
  for (let round = 0; round < 100; round += 1) {
    const ids = staleConversations(db, embedder.model, 20);
    if (ids.length === 0) {
      break;
    }
    for (const id of ids) {
      await indexConversation(
        db,
        embedder,
        id,
        touched.through,
        centroids,
        beforeBackgroundEmbed
      );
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

// Words of a query for the keyword ranking: runs of letters (with their marks, so a Thai word stays whole), digits
// and apostrophes, of 3 characters or more, the trigram index's least.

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
  const [near = []] = vector
    ? nearestGroups(
        vector,
        meaningCandidates(db, model, vector, q).map((r) => [
          [[0, r.id]],
          vectorOf(r.embedding),
        ]),
        1
      )
    : [];
  const holding = lexicalPassageIds(db, q);
  const fused = fuse([near, holding]).slice(0, q.limit);
  const typed = q.text.toLowerCase();
  const rows = new Map(
    passageRows(
      db,
      fused.map(([id]) => id)
    ).map((r) => [r.id, r])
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
          text: protectedPassages(r.prior ? [r.prior, r] : [r]).at(-1) ?? "",
        }
      : [];
  });
}

// The meaning ranking's candidates: with no date or people filter and enough passages to have clusters, only the
// passages of the query's nearest clusters (search-clusters.ts); else every passage the filters keep.

// ---- Service ------------------------------------------------------------------

export interface Search {
  // Starts a sweep, or asks the running one to go again; never rejects.
  index: () => Promise<void>;
  // By words alone while the embedder is down or slower than `queryEmbedMs`.
  query: (q: Query) => Promise<Hit[]>;
}

// At the embedder voice runs (`EMBEDDER_URL`, Life's core/embedder.ts).
export function searchFor(
  db: Db,
  embedder: Embedder = embedderAt(EMBEDDER_URL, SEARCH.queryEmbedMs)
): Search {
  // The change log read through; null until the first sweep.
  let cursor: number | null = null;
  // Interactive search priority gate: background indexing yields before embedding whenever live queries are in flight.
  let activeQueries = 0;
  let queryWaiters: (() => void)[] = [];
  const waitForInteractiveQueries = () =>
    activeQueries === 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          queryWaiters.push(resolve);
        });
  // A sweep runs again when asked during one.
  const sweep = singleFlight(async () => {
    cursor = await indexStale(db, embedder, cursor, waitForInteractiveQueries);
  });
  return {
    index: () =>
      sweep().catch((error: unknown) => reportError(db, "search index", error)),
    query: async (q) => {
      activeQueries += 1;
      let vector: number[] | undefined;
      try {
        vector = await embedder
          .embed([redactSpokenSecrets(q.text)], "query")
          .then(
            ([v]) => v,
            (error: unknown) => {
              reportError(db, "search query", error);
              return undefined;
            }
          );
      } finally {
        activeQueries -= 1;
        if (activeQueries === 0 && queryWaiters.length > 0) {
          const wake = queryWaiters;
          queryWaiters = [];
          for (const resolve of wake) {
            resolve();
          }
        }
      }
      return rank(db, embedder.model, vector, q);
    },
  };
}
