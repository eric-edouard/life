import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { conversations, transcriptionJobs, turns } from "@voice/db/schema";
import { eq, sql } from "drizzle-orm";

import { seedTranscript, testDb } from "../../../test-support/testing";
import { logPlacedIn } from "../housekeeping/change-log";
import { fingerprints } from "../housekeeping/runs";
import { feedTurns } from "./feed-rows";

type Span = readonly [number, number];

const AT = Date.parse("2026-10-01T02:00:00Z");
const PLACEHOLDER = /\?/gu;
// Each job: its source, whether its capture range's end and start are known, and its turns. They overlap across sources, run
// over the ranges' edges, touch them, and lie far before and after.
const JOBS: readonly {
  hasEnd: boolean;
  hasStart: boolean;
  sourceId: string | null;
  turns: Span[];
}[] = [
  {
    hasEnd: true,
    hasStart: true,
    sourceId: "a",
    turns: [
      [0, 10],
      [10, 90],
      [90, 100],
    ],
  },
  {
    hasEnd: true,
    hasStart: true,
    sourceId: "b",
    turns: [
      [40, 60],
      [60, 60],
      [61, 200],
    ],
  },
  { hasEnd: true, hasStart: true, sourceId: null, turns: [[45, 55]] },
  { hasEnd: false, hasStart: false, sourceId: "a", turns: [[30, 51]] },
  { hasEnd: false, hasStart: false, sourceId: null, turns: [[20, 50]] },
  { hasEnd: true, hasStart: true, sourceId: "a", turns: [[900, 950]] },
  { hasEnd: true, hasStart: false, sourceId: "a", turns: [[35, 52]] },
  { hasEnd: false, hasStart: true, sourceId: "b", turns: [[36, 53]] },
];
const RANGES: readonly Span[][] = [
  [[50, 61]],
  [[60, 60]],
  [[0, 1000]],
  [[100, 101]],
  [[300, 400]],
  [
    [5, 15],
    [8, 20],
    [920, 930],
  ],
  [[70, 50]],
];

const env = testDb();
afterAll(env.drop);
beforeEach(env.reset);

const at = (offset: number) => new Date(AT + offset);

function seedJobs() {
  return JOBS.map((job) => {
    const jobId = seedTranscript(env.db, []);
    env.db
      .update(transcriptionJobs)
      .set({
        sourceId: job.sourceId,
        captureEnd: job.hasEnd
          ? at(Math.max(...job.turns.map(([, end]) => end)))
          : null,
        captureStart: job.hasStart
          ? at(Math.min(...job.turns.map(([start]) => start)))
          : null,
      })
      .where(eq(transcriptionJobs.id, jobId))
      .run();
    env.db
      .insert(turns)
      .values(
        job.turns.map(([start, end], turnIndex) => ({
          endAt: at(end),
          jobId,
          language: "en",
          speakerLabel: "speaker_0",
          startAt: at(start),
          text: "A made-up line.",
          turnIndex,
          words: [],
        }))
      )
      .run();
    return jobId;
  });
}

const seedConversation = ([start, end]: Span) => {
  const id = randomUUID();
  env.db
    .insert(conversations)
    .values({ captureEndedAt: at(end), captureStartedAt: at(start), id })
    .run();
  return id;
};

// The plans of the statements over turns that `run` prepares.
function turnPlans(run: () => unknown) {
  const { $client: client } = env.db;
  const prepared = spyOn(client, "prepare");
  try {
    run();
    const texts = prepared.mock.calls
      .map(([text]) => text)
      .filter((text) => /\bturns\b/u.test(text));
    prepared.mockRestore();
    return texts.map((text) =>
      client
        .prepare<{ detail: string }, string[]>(`explain query plan ${text}`)
        .all(...Array.from(text.matchAll(PLACEHOLDER), () => "[]"))
        .map((row) => row.detail)
    );
  } finally {
    prepared.mockRestore();
  }
}

// A plan step that walks the archive's turns: all of them, or all before an instant.
const isWholeArchive = (step: string) =>
  /^SCAN (?:turns|t|i|held)\b/u.test(step) ||
  /turns_start_at \(start_at<\?\)/u.test(step);

describe("turns read by time", () => {
  test("voice-turns-placed-in-a-range: logged are exactly those that overlap it", () => {
    seedJobs();
    for (const range of RANGES) {
      const spans = range.map(([a, b]): [Date, Date] => [at(a), at(b)]);
      const expected = env.db
        .all<{ ref: string }>(
          sql`select distinct t.job_id || ':' || t.turn_index as ref from turns t
            join json_each(${JSON.stringify(spans.map((s) => s.map(Number)))}) r
              on t.start_at < r.value ->> 1 and t.end_at >= r.value ->> 0`
        )
        .map((row) => row.ref);
      env.db.run(sql`delete from change_log`);
      logPlacedIn(env.db, spans);
      const logged = env.db
        .all<{ ref: string }>(
          sql`select ref from change_log where kind = 'turn'`
        )
        .map((row) => row.ref);
      expect(logged.toSorted()).toEqual(expected.toSorted());
    }
  });

  test("voice-feed-turns-of-conversations: the turns asked for and those starting in the conversations, in stored order", () => {
    const [first = ""] = seedJobs();
    const held = [seedConversation([40, 61]), seedConversation([900, 1000])];
    seedConversation([61, 300]);
    const starts = (refs: string[], ids: string[]) =>
      feedTurns(env.db, refs, ids).map((t) => t.startAt.getTime() - AT);
    expect(starts([], held)).toEqual([40, 60, 45, 900]);
    expect(starts([`${first}:0`], held)).toEqual([0, 40, 60, 45, 900]);
    expect(starts([`${first}:0`, `${first}:9`], [])).toEqual([0]);
    expect(starts([], [])).toEqual([]);
  });

  // They run on the thread that serves clips and the feed, and once read every turn of the archive from disk.
  test("voice-turn-reads-plan: none walks the archive's turns", () => {
    const [first = ""] = seedJobs();
    const held = seedConversation([40, 61]);
    const plans = [
      ...turnPlans(() => logPlacedIn(env.db, [[at(50), at(61)]])),
      ...turnPlans(() => feedTurns(env.db, [], [held])),
      ...turnPlans(() => feedTurns(env.db, [`${first}:0`], [held])),
      ...turnPlans(() => fingerprints(env.db, sql`true`)),
    ];
    expect(plans).toHaveLength(4);
    // Asked of every conversation as the server starts: it never opens a turn's wide row to tell its place.
    expect(plans[3]?.join("\n")).toContain("COVERING INDEX turns_start_at");
    for (const plan of plans) {
      expect(plan.filter(isWholeArchive)).toEqual([]);
      expect(plan.join("\n")).toContain(
        "turns_start_at (start_at>? AND start_at<?)"
      );
    }
  });
});
