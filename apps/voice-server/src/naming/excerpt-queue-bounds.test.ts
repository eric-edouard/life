import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { setImmediate } from "node:timers/promises";

import { ASK_JOIN_GAP_MS } from "@life/server/src/core/quiet";
import type { Turn } from "@voice/db/schema";
import {
  conversations,
  speakerAssignments,
  transcriptionJobs,
} from "@voice/db/schema";
import { and, eq, isNull } from "drizzle-orm";

import {
  fakeSpeechService,
  mapJob,
  oggOpus,
  seedTranscript,
  testConfig,
  testDb,
} from "../../test-support/testing";
import { assign } from "../speakers/owner-actions";
import { memoryAudioStore } from "../store/audio/audio-store";
import { recordJobWake } from "../store/jobs/jobs";
import {
  jobsSharingLiveConversation,
  readExcerptJob,
  readFollowingSampledPeers,
  readPrecedingWakePeers,
} from "../store/people/recognition";
import { keepServerSamples } from "../store/people/samples";
import { excerptQueue } from "./excerpt-queue";
import type { CutOutcome, ExcerptPriority } from "./excerpt-queue";
import { excerptSampler } from "./excerpts";

const BASE_AT = Date.parse("2026-10-01T08:00:00Z");
const PLACEHOLDER = /\?/gu;

const speech = fakeSpeechService();
const audio = memoryAudioStore();
let env: ReturnType<typeof testDb>;

beforeAll(() => {
  env = testDb();
});
afterAll(async () => {
  env.drop();
  await speech.server.stop(true);
});

const unitVector = (...entries: [number, number][]) => {
  const vec = Array.from({ length: 192 }, () => 0);
  for (const [i, value] of entries) {
    vec[i] = value;
  }
  const norm = Math.hypot(...vec);
  return norm > 0 ? vec.map((n) => n / norm) : vec;
};

const OWNER_STRONG = unitVector([40, 1], [41, 0.6]);
const OWNER_BORDERLINE = unitVector([40, 0.5], [41, 0.6], [42, 0.3]);

const turn = (speakerId: string, start: number, end: number): Turn => ({
  end,
  speakerId,
  start,
  text: "Synthetic spoken line.",
});

function fakeClock() {
  let current = 0;
  let scheduled: { dueAt: number; fn: () => void } | null = null;
  const delays: number[] = [];
  return {
    advance(ms: number) {
      current += ms;
      if (scheduled && scheduled.dueAt <= current) {
        const next = scheduled;
        scheduled = null;
        next.fn();
      }
    },
    delays,
    hasTimer: () => scheduled !== null,
    now: () => current,
    schedule: (fn: () => void, ms: number) => {
      delays.push(ms);
      const timer = { dueAt: current + ms, fn };
      scheduled = timer;
      return () => {
        if (scheduled === timer) {
          scheduled = null;
        }
      };
    },
  };
}

function createConversation(startOffsetMs = 0, durationMs = 180_000) {
  const id = crypto.randomUUID();
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(BASE_AT + startOffsetMs + durationMs),
      captureStartedAt: new Date(BASE_AT + startOffsetMs),
      id,
      sourceId: "dev1",
    })
    .run();
  return id;
}

function addBlockJob(
  startMs: number,
  endMs: number,
  turns: Turn[] = [turn("speaker_0", 0, (endMs - startMs) / 1000)],
  {
    sourceId = "dev1",
    wake,
  }: { sourceId?: string; wake?: { end: number; start: number } } = {}
) {
  const jobId = seedTranscript(env.db, turns);
  const objectKey = `blocks/${sourceId}/${jobId}.ogg`;
  env.db
    .update(transcriptionJobs)
    .set({ objectKey, sourceId })
    .where(eq(transcriptionJobs.id, jobId))
    .run();
  audio.objects.set(objectKey, oggOpus(Math.max(2, (endMs - startMs) / 1000)));
  mapJob(env.db, jobId, [[BASE_AT + startMs, BASE_AT + endMs]]);
  if (wake) {
    recordJobWake(env.db, jobId, {
      end: BASE_AT + wake.end,
      start: BASE_AT + wake.start,
    });
  }
  return jobId;
}

function enrollOwner(embedding = unitVector([40, 1])) {
  const convId = createConversation(-7_200_000, 60_000);
  const jobId = addBlockJob(-7_200_000, -7_190_000);
  keepServerSamples(env.db, jobId, [
    {
      conversationId: convId,
      durationSeconds: 10,
      embedding,
      jobId,
      modelId: "test/ecapa",
      modelRevision: "r1",
      speakerLabel: "speaker_0",
      turnIndex: 0,
    },
  ]);
  const personId = crypto.randomUUID();
  assign(env.db, {
    jobId,
    speakerLabel: "speaker_0",
    target: { id: personId, kind: "new", name: "Sam Example" },
    turnIndex: null,
  });
  return personId;
}

const assignmentOf = (jobId: string, label = "speaker_0") =>
  env.db
    .select()
    .from(speakerAssignments)
    .where(
      and(
        eq(speakerAssignments.jobId, jobId),
        eq(speakerAssignments.speakerLabel, label),
        isNull(speakerAssignments.turnIndex)
      )
    )
    .get();

const waitUntil = async (done: () => boolean) => {
  while (!done()) {
    await setImmediate();
  }
};

function captureSql<T>(run: () => T): { result: T; statements: string[] } {
  const { $client: client } = env.db;
  const prepared = spyOn(client, "prepare");
  try {
    const result = run();
    return {
      result,
      statements: prepared.mock.calls.map(([text]) => text),
    };
  } finally {
    prepared.mockRestore();
  }
}

async function captureSqlAsync<T>(
  run: () => Promise<T>
): Promise<{ result: T; statements: string[] }> {
  const { $client: client } = env.db;
  const prepared = spyOn(client, "prepare");
  try {
    const result = await run();
    return {
      result,
      statements: prepared.mock.calls.map(([text]) => text),
    };
  } finally {
    prepared.mockRestore();
  }
}

const queryPlan = (sqlText: string): string[] =>
  env.db.$client
    .prepare<{ detail: string }, string[]>(`explain query plan ${sqlText}`)
    .all(...Array.from(sqlText.matchAll(PLACEHOLDER), () => "0"))
    .map((row) => row.detail);

beforeEach(() => {
  env.reset();
  audio.objects.clear();
  speech.busy = false;
  speech.cut = () => ({ durationSeconds: 5, embedding: OWNER_STRONG });
  speech.ranges.length = 0;
  speech.rangePriorities.length = 0;
});

test("drain and eviction reuse enqueue-time priority with zero per-candidate DB reloads", async () => {
  createConversation(0, 600_000);
  const bg = addBlockJob(0, 5000);
  const wake = addBlockJob(10_000, 15_000, undefined, {
    wake: { end: 11_500, start: 10_000 },
  });
  const continuation = addBlockJob(17_000, 19_000);
  const queued = Array.from({ length: 12 }, (_, i) =>
    addBlockJob(60_000 + i * 20_000, 65_000 + i * 20_000)
  );

  const releaseBg = Promise.withResolvers<void>();
  const releaseWake = Promise.withResolvers<void>();
  const ran: [string, ExcerptPriority][] = [];
  const timer = fakeClock();
  const queue = excerptQueue(
    env.db,
    {
      isEnabled: () => true,
      runCut: async (jobId, priority): Promise<CutOutcome> => {
        ran.push([jobId, priority]);
        if (jobId === bg) {
          await releaseBg.promise;
        } else if (jobId === wake) {
          await releaseWake.promise;
        }
        return { kind: "done", stored: 1 };
      },
    },
    { maxPending: 6, now: timer.now, schedule: timer.schedule }
  );

  const bgRun = queue.enqueue(bg, false, false);
  const wakeRun = queue.enqueue(wake, true, false);
  for (const id of queued.slice(0, 6)) {
    expect(await queue.enqueue(id, false, false)).toBeNull();
  }

  // Trigger eviction against a full pending queue: only the incoming job is classified,
  // never the 6 already-pending entries.
  const evictCapture = await captureSqlAsync(() =>
    queue.enqueue(continuation, false, false)
  );
  const evictJobReads = evictCapture.statements.filter((text) =>
    /\btranscription_jobs\b/u.test(text)
  );
  // 1 minimal meta read + 1 bounded preceding-wake lookup for the incoming continuation only.
  expect(evictJobReads).toHaveLength(2);
  expect(
    evictCapture.statements.some((text) => /\bconversation_jobs\b/u.test(text))
  ).toBe(false);

  // Release both slots and drain all 6 pending entries: zero DB queries during drain.
  const drainCapture = await captureSqlAsync(async () => {
    releaseWake.resolve();
    await wakeRun;
    releaseBg.resolve();
    await bgRun;
    await waitUntil(() => ran.length === 8);
  });
  expect(drainCapture.statements).toEqual([]);
  expect(ran[2]).toEqual([continuation, "continuation"]);
  expect(ran.slice(3).every(([, p]) => p === "ordinary")).toBe(true);
});

test("long conversation peer queries stay bounded by source, capture interval, live conversation and minimal columns", async () => {
  const ownerId = enrollOwner();
  // 2-hour live conversation with 200 block jobs, plus a retired conversation covering the same time.
  const liveConv = createConversation(0, 7_200_000);
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(BASE_AT + 7_200_000),
      captureStartedAt: new Date(BASE_AT),
      id: crypto.randomUUID(),
      retiredAt: new Date(BASE_AT + 7_200_000),
      sourceId: "dev1",
    })
    .run();

  const distantJobs: string[] = [];
  for (let i = 0; i < 200; i += 1) {
    if (i === 100) {
      continue;
    }
    const start = i * 35_000;
    distantJobs.push(addBlockJob(start, start + 10_000));
  }
  const wakeStart = 100 * 35_000;
  const twoTurns = [turn("speaker_0", 0, 5), turn("speaker_0", 5, 10)];
  const wake = addBlockJob(wakeStart, wakeStart + 10_000, twoTurns, {
    wake: { end: wakeStart + 2000, start: wakeStart },
  });
  const continuation = addBlockJob(
    wakeStart + 12_000,
    wakeStart + 22_000,
    twoTurns
  );
  const otherSource = addBlockJob(
    wakeStart + 12_000,
    wakeStart + 14_000,
    undefined,
    { sourceId: "dev2" }
  );
  const retiredConvOnly = createConversation(9_000_000, 60_000);
  env.db
    .update(conversations)
    .set({ retiredAt: new Date(BASE_AT + 9_100_000) })
    .where(eq(conversations.id, retiredConvOnly))
    .run();
  const retiredWake = addBlockJob(9_005_000, 9_010_000, undefined, {
    wake: { end: 9_006_500, start: 9_005_000 },
  });
  const retiredCont = addBlockJob(9_012_000, 9_014_000);

  // Sample the continuation so following-peer lookup finds it too.
  keepServerSamples(env.db, continuation, [
    {
      conversationId: liveConv,
      durationSeconds: 5,
      embedding: OWNER_BORDERLINE,
      jobId: continuation,
      modelId: "test/ecapa",
      modelRevision: "r1",
      speakerLabel: "speaker_0",
      turnIndex: 0,
    },
    {
      conversationId: liveConv,
      durationSeconds: 5,
      embedding: OWNER_BORDERLINE,
      jobId: continuation,
      modelId: "test/ecapa",
      modelRevision: "r1",
      speakerLabel: "speaker_0",
      turnIndex: 1,
    },
  ]);

  const mustMeta = (id: string) => {
    const meta = readExcerptJob(env.db, id);
    if (!meta) {
      throw new Error(`missing job meta for ${id}`);
    }
    return meta;
  };
  const contMeta = mustMeta(continuation);
  const wakeMeta = mustMeta(wake);
  const otherMeta = mustMeta(otherSource);
  const retiredMeta = mustMeta(retiredCont);
  expect(wakeMeta.hasWake).toBe(true);

  const preceding = captureSql(() =>
    readPrecedingWakePeers(env.db, contMeta, ASK_JOIN_GAP_MS, [wake])
  );
  expect(preceding.result).toEqual([{ id: wake }]);
  expect(
    readPrecedingWakePeers(env.db, otherMeta, ASK_JOIN_GAP_MS, [wake])
  ).toEqual([]);
  expect(
    readPrecedingWakePeers(env.db, retiredMeta, ASK_JOIN_GAP_MS, [retiredWake])
  ).toEqual([]);

  const following = captureSql(() =>
    readFollowingSampledPeers(env.db, wakeMeta, ASK_JOIN_GAP_MS)
  );
  expect(following.result).toEqual([{ id: continuation }]);

  const firstDistant = distantJobs[0] ?? "";
  const tenthDistant = distantJobs[10] ?? "";
  const shared = captureSql(() =>
    jobsSharingLiveConversation(env.db, wake, [continuation, firstDistant])
  );
  expect(shared.result.has(continuation)).toBe(true);

  const metaRead = captureSql(() => readExcerptJob(env.db, continuation));
  const distantMeta = mustMeta(tenthDistant);
  const distantPreceding = captureSql(() =>
    readPrecedingWakePeers(env.db, distantMeta, ASK_JOIN_GAP_MS, [wake])
  );
  expect(distantPreceding.result).toEqual([]);
  // Distant job in a 200-job conversation: single bounded index probe, no turns/conversations read.
  expect(distantPreceding.statements).toHaveLength(1);

  expect(
    metaRead.statements.map((s) => queryPlan(s).join("\n")).join("\n")
  ).toContain("sqlite_autoindex_transcription_jobs_1 (id=?)");
  for (const peerStatements of [
    preceding.statements,
    following.statements,
    distantPreceding.statements,
  ]) {
    const jobQuery =
      peerStatements.find((s) => /\bfrom "transcription_jobs"/u.test(s)) ?? "";
    expect(queryPlan(jobQuery).join("\n")).toContain(
      "transcription_jobs_source_end (source_id=? AND capture_end>? AND capture_end<?)"
    );
  }

  const allStatements = [
    ...metaRead.statements,
    ...preceding.statements,
    ...following.statements,
    ...distantPreceding.statements,
    ...shared.statements,
  ];
  for (const text of allStatements) {
    // Minimal columns only: never read full job rows (`map`, `pages`, or `select *`).
    expect(text).not.toMatch(/\bconversation_jobs\b/u);
    expect(text).not.toMatch(/"map"|"pages"|\*/u);
    const plan = queryPlan(text).join("\n");
    expect(plan).not.toContain("SCAN transcription_jobs");
    expect(plan).not.toContain("SCAN turns");
    expect(plan).not.toContain("turns_start_at");
  }
  const turnStatements = allStatements.filter((text) =>
    /\bfrom "turns"/u.test(text)
  );
  expect(turnStatements.length).toBeGreaterThan(0);
  for (const text of turnStatements) {
    expect(queryPlan(text).join("\n")).toContain(
      "sqlite_autoindex_turns_1 (job_id=?)"
    );
  }

  // End-to-end recognition on the 200-job conversation stays accurate.
  const sampler = excerptSampler(
    env.db,
    testConfig("http://localhost:1", {
      IDENTITY_SECRET: "identity-test-secret",
      IDENTITY_URL: `http://localhost:${speech.server.port}`,
    }),
    audio
  );
  speech.cut = () => ({ durationSeconds: 5, embedding: OWNER_STRONG });
  expect(await sampler.job(wake, true)).toBe(2);
  expect(assignmentOf(wake)?.personId).toBe(ownerId);
  expect(assignmentOf(continuation)?.personId).toBe(ownerId);
});

test("out-of-order wake promotion updates once on wake arrival and preserves retry count", async () => {
  createConversation(0, 180_000);
  const continuation = addBlockJob(17_000, 18_600);
  const wake1 = addBlockJob(10_000, 15_000);
  const wake2 = addBlockJob(15_500, 16_500);

  const timer = fakeClock();
  const attempts: [string, ExcerptPriority][] = [];
  const queue = excerptQueue(
    env.db,
    {
      isEnabled: () => true,
      runCut: (jobId, priority): Promise<CutOutcome> => {
        attempts.push([jobId, priority]);
        if (jobId === continuation) {
          return Promise.resolve({ kind: "identity_busy", priority });
        }
        return Promise.resolve({ kind: "done", stored: 1 });
      },
    },
    {
      interactiveRetryMs: [1000, 2000],
      now: timer.now,
      ordinaryRetryMs: [3000, 6000],
      schedule: timer.schedule,
    }
  );

  // 1. Continuation arrives first and fails as ordinary -> retries = 1, backoff 3000ms.
  expect(await queue.enqueue(continuation, false, false)).toBeNull();
  expect(attempts).toEqual([[continuation, "ordinary"]]);
  expect(timer.delays).toEqual([3000]);

  // 2. Wake1 arrives: promotes continuation immediately on arrival, clears ordinary backoff,
  //    and preserves retries = 1 so the next identity_busy uses interactiveRetryMs[1] (2000ms), not [0] (1000ms).
  expect(await queue.enqueue(wake1, true, false)).toBe(1);
  await waitUntil(() => attempts.length === 3);
  expect(attempts).toEqual([
    [continuation, "ordinary"],
    [wake1, "wake"],
    [continuation, "continuation"],
  ]);
  expect(timer.delays).toEqual([3000, 2000]);

  // 3. A second wake arrival does not re-promote or reset continuation's interactive backoff or retry count.
  expect(await queue.enqueue(wake2, true, false)).toBe(1);
  await setImmediate();
  expect(attempts).toHaveLength(4);
  expect(timer.delays).toEqual([3000, 2000]);

  // 4. Advance 2000ms for the final retry (retries = 2 === interactiveRetryMs.length): stops cleanly with no timer.
  timer.advance(2000);
  await waitUntil(() => attempts.length === 5);
  await setImmediate();
  expect(attempts.at(-1)).toEqual([continuation, "continuation"]);
  expect(timer.hasTimer()).toBe(false);
});
