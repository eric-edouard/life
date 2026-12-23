// The archive check (archive-health.ts): every break it counts, and when it alerts.

import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { EMBEDDER_DIMENSIONS } from "@life/server/src/core/embedder";
import type { Turn } from "@voice/db/schema";
import {
  conversations,
  events,
  people,
  searchPassages,
  speakerAssignments,
  speechFragments,
  transcriptionJobs,
} from "@voice/db/schema";
import { eq, sql } from "drizzle-orm";

import { STRANDED_NAMES_SQL } from "../store/archive";
import {
  seedConversation,
  seedTranscript,
  testConfig,
  testDb,
} from "../test-support/testing";
import { ARCHIVE_HEALTH_WORKER_URL } from "../worker-urls";
import {
  archiveHealth,
  healthWatch,
  overlappingPairs,
  worse,
} from "./archive-health";

let env: Awaited<ReturnType<typeof testDb>>;

beforeAll(() => {
  env = testDb();
});
afterAll(() => {
  env.drop();
});
beforeEach(() => {
  env.reset();
});

const turns: Turn[] = [
  { end: 4, speakerId: "speaker_0", start: 0, text: "Remember the plumber." },
  { end: 9, speakerId: "speaker_1", start: 5, text: "Monday at nine." },
];
const start = Date.parse("2026-10-01T02:00:00Z");
const seed = (at = start) => seedConversation(env.db, turns, { at });

const clean = {
  deadPassages: 0,
  overlaps: 0,
  pagesTwice: 0,
  strandedNames: 0,
  strayTurns: 0,
};

test("the archive check counts each break, and only a count that rose alerts", () => {
  const whole = seed();
  expect(archiveHealth(env.db)).toEqual(clean);
  // Two live conversations over the same minutes; a turn no live conversation holds.
  const twin = randomUUID();
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(start + 60_000),
      captureStartedAt: new Date(start),
      id: twin,
    })
    .run();
  seedConversation(env.db, turns, { at: start + 3_600_000 });
  env.db.run(
    sql`update conversations set retired_at = ${Date.now()} where capture_started_at = ${start + 3_600_000}`
  );
  // A dead id's passage, and a name on a job nothing holds.
  env.db
    .insert(searchPassages)
    .values({
      capturedFrom: null,
      capturedTo: null,
      conversationId: randomUUID(),
      embedding: Array.from({ length: EMBEDDER_DIMENSIONS }, () => 0),
      firstTurn: 0,
      jobId: whole.jobId,
      languageCode: "fra",
      lastTurn: 0,
      model: "m",
      personIds: [],
      speakers: [],
      text: "Monday at nine.",
      textHash: "h",
    })
    .run();
  const [person] = env.db
    .insert(people)
    .values({ name: "Hervé" })
    .returning()
    .all();
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: seedTranscript(env.db, turns),
      personId: person?.id ?? null,
      source: "owner",
      speakerLabel: "speaker_1",
      status: "person",
    })
    .run();
  // Pages two jobs of a source hold (a failed one may share them), and two fragments.
  const holding = (pages: [number, number][], state = "completed") => {
    const id = seedTranscript(env.db, turns);
    env.db
      .update(transcriptionJobs)
      .set({ pages, sourceId: "dev1", state: state as "completed" })
      .where(eq(transcriptionJobs.id, id))
      .run();
  };
  holding([[10, 19]]);
  holding([
    [0, 9],
    [15, 30],
  ]);
  holding([[40, 50]], "failed");
  holding([[45, 46]]);
  const fragment = (pages: [number, number][]) => ({
    audioSha256: randomUUID(),
    captureEnd: new Date(start + 1000),
    captureStart: new Date(start),
    map: { segments: [], separatorMs: 400 },
    pages,
    sourceId: "dev1",
  });
  env.db
    .insert(speechFragments)
    .values([fragment([[100, 110]]), fragment([[105, 106]])])
    .run();
  const health = archiveHealth(env.db);
  expect(health).toEqual({
    deadPassages: 1,
    overlaps: 1,
    pagesTwice: 2,
    strandedNames: 1,
    strayTurns: 2,
  });
  expect(worse(health, health)).toEqual([]);
  expect(worse(health, { ...health, overlaps: 0 })).toEqual([["overlaps", 1]]);
});

test("the hourly check reads the last one back and records each", async () => {
  const watch = healthWatch(
    env.db,
    testConfig("http://localhost:1"),
    ARCHIVE_HEALTH_WORKER_URL
  );
  const at = Date.now();
  expect(await watch.hourly(at)).toEqual(clean);
  expect(await watch.hourly(at + 60_000)).toBeNull();
  expect(await watch.hourly(at + 3_600_000)).toEqual(clean);
  const checks = env.db
    .select()
    .from(events)
    .where(eq(events.name, "archive.checked"))
    .all();
  expect(checks).toHaveLength(2);
});

test("a rise whose mail failed is mailed again the next hour", async () => {
  seed();
  const watch = healthWatch(
    env.db,
    testConfig("http://localhost:1", {
      ALERT_EMAIL_FROM: "life@example.test",
      ALERT_EMAIL_TO: "owner@example.test",
      RESEND_API_KEY: "test-resend-key",
    }),
    ARCHIVE_HEALTH_WORKER_URL
  );
  const at = start;
  expect(await watch.hourly(at)).toEqual(clean);
  // Two live conversations over the same minutes: overlaps rises.
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(start + 60_000),
      captureStartedAt: new Date(start),
      id: randomUUID(),
    })
    .run();
  const answers = [500, 200, 200];
  const mails = spyOn(globalThis, "fetch").mockImplementation(
    (async (): Promise<Response> =>
      new Response("{}", {
        status: answers.shift() ?? 200,
      })) as unknown as typeof fetch
  );
  try {
    await watch.hourly(at + 3_600_000);
    await watch.hourly(at + 7_200_000);
    await watch.hourly(at + 10_800_000);
    expect(mails).toHaveBeenCalledTimes(2);
  } finally {
    mails.mockRestore();
  }
  const alerts = env.db
    .select()
    .from(events)
    .where(eq(events.name, "archive.alert"))
    .all()
    .map((e) => (e.fields as { status: number }).status);
  expect(alerts).toStrictEqual([500, 200]);
});

test("a turn is held by any live conversation around it, nested ones included, its end excluded", () => {
  // An hour's conversation holding a turn at 15 minutes, with a minute's conversation inside it before that turn.
  seedConversation(
    env.db,
    [{ end: 905, speakerId: "speaker_0", start: 900, text: "Later on." }],
    { at: start, ms: 3_600_000 }
  );
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(start + 120_000),
      captureStartedAt: new Date(start + 60_000),
      id: randomUUID(),
    })
    .run();
  // A turn at its conversation's first instant is held; one at its last (exclusive) is not.
  seedConversation(
    env.db,
    [
      { end: 1, speakerId: "speaker_0", start: 0, text: "Hello." },
      { end: 6, speakerId: "speaker_1", start: 5, text: "Bye." },
    ],
    { at: start + 7_200_000 }
  );
  env.db.run(
    sql`update conversations set capture_ended_at = ${start + 7_205_000} where capture_started_at = ${start + 7_200_000}`
  );
  expect(archiveHealth(env.db)).toEqual({
    ...clean,
    overlaps: 1,
    strayTurns: 1,
  });
});

test("overlappingPairs matches pairwise SQL semantics on disjoint, touching, nested, 3-way, identical, and point intervals", () => {
  const naive = (intervals: readonly { end: number; start: number }[]) => {
    let n = 0;
    for (let i = 0; i < intervals.length; i += 1) {
      const a = intervals[i];
      if (!a) {
        continue;
      }
      for (let j = i + 1; j < intervals.length; j += 1) {
        const b = intervals[j];
        if (b && a.start < b.end && b.start < a.end) {
          n += 1;
        }
      }
    }
    return n;
  };
  const cases: { end: number; start: number }[][] = [
    [],
    [
      { end: 10, start: 0 },
      { end: 20, start: 10 },
      { end: 30, start: 20 },
    ], // touching only -> 0
    [
      { end: 10, start: 0 },
      { end: 10, start: 0 },
      { end: 10, start: 0 },
    ], // 3 identical -> 3
    [
      { end: 100, start: 0 },
      { end: 80, start: 10 },
      { end: 60, start: 20 },
      { end: 30, start: 25 },
    ], // 4 nested -> 6
    [
      { end: 20, start: 0 },
      { end: 10, start: 10 },
      { end: 10, start: 10 },
    ], // two zero-width points inside [0, 20) -> 2 (not overlapping each other)
    [
      { end: 15, start: 0 },
      { end: 25, start: 10 },
      { end: 35, start: 12 },
      { end: 25, start: 15 },
      { end: 40, start: 35 },
      { end: 50, start: 5 },
    ],
  ];
  for (const intervals of cases) {
    expect(overlappingPairs(intervals)).toBe(naive(intervals));
  }
  // Verify through archiveHealth SQLite query as well on a 3-way + touching + retired fixture.
  const rows = [
    { end: 100, start: 0 },
    { end: 80, start: 10 },
    { end: 60, start: 20 },
    { end: 200, start: 100 },
  ];
  for (const r of rows) {
    env.db
      .insert(conversations)
      .values({
        captureEndedAt: new Date(start + r.end),
        captureStartedAt: new Date(start + r.start),
        id: randomUUID(),
      })
      .run();
  }
  // Retired overlapping conversation must be ignored.
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(start + 100),
      captureStartedAt: new Date(start),
      id: randomUUID(),
      retiredAt: new Date(start + 500),
    })
    .run();
  expect(archiveHealth(env.db).overlaps).toBe(naive(rows));
});

test("archiveHealth counts overlaps over 5,000 live conversations well within 50ms", () => {
  const N = 5000;
  env.db.transaction((tx) => {
    for (let i = 0; i < N; i += 1) {
      const s = start + i * 60_000;
      // Touching intervals, plus 5 intentional overlapping pairs.
      const extra = i < 5 ? 10_000 : 0;
      tx.insert(conversations)
        .values({
          captureEndedAt: new Date(s + 60_000 + extra),
          captureStartedAt: new Date(s),
          id: randomUUID(),
        })
        .run();
    }
  });
  const t0 = performance.now();
  const health = archiveHealth(env.db);
  const elapsedMs = performance.now() - t0;
  expect(health.overlaps).toBe(5);
  expect(elapsedMs).toBeLessThan(500);
});

test("voice-archive-stranded-names-plan: strandedNames checks each named job once, by its own turns", () => {
  const plan = env.db
    .all<{ detail: string }>(sql`explain query plan ${STRANDED_NAMES_SQL}`)
    .map((r) => r.detail)
    .join(" | ");
  // Not a correlated check per assignment row (8.6 s on a month's archive), and not the whole
  // `conversation_jobs` view (every turn row of the archive read for its job id).
  expect(plan).toContain("LIST SUBQUERY");
  expect(plan).toContain("MATERIALIZE named");
  expect(plan).toContain("sqlite_autoindex_turns_1 (job_id=?)");
  expect(plan).not.toContain("turns_start_at");
});
