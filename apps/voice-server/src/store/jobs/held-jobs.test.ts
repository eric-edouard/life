import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import {
  conversations,
  people,
  speakerAssignments,
  turns,
} from "@voice/db/schema";
import { sql } from "drizzle-orm";

import { seedTranscript, testDb } from "../../../test-support/testing";
import { STRANDED_NAMES_SQL } from "../housekeeping/archive";
import { expireVoiceSamples, voicedIn } from "../people/assignments";
import { sampledLiveJobs } from "../people/recognition";
import { isJobHeldSql } from "./held-jobs";
import { readPendingJobExcerpts } from "./jobs";

type Db = ReturnType<typeof testDb>["db"];
type Span = readonly [number, number];

const AT = Date.parse("2026-10-01T02:00:00Z");
const TURN_MS = 1;
const HELD = 1;
const LOOSE = 0;
// Live: an outer range holding a nested one, and a later one; then a retired one.
const OUTER_START = 0;
const OUTER_END = 100;
const NESTED_START = 10;
const NESTED_END = 20;
const LATER_START = 200;
const LATER_END = 300;
const RETIRED_START = 400;
const RETIRED_END = 500;
const OUTER: Span = [OUTER_START, OUTER_END];
const NESTED: Span = [NESTED_START, NESTED_END];
const LATER: Span = [LATER_START, LATER_END];
const RETIRED: Span = [RETIRED_START, RETIRED_END];
// Each job's turn starts, and whether a live conversation holds the job.
const CASES: readonly (readonly [number[], number])[] = [
  [[NESTED_END + 1], HELD], // after the nested one ends, inside the outer one
  [[NESTED_START + 1], HELD], // inside both
  [[OUTER_START], HELD], // a conversation's first instant
  [[OUTER_END], LOOSE], // the outer one's end
  [[OUTER_END + 1, LATER_START + 1], HELD], // a gap, then a turn held
  [[RETIRED_START + 1], LOOSE], // only a retired conversation
  [[OUTER_START - 1, RETIRED_END + 1], LOOSE], // before and after everything
];
// The archive check, then the excerpts, upkeep, expiry and feed reads.
const HELD_READS = 5;
const PLACEHOLDER = /\?/gu;
const TURN_READ = /\bturns\b|conversation_jobs/u;

const addConversation = (db: Db, [from, to]: Span, isRetired = false): void => {
  db.insert(conversations)
    .values({
      captureEndedAt: new Date(AT + to),
      captureStartedAt: new Date(AT + from),
      id: randomUUID(),
      ...(isRetired && { retiredAt: new Date(AT) }),
    })
    .run();
};

// A job whose turns start at these offsets from AT.
const addJob = (db: Db, starts: number[]): string => {
  const id = seedTranscript(db, []);
  db.insert(turns)
    .values(
      starts.map((start, turnIndex) => ({
        endAt: new Date(AT + start + TURN_MS),
        jobId: id,
        language: "en",
        speakerLabel: "speaker_0",
        startAt: new Date(AT + start),
        text: "A made-up line.",
        turnIndex,
        words: [],
      }))
    )
    .run();
  return id;
};

// A made-up person the owner named in `jobId`.
const addNamedPerson = (db: Db, jobId: string): string => {
  const personId = randomUUID();
  db.insert(people).values({ id: personId, name: "Ada Example" }).run();
  db.insert(speakerAssignments)
    .values({
      jobId,
      personId,
      source: "owner",
      speakerLabel: "speaker_0",
      status: "person",
      updatedAt: new Date(AT),
    })
    .run();
  return personId;
};

const heldByView = (db: Db, id: string): number | undefined =>
  db.all<{ held: number }>(
    sql`select exists (select 1 from conversation_jobs where job_id = ${id}) as held`
  )[0]?.held;

const heldByFragment = (db: Db, id: string): number | undefined => {
  const job = sql`${id}`;
  return db.all<{ held: number }>(sql`select ${isJobHeldSql(job)} as held`)[0]
    ?.held;
};

const planOf = (db: Db, query: string): string =>
  db.$client
    .prepare(`explain query plan ${query}`)
    .all(...Array.from(query.matchAll(PLACEHOLDER), () => "0"))
    .map((row) => JSON.stringify(row))
    .join(" | ");

// The SQL texts `read` prepares on `db`.
const statementsOf = (db: Db, read: () => unknown): string[] => {
  const { $client: client } = db;
  const { prepare } = client;
  const seen: string[] = [];
  client.prepare = new Proxy(prepare, {
    apply: (
      target: typeof prepare,
      self: unknown,
      args: Parameters<typeof prepare>
    ): ReturnType<typeof prepare> => {
      seen.push(args[0]);
      return Reflect.apply(target, self, args);
    },
  });
  try {
    read();
  } finally {
    client.prepare = prepare;
  }
  return seen;
};

// The plans of the reads that ask which jobs a live conversation holds.
const heldReadPlans = (db: Db): string[] => {
  const jobId = addJob(db, [NESTED_END + 1]);
  const personId = addNamedPerson(db, jobId);
  const reads = [
    ...statementsOf(db, () => readPendingJobExcerpts(db)),
    ...statementsOf(db, () => sampledLiveJobs(db)),
    ...statementsOf(db, () => expireVoiceSamples(db)),
    // The feed after a person's rename.
    ...statementsOf(db, () => voicedIn(db, [], [personId])),
  ].filter((query) => TURN_READ.test(query));
  return [
    db
      .all<{ detail: string }>(sql`explain query plan ${STRANDED_NAMES_SQL}`)
      .map((row) => row.detail)
      .join(" | "),
    ...reads.map((query) => planOf(db, query)),
  ];
};

describe("which jobs a live conversation holds", () => {
  test("voice-held-jobs-match-view: the view's jobs, exactly", () => {
    const env = testDb();
    try {
      const { db } = env;
      for (const span of [OUTER, NESTED, LATER]) {
        addConversation(db, span);
      }
      addConversation(db, RETIRED, true);
      const jobs = CASES.map(([starts]) => addJob(db, starts));
      const held = jobs.map((id) => heldByFragment(db, id));
      expect(held).toStrictEqual(jobs.map((id) => heldByView(db, id)));
      expect(held).toStrictEqual(CASES.map(([, isHeld]) => isHeld));
    } finally {
      env.drop();
    }
  });

  // `turns_start_at` is how SQLite builds the whole `conversation_jobs` view: every turn of the
  // archive, each row read from disk for its job id. A read about some jobs seeks their turns.
  test("voice-held-jobs-plan: the tick, hourly, nightly and feed reads seek by job", () => {
    const env = testDb();
    try {
      addConversation(env.db, OUTER);
      const plans = heldReadPlans(env.db);
      expect(plans).toHaveLength(HELD_READS);
      for (const plan of plans) {
        expect(plan).not.toContain("turns_start_at");
        expect(plan).toContain("sqlite_autoindex_turns_1 (job_id=?)");
      }
    } finally {
      env.drop();
    }
  });
});
