import { afterAll, beforeAll, expect, test } from "bun:test";
import { searchPassages } from "@voice/db/schema";
import { testDb } from "../testing";
import { searchFor } from "./search";
import {
  clustersOf,
  probedClusters,
  trainClustersIfDue,
} from "./search-clusters";

let env: Awaited<ReturnType<typeof testDb>>;
beforeAll(() => {
  env = testDb();
});
afterAll(() => {
  env.drop();
});

const MODEL = "fixture";
const DIMENSIONS = 32;
const PASSAGES = 20_000;
const TOPICS = 200;
const QUERIES = 200;

// A seeded generator: the same fixture every run.
function random(start: number) {
  let state = start;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 2 ** 32;
    return state / 2 ** 32;
  };
}
const next = random(7);
const gaussian = () =>
  Math.sqrt(-2 * Math.log(next() + 1e-12)) * Math.cos(2 * Math.PI * next());
const topics = Array.from({ length: TOPICS }, () =>
  Array.from({ length: DIMENSIONS }, gaussian)
);
// A point near a topic: what passages and queries about one subject look like.
const near = (i: number, spread: number) =>
  (topics[i % TOPICS] ?? []).map((x) => x + spread * gaussian());

const seed = (count: number, from: number) => {
  for (let at = 0; at < count; at += 500) {
    env.db
      .insert(searchPassages)
      .values(
        Array.from({ length: Math.min(500, count - at) }, (_, k) => ({
          conversationId: `c${from + at + k}`,
          embedding: near(from + at + k, 0.4),
          firstTurn: 0,
          jobId: `j${from + at + k}`,
          languageCode: "en",
          lastTurn: 0,
          model: MODEL,
          personIds: [],
          speakers: [],
          text: `passage ${from + at + k}`,
          textHash: `h${from + at + k}`,
        }))
      )
      .run();
  }
};

// Ranks `queries` by meaning alone (no word of 3+ letters reaches the keyword ranking), top 10 each.
const top10 = async (queries: number[][]) => {
  const ranked: string[][] = [];
  for (const vector of queries) {
    const search = searchFor(env.db, {
      embed: () => Promise.resolve([vector]),
      model: MODEL,
    });
    // biome-ignore lint/performance/noAwaitInLoops: one query at a time, as the server runs them
    const hits = await search.query({ limit: 10, text: "·" });
    ranked.push(hits.map((h) => h.passageId));
  }
  return ranked;
};

test("voice-search-index-near-exact: the cluster index ranks as the exact scan does, on a bounded share of passages", async () => {
  seed(PASSAGES, 0);
  const queries = Array.from({ length: QUERIES }, (_, i) => near(i * 7, 0.6));
  const exact = await top10(queries);
  expect(trainClustersIfDue(env.db, MODEL)).toBe(true);
  const indexed = await top10(queries);

  const overlap =
    exact.reduce(
      (sum, e, i) =>
        sum +
        e.filter((id) => indexed[i]?.includes(id)).length /
          Math.max(1, e.length),
      0
    ) / QUERIES;
  const sameFirst =
    exact.filter((e, i) => e[0] === indexed[i]?.[0]).length / QUERIES;
  console.log(
    `voice-search-index-near-exact: top-10 overlap ${overlap.toFixed(3)}, top-1 identical ${sameFirst.toFixed(3)}`
  );
  expect(overlap).toBeGreaterThanOrEqual(0.95);
  expect(sameFirst).toBeGreaterThanOrEqual(0.98);

  // Candidate work stays a bounded share as unrelated history grows (the count doubles, so the sweep trains again).
  for (const grown of [false, true]) {
    if (grown) {
      seed(PASSAGES, PASSAGES * 3 + 1);
      expect(trainClustersIfDue(env.db, MODEL)).toBe(true);
    }
    for (const vector of queries.slice(0, 20)) {
      expect(probedCount(vector)).toBeLessThan(passageCount() / 4);
    }
  }
}, 60_000);

const passageCount = () =>
  env.db.$client
    .query<{ n: number }, []>("select count(*) as n from search_passages")
    .get()?.n ?? 0;
const probedCount = (vector: number[]) =>
  env.db.$client
    .query<{ n: number }, [string, string]>(
      `select count(*) as n from search_passages
       where model = ? and cluster in (select value from json_each(?))`
    )
    .get(
      MODEL,
      JSON.stringify(probedClusters(clustersOf(env.db, MODEL), vector))
    )?.n ?? 0;
