import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import {
  explainedOf,
  planProblemsOf,
  queryProblemsOf,
} from "@life/server/src/test-data/query-plan-fixture";
import { memoryAudioStore } from "../apps/voice/apps/server/src/cut/audio-store";
import { recordedOn } from "../apps/voice/apps/server/src/events";
import { dueConversations } from "../apps/voice/apps/server/src/intelligence/runs";
import { excerptSampler } from "../apps/voice/apps/server/src/naming/excerpts";
import { conversationsOf } from "../apps/voice/apps/server/src/naming/naming-queue";
import { searchFor } from "../apps/voice/apps/server/src/reads/search";
import { holdingConversations } from "../apps/voice/apps/server/src/speakers/samples";
import { setSwitches } from "../apps/voice/apps/server/src/switches";
import { testConfig } from "../apps/voice/apps/server/src/testing";
import { jobWorker } from "../apps/voice/apps/server/src/transcribe/jobs";
import { connect, migrateDb } from "../apps/voice/packages/db/src";
import { searchClusters } from "../apps/voice/packages/db/src/schema";

const BASELINE: Record<string, number> = {
  "excerpts.pending: CORRELATED SCALAR SUBQUERY 1": 1,
  "holdingConversations: SCAN conversation_jobs": 1,
  "runs.dueConversations: CORRELATED SCALAR SUBQUERY 1": 1,
  "runs.dueConversations: CORRELATED SCALAR SUBQUERY 2": 2,
  "runs.dueConversations: CORRELATED SCALAR SUBQUERY 3": 1,
  "runs.dueConversations: CORRELATED SCALAR SUBQUERY 5": 1,
  "search.filteredSubstring: CORRELATED SCALAR SUBQUERY 1": 2,
  "search.filteredSubstring: SCAN search_passages": 1,
  "search.index: CORRELATED SCALAR SUBQUERY 1": 3,
  "search.index: SCAN search_passages": 1,
  "search.keyword: CORRELATED SCALAR SUBQUERY 1": 2,
  "search.keyword: SCAN search_passages": 1,
};

test("architecture-query-plan-ratchet: voice search, queued jobs and conversation_jobs use synthetic schema only", async () => {
  const db = connect(":memory:");
  migrateDb(db);
  setSwitches(db, { transcription: true });
  const refuseNetwork = () => {
    throw new Error("query-plan fixtures must never use the network");
  };
  const network = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(refuseNetwork, { preconnect: refuseNetwork })
  );
  const worker = jobWorker(
    db,
    testConfig("http://localhost:1"),
    memoryAudioStore(),
    { vouchedThrough: () => new Date("2026-12-01T00:00:00Z") }
  );
  try {
    const search = searchFor(db, {
      embed: () => Promise.resolve([[1, 0]]),
      model: "fixture",
    });
    const queries = [
      ...(await explainedOf(() => search.index(), "search.index")),
      ...(await explainedOf(
        () => search.query({ limit: 10, text: "fixture" }),
        "search.keyword"
      )),
      ...(await explainedOf(
        () =>
          search.query({
            from: new Date("2026-01-01"),
            limit: 10,
            people: ["person"],
            text: "a",
            to: new Date("2026-12-01"),
          }),
        "search.filteredSubstring"
      )),
      ...explainedOf(() => {
        holdingConversations(db, "job");
      }, "holdingConversations"),
      ...(await explainedOf(() => worker.work(), "jobWorker.claim")),
      ...(await explainedOf(
        () =>
          excerptSampler(
            db,
            testConfig("http://localhost:1"),
            memoryAudioStore(),
            () => new Date("2026-12-01T00:00:00Z")
          ).pending(),
        "excerpts.pending"
      )),
      ...explainedOf(() => {
        dueConversations(db, null);
      }, "runs.dueConversations"),
      ...explainedOf(() => {
        conversationsOf(db);
      }, "namingQueue.conversations"),
      ...explainedOf(() => {
        recordedOn(db, "fixture.step", "2026-12-01");
      }, "recordedOn"),
    ];
    expect(new Set(queries.map((q) => q.name)).size).toBe(9);
    // With clusters trained, the meaning ranking reads its candidates by the cluster index.
    db.insert(searchClusters)
      .values({ centroid: [1, 0], id: 0, model: "fixture", passages: 1 })
      .run();
    const meaning = await explainedOf(
      () => search.query({ limit: 10, text: "fixture" }),
      "search.meaning"
    );
    expect(
      meaning.some((q) =>
        q.plan.some((line) => line.includes("search_passages_cluster"))
      )
    ).toBe(true);
    // voice-excerpts-pending-indexed: the queues read in index order, never sorting every row first.
    expect(sortedQueues(queries)).toEqual([]);
    expect(network).not.toHaveBeenCalled();
    expect(
      queryProblemsOf(queries, [
        "search_passages",
        "transcription_jobs",
        "conversation_jobs",
        "transcripts",
      ])
    ).toEqual(BASELINE);
  } finally {
    await worker.stop();
    network.mockRestore();
    db.$client.close(true);
  }
});

const QUEUES = new Set([
  "jobWorker.claim",
  "excerpts.pending",
  "runs.dueConversations",
  "namingQueue.conversations",
  "recordedOn",
]);
/** The queue reads whose plan sorts its whole result in a temp B-tree, or scans a table by no index. A sort inside a
 * correlated subquery (one conversation's turns) is per-row work the ratchet below counts. */
const sortedQueues = (queries: { name?: string; plan: string[] }[]) =>
  queries.flatMap((q) =>
    QUEUES.has(q.name ?? "")
      ? q.plan
          .filter(
            (line) =>
              line === "USE TEMP B-TREE FOR ORDER BY" ||
              (SCAN_UNINDEXED.test(line) && !line.includes(" USING "))
          )
          .map((line) => `${q.name}: ${line}`)
      : []
  );
const SCAN_UNINDEXED = /^SCAN \w+$/;

test("voice-excerpts-pending-indexed: a queue read that sorts every row is caught", () => {
  expect(
    sortedQueues([
      {
        name: "excerpts.pending",
        plan: ["SCAN t", "USE TEMP B-TREE FOR ORDER BY"],
      },
      {
        name: "recordedOn",
        plan: ["SEARCH events USING INDEX events_name_at (name=?)"],
      },
    ])
  ).toEqual([
    "excerpts.pending: SCAN t",
    "excerpts.pending: USE TEMP B-TREE FOR ORDER BY",
  ]);
});

test("architecture-query-plan-ratchet: DML run, aliases and correlated scalar/list subqueries cannot hide", () => {
  const db = new Database(":memory:");
  db.run(
    "create table big (id integer primary key, at text); create table small (id integer)"
  );
  try {
    const queries = explainedOf(() => {
      db.run("delete from big where at = ?", ["x"]);
      db.query(
        "select b.id, (select count(*) from small s where s.id = b.id) from big b"
      ).all();
      db.run("pragma user_version = 1");
    });
    expect(queries).toHaveLength(2);
    expect(
      planProblemsOf(queries[0] as (typeof queries)[number], ["big"])
    ).toEqual(["SCAN big"]);
    expect(
      planProblemsOf(queries[1] as (typeof queries)[number], ["big"])
    ).toContain("CORRELATED SCALAR SUBQUERY 1");
    expect(
      planProblemsOf(
        {
          plan: ["CORRELATED LIST SUBQUERY 2", "SCAN b"],
          sql: "select * from big b",
        },
        ["big"]
      )
    ).toEqual(["CORRELATED LIST SUBQUERY 2", "SCAN b"]);
    expect(
      planProblemsOf(
        {
          plan: ["SEARCH b USING INDEX by_at (at=?)"],
          sql: "select * from big b",
        },
        ["big"]
      )
    ).toEqual([]);
    expect(
      planProblemsOf(
        {
          plan: ["SCAN b USING COVERING INDEX by_chat_at"],
          sql: "select * from big b",
        },
        ["big"]
      )
    ).toEqual([]);
    expect(
      planProblemsOf(
        {
          plan: ["SCAN b USING COVERING INDEX by_chat_at"],
          sql: "select * from big b",
        },
        ["big"],
        { flagIndexScans: true }
      )
    ).toEqual(["SCAN b USING COVERING INDEX by_chat_at"]);
    expect(
      planProblemsOf(
        {
          plan: ["SEARCH b USING INDEX by_at (at>?)"],
          sql: "select * from big b",
        },
        ["big"],
        { flagIndexScans: true }
      )
    ).toEqual([]);
    expect(() =>
      explainedOf(() => {
        throw new Error("fixture");
      })
    ).toThrow("fixture");
    expect(db.query("select 1").get()).toEqual({ "1": 1 });
  } finally {
    db.close();
  }
});
