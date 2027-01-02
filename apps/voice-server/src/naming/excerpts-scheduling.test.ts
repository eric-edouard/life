import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { setImmediate } from "node:timers/promises";

import { ASK_JOIN_GAP_MS } from "@life/server/src/core/quiet";
import type { Turn } from "@voice/db/schema";
import {
  conversations,
  events,
  quietRanges,
  speakerAssignments,
  transcriptionJobs,
  transcripts,
  voiceProfiles,
  voiceSamples,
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
import { keepServerSamples } from "../store/people/samples";
import { withDictationPriority } from "../transcribe/speech-service";
import { excerptSampler } from "./excerpts";
import type { ExcerptSamplerOptions } from "./excerpts";

// Host naming deadline (apps/server/src/host/watcher/spoken-ask/hearing-queue.ts `NAMING_MS`).
const NAMING_MS = 40_000;
const BASE_AT = Date.parse("2026-10-01T08:00:00Z");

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
const GUEST_VOICE = unitVector([90, 1]);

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

const makeSampler = (
  options: ExcerptSamplerOptions = {},
  audioOverride = audio
) =>
  excerptSampler(
    env.db,
    testConfig("http://localhost:1", {
      IDENTITY_SECRET: "identity-test-secret",
      IDENTITY_URL: `http://localhost:${speech.server.port}`,
    }),
    audioOverride,
    options
  );

// Audio store wrapper that pauses selected jobs until their gates resolve.
function gatedAudio(
  gates: Record<string, { entered: () => void; release: Promise<void> }>,
  onStart?: (key: string) => void
) {
  let active = 0;
  let maxActive = 0;
  return {
    audio: {
      ...audio,
      get: async (key: string) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
          onStart?.(key);
          for (const [id, gate] of Object.entries(gates)) {
            if (key.includes(id)) {
              gate.entered();
              await gate.release;
            }
          }
          return await audio.get(key);
        } finally {
          active -= 1;
        }
      },
    },
    maxActive: () => maxActive,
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

const cutAt = (jobId: string) =>
  env.db.query.transcripts
    .findFirst({ where: eq(transcripts.jobId, jobId) })
    .sync()?.excerptsAt ?? null;

const samplesOf = (jobId: string) =>
  env.db.query.voiceSamples
    .findMany({ where: eq(voiceSamples.jobId, jobId) })
    .sync();

const skippedEvents = (jobId: string) =>
  env.db
    .select()
    .from(events)
    .where(eq(events.name, "excerpts.skipped"))
    .all()
    .map((e) => e.fields)
    .filter(
      (fields) =>
        typeof fields === "object" &&
        fields !== null &&
        "job" in fields &&
        fields.job === jobId
    );

const waitUntil = async (done: () => boolean) => {
  while (!done()) {
    await setImmediate();
  }
};

beforeEach(() => {
  env.reset();
  audio.objects.clear();
  speech.busy = false;
  speech.cut = () => ({ durationSeconds: 1.6, embedding: OWNER_STRONG });
  speech.ranges.length = 0;
  speech.rangePriorities.length = 0;
});

test("saturated worker plus separate 1.6s continuation recognizes before NAMING_MS while unrelated jobs stay ordinary", async () => {
  const ownerId = enrollOwner();
  createConversation(0, 180_000);
  createConversation(200_000, 60_000);

  const background = addBlockJob(0, 5000);
  const wake = addBlockJob(15_000, 20_000, undefined, {
    wake: { end: 16_500, start: 15_000 },
  });
  // Clean 1.6 s continuation starting 2 s after the marked wake's speech end.
  const continuation = addBlockJob(22_000, 23_600);
  // Outside join gap (15_001 ms), different source, before wake, and different conversation.
  const tooLate = addBlockJob(
    20_000 + ASK_JOIN_GAP_MS + 1,
    20_000 + ASK_JOIN_GAP_MS + 3000
  );
  const otherSource = addBlockJob(22_000, 24_000, undefined, {
    sourceId: "dev2",
  });
  const earlier = addBlockJob(12_000, 14_000);
  const otherConversation = addBlockJob(201_000, 203_000);

  const enteredBg = Promise.withResolvers<void>();
  const releaseBg = Promise.withResolvers<void>();
  const timer = fakeClock();
  const gated = gatedAudio({
    [background]: { entered: enteredBg.resolve, release: releaseBg.promise },
  });
  const sampler = makeSampler(
    { now: timer.now, schedule: timer.schedule },
    gated.audio
  );

  expect(await sampler.job(wake, true)).toBe(1);
  speech.ranges.length = 0;
  speech.rangePriorities.length = 0;

  const bgRun = sampler.job(background);
  await enteredBg.promise;
  try {
    for (const id of [tooLate, otherSource, earlier, otherConversation]) {
      expect(await sampler.job(id)).toBeNull();
      expect(cutAt(id)).toBeNull();
    }
    expect(await sampler.job(continuation)).toBe(1);
    expect(timer.now()).toBeLessThan(NAMING_MS);
    expect(speech.rangePriorities).toEqual(["interactive"]);
    expect(samplesOf(continuation)[0]?.durationSeconds).toBeCloseTo(1.6, 5);
    expect(assignmentOf(continuation)?.personId).toBe(ownerId);
  } finally {
    releaseBg.resolve();
    await bgRun;
  }
  await waitUntil(() =>
    [tooLate, otherSource, earlier, otherConversation].every(
      (id) => cutAt(id) !== null
    )
  );
});

test("job-level busy coalesces skips once per spell, bounds concurrency, and drains wake before continuation before ordinary", async () => {
  const ownerId = enrollOwner();
  createConversation(0, 180_000);

  const background = addBlockJob(0, 5000);
  const wake1 = addBlockJob(10_000, 15_000, undefined, {
    wake: { end: 11_500, start: 10_000 },
  });
  const continuation = addBlockJob(17_000, 18_600);
  const wake2 = addBlockJob(25_000, 30_000, undefined, {
    wake: { end: 26_500, start: 25_000 },
  });
  const ordinary = addBlockJob(60_000, 65_000);

  const enteredBg = Promise.withResolvers<void>();
  const releaseBg = Promise.withResolvers<void>();
  const enteredWake1 = Promise.withResolvers<void>();
  const releaseWake1 = Promise.withResolvers<void>();
  const labels = new Map([
    [background, "background"],
    [continuation, "continuation"],
    [ordinary, "ordinary"],
    [wake1, "wake1"],
    [wake2, "wake2"],
  ]);
  const startedOrder: string[] = [];
  const timer = fakeClock();
  const gated = gatedAudio(
    {
      [background]: { entered: enteredBg.resolve, release: releaseBg.promise },
      [wake1]: { entered: enteredWake1.resolve, release: releaseWake1.promise },
    },
    (key) => {
      for (const [id, name] of labels) {
        if (key.includes(id)) {
          startedOrder.push(name);
        }
      }
    }
  );
  const sampler = makeSampler(
    { now: timer.now, schedule: timer.schedule },
    gated.audio
  );

  const bgRun = sampler.job(background);
  await enteredBg.promise;
  const wake1Run = sampler.job(wake1, true);
  await enteredWake1.promise;

  // Both slots occupied: queue ordinary, duplicate continuation, and duplicate wake2.
  expect(await sampler.job(ordinary)).toBeNull();
  expect(await sampler.job(continuation)).toBeNull();
  expect(await sampler.job(continuation)).toBeNull();
  expect(await sampler.job(wake2, true)).toBeNull();
  expect(await sampler.job(wake2, true)).toBeNull();

  expect(skippedEvents(continuation)).toEqual([
    { job: continuation, priority: "continuation", reason: "job_busy" },
  ]);
  expect(skippedEvents(wake2)).toEqual([
    { job: wake2, priority: "wake", reason: "job_busy" },
  ]);
  expect(skippedEvents(ordinary)).toEqual([
    { job: ordinary, priority: "ordinary", reason: "job_busy" },
  ]);

  // Releasing wake1 drains wake2 then continuation while background is still blocked; ordinary waits.
  releaseWake1.resolve();
  await wake1Run;
  await waitUntil(() => cutAt(continuation) !== null);
  expect(startedOrder).toEqual([
    "background",
    "wake1",
    "wake2",
    "continuation",
  ]);
  expect(assignmentOf(continuation)?.personId).toBe(ownerId);
  expect(cutAt(ordinary)).toBeNull();
  expect(gated.maxActive()).toBeLessThanOrEqual(2);

  releaseBg.resolve();
  await bgRun;
  await waitUntil(() => cutAt(ordinary) !== null);
  expect(startedOrder).toEqual([
    "background",
    "wake1",
    "wake2",
    "continuation",
    "ordinary",
  ]);
  expect(speech.ranges).toHaveLength(5);
  expect(timer.hasTimer()).toBe(false);
});

test("identity_busy during embedding coalesces skips, backs off without busy loop, and recovers before NAMING_MS", async () => {
  const ownerId = enrollOwner();
  createConversation(0, 120_000);

  const wake = addBlockJob(5000, 10_000, undefined, {
    wake: { end: 6500, start: 5000 },
  });
  const continuation = addBlockJob(12_000, 13_600);

  const timer = fakeClock();
  const sampler = makeSampler({ now: timer.now, schedule: timer.schedule });
  expect(await sampler.job(wake, true)).toBe(1);
  speech.ranges.length = 0;
  speech.rangePriorities.length = 0;

  speech.busy = true;
  expect(await sampler.job(continuation)).toBeNull();
  expect(timer.delays).toEqual([1000]);
  expect(skippedEvents(continuation)).toEqual([
    { job: continuation, priority: "continuation", reason: "identity_busy" },
  ]);

  // Duplicate arrival during backoff coalesces without re-arming or logging twice.
  expect(await sampler.job(continuation)).toBeNull();
  expect(timer.delays).toEqual([1000]);
  expect(skippedEvents(continuation)).toHaveLength(1);

  // First retry still sees identity_busy: backs off to 2000 ms, still one coalesced skip event.
  timer.advance(1000);
  await waitUntil(() => timer.delays.length === 2);
  expect(timer.delays).toEqual([1000, 2000]);
  expect(skippedEvents(continuation)).toHaveLength(1);
  expect(cutAt(continuation)).toBeNull();

  // Identity recovers before NAMING_MS without waiting for the 5-minute sweep.
  speech.busy = false;
  timer.advance(2000);
  await waitUntil(() => cutAt(continuation) !== null);
  expect(timer.now()).toBeLessThan(NAMING_MS);
  expect(speech.rangePriorities).toEqual(["interactive"]);
  expect(assignmentOf(continuation)?.personId).toBe(ownerId);
  expect(timer.hasTimer()).toBe(false);
});

test("out-of-order completion under job_busy promotes an already-pending continuation once its marked wake lands", async () => {
  const ownerId = enrollOwner();
  createConversation(0, 120_000);

  const background = addBlockJob(0, 5000);
  const continuation = addBlockJob(17_000, 18_600);

  const enteredBg = Promise.withResolvers<void>();
  const releaseBg = Promise.withResolvers<void>();
  const timer = fakeClock();
  const gated = gatedAudio({
    [background]: { entered: enteredBg.resolve, release: releaseBg.promise },
  });
  const sampler = makeSampler(
    { now: timer.now, schedule: timer.schedule },
    gated.audio
  );

  const bgRun = sampler.job(background);
  await enteredBg.promise;
  try {
    expect(await sampler.job(continuation)).toBeNull();
    expect(skippedEvents(continuation)).toEqual([
      { job: continuation, priority: "ordinary", reason: "job_busy" },
    ]);

    const wake = addBlockJob(10_000, 15_000, undefined, {
      wake: { end: 11_500, start: 10_000 },
    });
    expect(await sampler.job(wake, true)).toBe(1);
    await waitUntil(() => cutAt(continuation) !== null);
    expect(assignmentOf(continuation)?.personId).toBe(ownerId);
    expect(speech.rangePriorities).toEqual(["interactive", "interactive"]);
  } finally {
    releaseBg.resolve();
    await bgRun;
  }
});

test("out-of-order recognition resolves an earlier borderline continuation when the marked wake lands with a direct match", async () => {
  const ownerId = enrollOwner();
  createConversation(0, 120_000);

  const turns = [turn("speaker_0", 0, 5), turn("speaker_0", 5, 10)];
  const continuation = addBlockJob(18_000, 28_000, turns);
  const sampler = makeSampler();

  speech.cut = () => ({ durationSeconds: 5, embedding: OWNER_BORDERLINE });
  expect(await sampler.job(continuation)).toBe(2);
  expect(assignmentOf(continuation)?.personId).toBeNull();

  const wake = addBlockJob(5000, 15_000, turns, {
    wake: { end: 6500, start: 5000 },
  });
  speech.cut = () => ({ durationSeconds: 5, embedding: OWNER_STRONG });
  expect(await sampler.job(wake, true)).toBe(2);
  expect(assignmentOf(wake)?.personId).toBe(ownerId);
  expect(assignmentOf(continuation)?.personId).toBe(ownerId);
});

test("persistent identity_busy bounds retries and stale work, leaving recovery to the five-minute sweep", async () => {
  const ownerId = enrollOwner();
  createConversation(0, 120_000);

  const wake = addBlockJob(5000, 10_000, undefined, {
    wake: { end: 6500, start: 5000 },
  });
  const continuation = addBlockJob(12_000, 13_600);

  const timer = fakeClock();
  const sampler = makeSampler({
    interactiveRetryMs: [1000, 2000],
    now: timer.now,
    pendingTtlMs: 10_000,
    schedule: timer.schedule,
  });
  expect(await sampler.job(wake, true)).toBe(1);

  speech.busy = true;
  expect(await sampler.job(continuation)).toBeNull();
  timer.advance(1000);
  await waitUntil(() => timer.delays.length === 2);
  timer.advance(2000);
  await waitUntil(() => !sampler.isListeningTo(continuation));
  await setImmediate();

  expect(timer.hasTimer()).toBe(false);
  expect(cutAt(continuation)).toBeNull();
  expect(skippedEvents(continuation)).toEqual([
    { job: continuation, priority: "continuation", reason: "identity_busy" },
  ]);

  speech.busy = false;
  await sampler.pending();
  expect(cutAt(continuation)).toBeInstanceOf(Date);
  expect(assignmentOf(continuation)?.personId).toBe(ownerId);
});

test("stale pending entries expire after pendingTtlMs and are left to sweep recovery", async () => {
  createConversation(0, 120_000);
  const background = addBlockJob(0, 5000);
  const stale = addBlockJob(40_000, 45_000);

  const enteredBg = Promise.withResolvers<void>();
  const releaseBg = Promise.withResolvers<void>();
  const timer = fakeClock();
  const gated = gatedAudio({
    [background]: { entered: enteredBg.resolve, release: releaseBg.promise },
  });
  const sampler = makeSampler(
    { now: timer.now, pendingTtlMs: 10_000, schedule: timer.schedule },
    gated.audio
  );

  const bgRun = sampler.job(background);
  await enteredBg.promise;
  expect(await sampler.job(stale)).toBeNull();
  timer.advance(10_000);
  releaseBg.resolve();
  await bgRun;
  await setImmediate();

  expect(cutAt(stale)).toBeNull();
  expect(timer.hasTimer()).toBe(false);
  await sampler.pending();
  expect(cutAt(stale)).toBeInstanceOf(Date);
});

test("pending set stays bounded and never drops a wake or continuation for an ordinary backlog", async () => {
  createConversation(0, 300_000);
  const background = addBlockJob(0, 5000);
  const wake1 = addBlockJob(10_000, 15_000, undefined, {
    wake: { end: 11_500, start: 10_000 },
  });
  const continuation = addBlockJob(17_000, 18_600);
  const ordinary1 = addBlockJob(60_000, 65_000);
  const ordinary2 = addBlockJob(80_000, 85_000);

  const enteredBg = Promise.withResolvers<void>();
  const releaseBg = Promise.withResolvers<void>();
  const enteredWake = Promise.withResolvers<void>();
  const releaseWake = Promise.withResolvers<void>();
  const timer = fakeClock();
  const gated = gatedAudio({
    [background]: { entered: enteredBg.resolve, release: releaseBg.promise },
    [wake1]: { entered: enteredWake.resolve, release: releaseWake.promise },
  });
  const sampler = makeSampler(
    { maxPending: 2, now: timer.now, schedule: timer.schedule },
    gated.audio
  );

  const bgRun = sampler.job(background);
  await enteredBg.promise;
  const wakeRun = sampler.job(wake1, true);
  await enteredWake.promise;

  // Fill cap (2) with ordinary jobs, then enqueue continuation: oldest ordinary is evicted.
  expect(await sampler.job(ordinary1)).toBeNull();
  expect(await sampler.job(ordinary2)).toBeNull();
  expect(await sampler.job(continuation)).toBeNull();

  releaseWake.resolve();
  await wakeRun;
  await waitUntil(() => cutAt(continuation) !== null);

  releaseBg.resolve();
  await bgRun;
  await waitUntil(() => cutAt(ordinary2) !== null);
  expect(cutAt(ordinary1)).toBeNull();
  await sampler.pending();
  expect(cutAt(ordinary1)).toBeInstanceOf(Date);
});

test("scheduling carries no authority: guest, mixed, under-duration, missing evidence, quiet exclusion and owner refusal hold", async () => {
  // 1. Missing evidence: no owner profile enrolled.
  createConversation(0, 120_000);
  const noEvidenceWake = addBlockJob(5000, 10_000, undefined, {
    wake: { end: 6500, start: 5000 },
  });
  const noEvidenceCont = addBlockJob(12_000, 13_600);
  const sampler = makeSampler();
  expect(await sampler.job(noEvidenceWake, true)).toBe(1);
  expect(await sampler.job(noEvidenceCont)).toBe(1);
  expect(assignmentOf(noEvidenceCont)?.personId).toBeNull();
  expect(env.db.select().from(voiceProfiles).all()).toHaveLength(0);

  // Enroll owner for the remaining authority checks.
  const ownerId = enrollOwner();
  createConversation(300_000, 180_000);
  const wake = addBlockJob(305_000, 310_000, undefined, {
    wake: { end: 306_500, start: 305_000 },
  });
  speech.cut = () => ({ durationSeconds: 5, embedding: OWNER_STRONG });
  expect(await sampler.job(wake, true)).toBe(1);
  expect(assignmentOf(wake)?.personId).toBe(ownerId);

  // 2. Guest voice inside join gap: scheduled interactively, never inferred as owner from adjacency.
  const guestCont = addBlockJob(312_000, 313_600);
  speech.cut = () => ({ durationSeconds: 1.6, embedding: GUEST_VOICE });
  expect(await sampler.job(guestCont)).toBe(1);
  expect(assignmentOf(guestCont)?.personId).toBeNull();

  // 3. Mixed/overlapping continuation: overlap excluded, owner mixed row preserved.
  const mixedCont = addBlockJob(314_000, 318_000, [
    turn("speaker_0", 0, 2.5),
    turn("speaker_1", 1, 3.5),
  ]);
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: mixedCont,
      mixed: true,
      source: "owner",
      speakerLabel: "speaker_0",
      status: "unknown",
    })
    .run();
  speech.cut = () => ({ durationSeconds: 2, embedding: OWNER_STRONG });
  expect(await sampler.job(mixedCont)).toBe(0);
  expect(samplesOf(mixedCont)).toHaveLength(0);
  expect(assignmentOf(mixedCont)?.mixed).toBe(true);
  expect(assignmentOf(mixedCont)?.personId).toBeNull();

  // 4. Under-duration continuation (< 1.5 s threshold unchanged): 0 samples, never inferred.
  const shortCont = addBlockJob(319_000, 320_400);
  expect(await sampler.job(shortCont)).toBe(0);
  expect(samplesOf(shortCont)).toHaveLength(0);
  expect(assignmentOf(shortCont)).toBeUndefined();

  // 5. Quiet exclusion: continuation touching Mac dictation never goes to voice-identity.
  const quietCont = addBlockJob(321_000, 323_600);
  env.db
    .insert(quietRanges)
    .values({
      endedAt: new Date(BASE_AT + 322_000),
      id: crypto.randomUUID(),
      source: "com.apple.dictation",
      startedAt: new Date(BASE_AT + 321_500),
    })
    .run();
  speech.ranges.length = 0;
  expect(await sampler.job(quietCont)).toBe(0);
  expect(speech.ranges).toEqual([]);
  expect(cutAt(quietCont)).toBeInstanceOf(Date);

  // 6. Owner refusal/rejection finality: owner-rejected voice is never sampled or overwritten.
  const refusedCont = addBlockJob(323_000, 324_800);
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: refusedCont,
      source: "owner",
      speakerLabel: "speaker_0",
      status: "unknown",
    })
    .run();
  speech.ranges.length = 0;
  expect(await sampler.job(refusedCont)).toBe(0);
  expect(speech.ranges).toEqual([]);
  expect(assignmentOf(refusedCont)?.status).toBe("unknown");
  expect(assignmentOf(refusedCont)?.personId).toBeNull();
});

test("out-of-order completion under dictation identity_busy promotes continuation on wake while keeping ordinary jobs deferred", async () => {
  const ownerId = enrollOwner();
  createConversation(0, 120_000);

  const continuation = addBlockJob(17_000, 18_600);
  const unrelated = addBlockJob(80_000, 85_000);

  const timer = fakeClock();
  const sampler = makeSampler({ now: timer.now, schedule: timer.schedule });

  await withDictationPriority(async () => {
    expect(await sampler.job(continuation)).toBeNull();
    expect(skippedEvents(continuation)).toEqual([
      { job: continuation, priority: "ordinary", reason: "identity_busy" },
    ]);
    expect(timer.delays).toEqual([3000]);

    expect(await sampler.job(unrelated)).toBeNull();
    expect(cutAt(unrelated)).toBeNull();

    const wake = addBlockJob(10_000, 15_000, undefined, {
      wake: { end: 11_500, start: 10_000 },
    });
    expect(await sampler.job(wake, true)).toBe(1);
    await waitUntil(() => cutAt(continuation) !== null);
    expect(assignmentOf(continuation)?.personId).toBe(ownerId);
    expect(cutAt(unrelated)).toBeNull();
    expect(speech.rangePriorities).toEqual(["interactive", "interactive"]);
  }, 0);
});
