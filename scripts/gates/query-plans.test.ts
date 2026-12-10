import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import {
  MEMORY_STORE_SCHEMA,
  MEMORY_STORE_VERSION,
} from "@life/server/src/memory/index/memory-store";
import {
  explainedOf,
  planProblemsOf,
  queryProblemsOf,
} from "@life/server/src/test-data/query-plan-fixture";
import { dueConversations } from "../../apps/voice/apps/server/src/intelligence/runs";
import { excerptSampler } from "../../apps/voice/apps/server/src/naming/excerpts";
import { conversationsOf } from "../../apps/voice/apps/server/src/naming/naming-queue";
import { searchFor } from "../../apps/voice/apps/server/src/search/search";
import { readSplitAssignments } from "../../apps/voice/apps/server/src/store/assignments";
import { memoryAudioStore } from "../../apps/voice/apps/server/src/store/audio-store";
import { recordedOn } from "../../apps/voice/apps/server/src/store/events";
import {
  claimDueJobs,
  completedJobTimes,
  earliestBusyCapture,
  submittedJobs,
} from "../../apps/voice/apps/server/src/store/jobs";
import { meaningCandidates } from "../../apps/voice/apps/server/src/store/passages";
import { holdingConversations } from "../../apps/voice/apps/server/src/store/samples";
import { setSwitches } from "../../apps/voice/apps/server/src/store/switches";
import { testConfig } from "../../apps/voice/apps/server/src/test-support/testing";
import { jobWorker } from "../../apps/voice/apps/server/src/transcribe/jobs";
import { connect, migrateDb } from "../../apps/voice/packages/db/src";
import { searchClusters } from "../../apps/voice/packages/db/src/schema";

const BASELINE: Record<string, number> = {
  "excerpts.pending: CORRELATED SCALAR SUBQUERY 1": 1,
  "holdingConversations: SCAN conversation_jobs": 1,
  "runs.dueConversations: CORRELATED SCALAR SUBQUERY 1": 1,
  "runs.dueConversations: CORRELATED SCALAR SUBQUERY 2": 2,
  "runs.dueConversations: CORRELATED SCALAR SUBQUERY 3": 1,
  "runs.dueConversations: CORRELATED SCALAR SUBQUERY 5": 1,
  "search.filteredSubstring: CORRELATED SCALAR SUBQUERY 1": 2,
  "search.index: CORRELATED SCALAR SUBQUERY 1": 1,
  "search.keyword: CORRELATED SCALAR SUBQUERY 1": 2,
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

test("architecture-query-plan-ratchet: memory index.sqlite raw-table lookups use indexes (zero table SCAN)", () => {
  const db = new Database(":memory:");
  db.run(MEMORY_STORE_SCHEMA);
  db.run(`pragma user_version = ${MEMORY_STORE_VERSION}`);
  const tables = [
    "episode_lines",
    "episode_units",
    "episode_people_raw",
    "observation_lines",
    "obs_subjects_raw",
    "extracted_lines",
    "supersession_lines",
    "unit_lines",
    "unit_people_raw",
    "unit_quotes",
    "ledger_lines",
    "decision_lines",
    "decision_cards",
    "decision_refs",
    "decision_acts",
  ];
  try {
    const queries = explainedOf(() => {
      db.query(
        "select raw_json from episode_lines where id = ? order by day, line_no"
      ).all("ep_1");
      db.query(
        "select distinct id from episode_lines where start_day <= ? and end_day >= ?"
      ).all("2026-10-20", "2026-10-01");
      db.query("select distinct episode from episode_units where unit = ?").all(
        "unit_1"
      );
      db.query(
        "select episode from episode_people_raw where person = ? and day >= ?"
      ).all("person:a", "2026-10-01");
      db.query("select raw_json from observation_lines where id = ?").get(
        "obs_1"
      );
      db.query(
        "select seq, raw_json from observation_lines where date >= ? and date <= ? order by seq"
      ).all("2026-10-01", "2026-10-31");
      db.query(
        "select seq, raw_json from observation_lines where when_day >= ?"
      ).all("2026-10-01");
      db.query(
        "select seq, raw_json from observation_lines where source_ref = ?"
      ).all("msg:whatsapp|m1");
      db.query(
        "select seq, raw_json from observation_lines where importance >= ?"
      ).all(2);
      db.query("select obs_id from obs_subjects_raw where subject = ?").all(
        "person:a"
      );
      db.query(
        "select raw_json from extracted_lines where unit = ? order by seq"
      ).all("unit_1");
      db.query(
        "select seq, by_id, raw_json from supersession_lines where obs_id = ?"
      ).all("obs_1");
      db.query("select id from unit_lines where is_drop = 0 and id = ?").all(
        "unit_1"
      );
      db.query("select unit from unit_people_raw where person = ?").all(
        "person:a"
      );
      db.query("select distinct date from unit_quotes where ref = ?").all(
        "msg:whatsapp|m1"
      );
      db.query(
        "select seq, raw_json from ledger_lines where at >= ? and at <= ?"
      ).all("2026-10-01", "2026-10-02");
      db.query(
        "select seq, raw_json from ledger_lines where target >= ? and target < ?"
      ).all("rem:", "rem;");
      db.query(
        "select seq, id, raw_json from ledger_lines where kind = 'ask' and has_instruction = 1"
      ).all();
      db.query(
        "select raw_json from decision_lines where id = ? order by seq"
      ).all("dec_1");
      db.query(
        "select raw_json from decision_lines where seq > ? order by seq"
      ).all(10);
      db.query(
        "select id from decision_cards where is_settled = 0 order by first_seq"
      ).all();
      db.query(
        "select distinct chat from decision_cards where channel = ?"
      ).all("whatsapp");
      db.query(
        "select id from decision_cards where channel = ? and chat in (select value from json_each(?))"
      ).all("whatsapp", '["c1"]');
      db.query(
        "select card, act, at from decision_acts where at < ? order by at desc, card desc, act desc limit ?"
      ).all("2026-10-02", 10);
      db.query(
        "select card, act, at from decision_acts where (at, card, act) < (?, ?, ?) order by at desc, card desc, act desc limit ?"
      ).all("2026-10-02", "dec_1", "sent", 10);
      db.query("select distinct card from decision_refs where ref = ?").all(
        "obs_1"
      );
    }, "memory-index");
    expect(queries.length).toBeGreaterThanOrEqual(20);
    expect(queryProblemsOf(queries, tables)).toEqual({});
  } finally {
    db.close();
  }
});

test("voice-search-passages-bounded: production queue and filtered candidate SQL uses its migration indexes", () => {
  const db = connect(":memory:");
  migrateDb(db);
  try {
    const plans = [
      ...explainedOf(() => {
        earliestBusyCapture(db, new Date(1), new Date(2));
      }, "busy"),
      ...explainedOf(() => {
        completedJobTimes(db, new Date(1));
      }, "completed"),
      ...explainedOf(() => {
        claimDueJobs(db, new Date(1), new Date(2), 4);
      }, "claim"),
      ...explainedOf(() => {
        submittedJobs(db, 50);
      }, "reconcile"),
      ...explainedOf(() => {
        readSplitAssignments(db);
      }, "split"),
      ...explainedOf(() => {
        meaningCandidates(db, "fixture", [1, 0], {
          from: new Date(1),
          people: ["fixture-person"],
          to: new Date(2),
        });
      }, "meaning"),
    ];
    const plan = (name: string) =>
      plans
        .filter((p) => p.name === name)
        .flatMap((p) => p.plan)
        .join("\n");
    expect(plan("busy")).toContain("transcription_jobs_state_created");
    expect(plan("completed")).toContain("transcription_jobs_state_created");
    expect(plan("claim")).toContain("transcription_jobs_claim_due");
    expect(plan("reconcile")).toContain("transcription_jobs_submitted_sent");
    expect(plan("split")).toContain("speaker_assignments_split_candidates");
    expect(plan("meaning")).toContain("search_passages_model_captured");
    expect(plan("meaning")).toContain("search_passage_people");
    for (const name of ["claim", "reconcile", "split", "meaning"]) {
      expect(plan(name)).not.toContain("USE TEMP B-TREE FOR ORDER BY");
    }
  } finally {
    db.$client.close(true);
  }
});
