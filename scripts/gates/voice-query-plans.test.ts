import { describe, expect, it, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";

import {
  explainedOf,
  queryProblemsOf,
} from "@life/server/src/test-data/query-plan-fixture";

import { excerptSampler } from "../../apps/voice-server/src/naming/excerpts";
import { searchFor } from "../../apps/voice-server/src/search/search";
import { readSplitAssignments } from "../../apps/voice-server/src/store/assignments";
import { memoryAudioStore } from "../../apps/voice-server/src/store/audio-store";
import { recordedOn } from "../../apps/voice-server/src/store/events";
import { readConversationFacts } from "../../apps/voice-server/src/store/index";
import { claimDueJobs } from "../../apps/voice-server/src/store/job-claim";
import { jobPipeline } from "../../apps/voice-server/src/store/job-status";
import {
  completedJobTimes,
  earliestBusyCapture,
  readPendingJobExcerpts,
  submittedJobs,
} from "../../apps/voice-server/src/store/jobs";
import { liveNamingConversations } from "../../apps/voice-server/src/store/naming-rows";
import { meaningCandidates } from "../../apps/voice-server/src/store/passages";
import {
  dueConversations,
  liveConversationBatch,
} from "../../apps/voice-server/src/store/runs";
import { holdingConversations } from "../../apps/voice-server/src/store/samples";
import { setSwitches } from "../../apps/voice-server/src/store/switches";
import { testConfig } from "../../apps/voice-server/src/test-support/testing";
import { jobWorker } from "../../apps/voice-server/src/transcribe/jobs";
import { connect, migrateDb } from "../../packages/voice-db/src";
import {
  conversations,
  searchClusters,
  transcriptionJobs,
} from "../../packages/voice-db/src/schema";

const MEMBERSHIP_SEEK = /SEARCH search_passage_people USING/;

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
      ...(await explainedOf(
        (): Promise<unknown> => worker.work(),
        "jobWorker.claim"
      )),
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
        db.insert(conversations)
          .values({
            captureEndedAt: new Date(2),
            captureStartedAt: new Date(1),
            id: "00000000-0000-4000-8000-000000000001",
            sourceId: "query-plan-fixture",
          })
          .run();
        dueConversations(db, ["00000000-0000-4000-8000-000000000001"]);
      }, "runs.dueConversations"),
      ...explainedOf(
        () => [...liveNamingConversations(db)],
        "namingQueue.conversations"
      ),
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

test("voice-search-passages-bounded: production queue and filtered candidate SQL uses its migration indexes", () => {
  const db = connect(":memory:");
  migrateDb(db);
  try {
    const plans = indexedVoiceQueries(db);
    const plan = (name: string) =>
      plans
        .filter((p) => p.name === name)
        .flatMap((p) => p.plan)
        .join("\n");
    expect(missingVoiceIndexes(plans)).toEqual([]);
    for (const name of ["claim", "reconcile", "split", "meaning"]) {
      expect(plan(name)).not.toContain("USE TEMP B-TREE FOR ORDER BY");
    }
  } finally {
    db.$client.close(true);
  }
});

function indexedVoiceQueries(db: ReturnType<typeof connect>) {
  return [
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
}
const REQUIRED_INDEXES = {
  busy: "transcription_jobs_state_created",
  claim: "transcription_jobs_claim_due",
  completed: "transcription_jobs_state_created",
  meaning: "search_passages_model_captured",
  reconcile: "transcription_jobs_submitted_sent",
  split: "speaker_assignments_split_candidates",
} as const;
function missingVoiceIndexes(plans: { name?: string; plan: string[] }[]) {
  const failures: string[] = Object.entries(REQUIRED_INDEXES).flatMap(
    ([name, index]) =>
      plans.some(
        (q) => q.name === name && q.plan.some((line) => line.includes(index))
      )
        ? []
        : [index]
  );
  const meaning = plans
    .filter((q) => q.name === "meaning")
    .flatMap((q) => q.plan);
  if (!meaning.some((line) => MEMBERSHIP_SEEK.test(line))) {
    failures.push("search_passage_people membership seek");
  }
  return failures;
}
test("voice-a-polish-status-index: each production index guard rejects its missing index", () => {
  for (const index of new Set(Object.values(REQUIRED_INDEXES))) {
    const db = connect(":memory:");
    migrateDb(db);
    try {
      expect(missingVoiceIndexes(indexedVoiceQueries(db))).toEqual([]);
      db.$client.run(`drop index ${index}`);
      expect(missingVoiceIndexes(indexedVoiceQueries(db))).toContain(index);
    } finally {
      db.$client.close(true);
    }
  }
  const db = connect(":memory:");
  migrateDb(db);
  try {
    db.$client.run("drop table search_passage_people");
    const schema =
      readFileSync(
        new URL(
          "../../packages/voice-db/src/migrations/20261210112155_a_round_schema.sql",
          import.meta.url
        ),
        "utf8"
      ).split("--> statement-breakpoint")[0] ?? "";
    db.$client.run(
      schema.replace("PRIMARY KEY(`person_id`, `passage_id`),", "")
    );
    expect(missingVoiceIndexes(indexedVoiceQueries(db))).toContain(
      "search_passage_people membership seek"
    );
  } finally {
    db.$client.close(true);
  }
});
test("voice-a-polish-status-index: pending excerpts reject an unindexed full-queue sort", () => {
  const db = connect(":memory:");
  migrateDb(db);
  const read = () =>
    explainedOf(() => {
      readPendingJobExcerpts(db);
    }, "excerpts.pending");
  try {
    expect(sortedQueues(read())).toEqual([]);
    db.$client.run("drop index transcripts_excerpts_due");
    expect(sortedQueues(read()).length).toBeGreaterThan(0);
  } finally {
    db.$client.close(true);
  }
});

const statusIndexProblems = (queries: { plan: string[] }[]) =>
  ["transcription_jobs_completed", "transcription_jobs_failed_updated"].filter(
    (index) => !queries.some((q) => q.plan.some((line) => line.includes(index)))
  );
test("voice-a-polish-status-index: completed history does not enter the pending aggregates and both new guards reject", () => {
  const db = connect(":memory:");
  migrateDb(db);
  try {
    const jobs = Array.from({ length: 1000 }, (_, i) => ({
      audioSha256: `fixture-${i}`,
      billableSeconds: 1,
      completedAt: new Date(i + 1),
      preparedDurationSeconds: 1,
      settings: { keyterms: [], languageCode: null, numSpeakers: null },
      settingsHash: `fixture-${i}`,
      state: "completed" as const,
    }));
    for (let i = 0; i < jobs.length; i += 100) {
      db.insert(transcriptionJobs)
        .values(jobs.slice(i, i + 100))
        .run();
    }
    const queries = () =>
      explainedOf(() => {
        jobPipeline(db, 0);
      }, "status");
    expect(statusIndexProblems(queries())).toEqual([]);
    expect(jobPipeline(db, 0)).toMatchObject({
      failed: 0,
      lastTranscript: 1000,
      queued: 0,
      speechMs: 0,
      submitted: 0,
    });
    for (const index of [
      "transcription_jobs_completed",
      "transcription_jobs_failed_updated",
    ]) {
      db.$client.run(`drop index ${index}`);
      expect(statusIndexProblems(queries())).toContain(index);
    }
  } finally {
    db.$client.close(true);
  }
});

// A conversation-state page reads its conversations by id: a scan of `conversations` is the old whole-archive pass.
const CONVERSATION_SCAN = /^SCAN c(?: |$)/u;
const BY_ID = "SEARCH c USING INDEX sqlite_autoindex_conversations_1";
const conversationScansOf = (queries: { plan: string[] }[]): string[] =>
  queries.flatMap((q) => q.plan.filter((line) => CONVERSATION_SCAN.test(line)));
const seeksById = (queries: { plan: string[] }[]): boolean[] =>
  queries.map((q) => q.plan.some((line) => line.startsWith(BY_ID)));

describe("voice-conversation-states-keyset-sweep", () => {
  it("a state page's fingerprint and facts reads seek conversations by id", () => {
    const db = connect(":memory:");
    migrateDb(db);
    try {
      const page = explainedOf(() => {
        readConversationFacts(db, 0, new Date(0), ["fixture-a", "fixture-b"]);
      }, "conversationStates.page");
      expect(seeksById(page)).toStrictEqual([true, true]);
      expect(conversationScansOf(page)).toStrictEqual([]);
      expect(
        conversationScansOf([{ plan: ["SCAN c", "SEARCH s USING INDEX x"] }])
      ).toStrictEqual(["SCAN c"]);
    } finally {
      db.$client.close(true);
    }
  });
});

test("voice-a-polish-status-index: live conversation batching rejects loss of its partial index", () => {
  const db = connect(":memory:");
  migrateDb(db);
  const indexed = () =>
    explainedOf(() => {
      liveConversationBatch(db, undefined, 50);
    }, "live").some((q) =>
      q.plan.some((line) => line.includes("conversations_live_started"))
    );
  try {
    expect(indexed()).toBe(true);
    db.$client.run("drop index conversations_live_started");
    expect(indexed()).toBe(false);
  } finally {
    db.$client.close(true);
  }
});
