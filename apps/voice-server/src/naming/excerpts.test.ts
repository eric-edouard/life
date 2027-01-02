import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";

import type { Turn, Word } from "@voice/db/schema";
import {
  conversations,
  events,
  heyLifeWake,
  quietRanges,
  speakerAssignments,
  transcriptionJobs,
  transcripts,
  voiceSamples,
} from "@voice/db/schema";
import { eq } from "drizzle-orm";

import {
  fakeSpeechService,
  mapJob,
  OWNER_TOKEN,
  oggOpus,
  seedTranscript,
  testConfig,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import { services } from "../services";
import { memoryAudioStore } from "../store/audio/audio-store";
import { excerptSampler } from "./excerpts";

const speech = fakeSpeechService();
const audio = memoryAudioStore();
let env: Awaited<ReturnType<typeof testDb>>;
let sampler: ReturnType<typeof excerptSampler>;

beforeAll(() => {
  env = testDb();
  sampler = excerptSampler(
    env.db,
    testConfig("http://localhost:1", {
      IDENTITY_SECRET: "identity-test-secret",
      IDENTITY_URL: `http://localhost:${speech.server.port}`,
    }),
    audio
  );
});
afterAll(async () => {
  env.drop();
  await speech.server.stop(true);
});
beforeEach(() => {
  env.reset();
  seeded = 0;
  speech.busy = false;
  speech.ranges.length = 0;
});

// A unit vector along one axis.
const axis = (i: number) =>
  Array.from({ length: 192 }, (_, k) => (k === i ? 1 : 0));
const turn = (speakerId: string, start: number, end: number): Turn => ({
  end,
  speakerId,
  start,
  text: "…",
});

let seeded = 0;

// A block: a transcript with its audio in the audio store and its map, an hour after the one before.
// `grouped`: a conversation holds its turns by time (grouping), with no part naming the job.
function job(turns: Turn[], { grouped = true, words = [] as Word[] } = {}) {
  const at = Date.parse("2026-10-01T00:00:00Z") + seeded * 3_600_000;
  seeded += 1;
  const jobId = seedTranscript(env.db, turns, words);
  const objectKey = `blocks/test/${jobId}.ogg`;
  env.db
    .update(transcriptionJobs)
    .set({ objectKey, sourceId: "dev1" })
    .where(eq(transcriptionJobs.id, jobId))
    .run();
  audio.objects.set(objectKey, oggOpus(60));
  mapJob(env.db, jobId, [[at, at + 70_000]]);
  if (grouped) {
    env.db
      .insert(conversations)
      .values({
        captureEndedAt: new Date(at + 70_000),
        captureStartedAt: new Date(at),
        id: crypto.randomUUID(),
        sourceId: "dev1",
      })
      .run();
  }
  return jobId;
}

const jobRow = (id: string) => {
  const j = env.db.query.transcriptionJobs
    .findFirst({ where: eq(transcriptionJobs.id, id) })
    .sync();
  if (!j) {
    throw new Error(`no job ${id}`);
  }
  return j;
};
const samplesOf = (jobId: string) =>
  env.db.query.voiceSamples
    .findMany({
      orderBy: (s, { asc }) => asc(s.turnIndex),
      where: eq(voiceSamples.jobId, jobId),
    })
    .sync();
const cutAt = (jobId: string) =>
  env.db.query.transcripts
    .findFirst({
      where: eq(transcripts.jobId, jobId),
    })
    .sync()?.excerptsAt;

// Turn 1 is too short, 4 and 5 overlap; 2 is cut to its first 30 s.
const conversation = [
  turn("speaker_0", 0, 5),
  turn("speaker_1", 5, 6),
  turn("speaker_1", 6, 46),
  turn("speaker_0", 50, 55),
  turn("speaker_0", 60, 65),
  turn("speaker_1", 63, 68),
];

test("a block's clean turns are cut from its audio, once, and recognized, with no phone upload", async () => {
  const jobId = job(conversation);
  expect(await sampler.job(jobId)).toBe(3);
  expect(speech.ranges).toEqual([
    [
      [0, 5],
      [6, 36],
      [50, 55],
    ],
  ]);
  const stored = samplesOf(jobId);
  expect(stored.map((s) => [s.turnIndex, s.speakerLabel])).toEqual([
    [0, "speaker_0"],
    [2, "speaker_1"],
    [3, "speaker_0"],
  ]);
  expect(stored[1]?.durationSeconds).toBe(30);
  expect(cutAt(jobId)).toBeInstanceOf(Date);
  // Recognition ran: every speaker has a row.
  expect(
    env.db
      .select()
      .from(speakerAssignments)
      .all()
      .map((a) => a.speakerLabel)
      .sort()
  ).toEqual(["speaker_0", "speaker_1"]);

  // Nothing is cut or embedded twice.
  expect(await sampler.job(jobId)).toBe(0);
  expect(speech.ranges).toHaveLength(1);
});

// live-unattributed-wake (19 Dec 2026): a one-turn ask holding one stretched word was never sampled.
test("a turn holding a stretched word is sampled without it", async () => {
  const jobId = seedStretched();
  expect(await sampler.job(jobId)).toBe(1);
  expect(speech.ranges).toEqual([[[5, 16]]]);
  expect(samplesOf(jobId)[0]?.durationSeconds).toBe(11);
});

function seedStretched() {
  const words = [
    [0, 1.2],
    [1.2, 4.24],
    [5, 7],
    [7, 9],
    [9, 11],
    [11, 13],
    [13, 15],
    [15, 16],
  ].map(([start, end]): Word => ({
    end: end ?? 0,
    logprob: null,
    spacing: " ",
    speakerId: "speaker_0",
    start: start ?? 0,
    text: "w",
  }));
  return job([turn("speaker_0", 0, 16)], { words });
}

test("a job waits for identity and for its conversation, and nothing is marked cut meanwhile", async () => {
  const jobId = job(conversation);
  speech.busy = true;
  expect(await sampler.job(jobId)).toBeNull();
  expect(cutAt(jobId)).toBeNull();
  speech.busy = false;

  const ungrouped = job(conversation, { grouped: false });
  expect(await sampler.job(ungrouped)).toBeNull();
  expect(cutAt(ungrouped)).toBeNull();

  // The tick picks up what is left.
  await sampler.pending();
  expect(cutAt(jobId)).toBeInstanceOf(Date);
  expect(cutAt(ungrouped)).toBeNull();
});

test("the live status says whether identity is set and how it last answered", async () => {
  const jobId = job(conversation);
  const away = excerptSampler(
    env.db,
    testConfig("http://localhost:1", {
      IDENTITY_SECRET: "identity-test-secret",
      IDENTITY_URL: "http://localhost:1",
    }),
    audio
  );
  expect(await away.job(jobId)).toBeNull();
  const awayIdentity = away.identity();
  expect(awayIdentity.configured).toBe(true);
  expect(awayIdentity.lastError).toBeString();
  expect(awayIdentity.lastOkAt).toBeNull();
  expect(await sampler.job(jobId)).toBe(3);
  const okIdentity = sampler.identity();
  expect(okIdentity.configured).toBe(true);
  expect(okIdentity.lastError).toBeNull();
  expect(okIdentity.lastOkAt).toBeString();
  const off = excerptSampler(env.db, testConfig("http://localhost:1"), audio);
  expect(off.identity().configured).toBe(false);
});

test("a job without audio store audio is left alone", async () => {
  const jobId = job(conversation);
  env.db
    .update(transcriptionJobs)
    .set({ objectKey: null })
    .where(eq(transcriptionJobs.id, jobId))
    .run();
  expect(await sampler.job(jobId)).toBe(0);
  expect(speech.ranges).toEqual([]);
  expect(samplesOf(jobId)).toEqual([]);
});

test("a turn the phone sampled keeps its sample", async () => {
  const jobId = job(conversation);
  env.db
    .insert(voiceSamples)
    .values({
      conversationId: crypto.randomUUID(),
      durationSeconds: 5,
      embedding: axis(9),
      jobId,
      modelId: "test/ecapa",
      modelRevision: "r1",
      speakerLabel: "speaker_0",
      turnIndex: 0,
    })
    .run();
  await sampler.job(jobId);
  const phone = (s: { embedding: number[] }) =>
    s.embedding.join(",") === axis(9).join(",");
  expect(samplesOf(jobId).map((s) => [s.turnIndex, phone(s)])).toEqual([
    [0, true],
    [2, false],
    [3, false],
  ]);
});

test("identity gets no audio a quiet range touches, nor an old job's", async () => {
  // The owner dictated to the Mac as turn 3 began (50 s into the block).
  const dictated = job(conversation);
  const at = jobRow(dictated).captureStart?.getTime() ?? 0;
  env.db
    .insert(quietRanges)
    .values({
      endedAt: new Date(at + 50_500),
      id: crypto.randomUUID(),
      source: "com.apple.dictation",
      startedAt: new Date(at + 49_500),
    })
    .run();
  // An old job whose audio the phone sent again: no quiet ranges before Oct 10.
  const old = job(conversation);
  env.db
    .update(transcriptionJobs)
    .set({ objectKey: `jobs/${old}.ogg` })
    .where(eq(transcriptionJobs.id, old))
    .run();
  audio.objects.set(`jobs/${old}.ogg`, oggOpus(60));
  expect([await sampler.job(dictated), await sampler.job(old)]).toEqual([0, 0]);
  expect(speech.ranges).toEqual([]);
  expect(cutAt(dictated)).toBeInstanceOf(Date);
  expect(cutAt(old)).toBeInstanceOf(Date);
});

test("a quiet range that lands while the audio is read keeps it from identity, and the next try marks the job done", async () => {
  const jobId = job(conversation);
  const at = jobRow(jobId).captureStart?.getTime() ?? 0;
  const { get } = audio;
  audio.get = (key) => {
    audio.get = get;
    env.db
      .insert(quietRanges)
      .values({
        endedAt: new Date(at + 50_500),
        id: crypto.randomUUID(),
        source: "com.apple.dictation",
        startedAt: new Date(at + 49_500),
      })
      .run();
    return get(key);
  };
  expect(await sampler.job(jobId)).toBeNull();
  expect([speech.ranges, cutAt(jobId)]).toEqual([[], null]);
  expect(await sampler.job(jobId)).toBe(0);
  expect(speech.ranges).toEqual([]);
  expect(cutAt(jobId)).toBeInstanceOf(Date);
});

test("identity is checked before each request: a quiet range that lands during the first keeps the second from going", async () => {
  // 26 clean turns of 2 s, each its own speaker: two requests of at most 25.
  const jobId = job(
    Array.from({ length: 26 }, (_, i) => turn(`speaker_${i}`, 2 * i, 2 * i + 2))
  );
  const at = jobRow(jobId).captureStart?.getTime() ?? 0;
  const { cut } = speech;
  speech.cut = (range) => {
    speech.cut = cut;
    env.db
      .insert(quietRanges)
      .values({
        endedAt: new Date(at + 50_500),
        id: crypto.randomUUID(),
        source: "com.apple.dictation",
        startedAt: new Date(at + 49_500),
      })
      .run();
    return cut(range);
  };
  expect(await sampler.job(jobId)).toBeNull();
  expect(speech.ranges.map((r) => r.length)).toEqual([25]);
  expect(samplesOf(jobId)).toEqual([]);
});

test("a job's audio store audio is served, by range too; a job without any is not found", async () => {
  const app = createApp(
    services(testConfig("http://localhost:1"), env.db, { audio })
  );
  const auth = { Authorization: `Bearer ${OWNER_TOKEN}` };
  const jobId = job(conversation);
  const whole =
    audio.objects.get(`blocks/test/${jobId}.ogg`) ?? new Uint8Array();

  const all = await app.request(`/transcripts/${jobId}/audio`, {
    headers: auth,
  });
  expect(all.status).toBe(200);
  expect(all.headers.get("Content-Type")).toBe("audio/ogg");
  expect(await all.bytes()).toEqual(new Uint8Array(whole));

  const part = await app.request(`/transcripts/${jobId}/audio`, {
    headers: { ...auth, Range: "bytes=4-11" },
  });
  expect(part.status).toBe(206);
  expect(part.headers.get("Content-Range")).toBe(`bytes 4-11/${whole.length}`);
  expect(await part.bytes()).toEqual(new Uint8Array(whole.slice(4, 12)));

  env.db
    .update(transcriptionJobs)
    .set({ objectKey: null })
    .where(eq(transcriptionJobs.id, jobId))
    .run();
  const none = await app.request(`/transcripts/${jobId}/audio`, {
    headers: auth,
  });
  expect(none.status).toBe(404);
});

test("failed old jobs yield to unattempted work, across sampler restarts", async () => {
  const jobs = Array.from({ length: 51 }, (_, i) => {
    const id = job([turn("speaker_0", 0, 5)]);
    env.db
      .update(transcripts)
      .set({ createdAt: new Date(i) })
      .where(eq(transcripts.jobId, id))
      .run();
    return id;
  });
  const ungrouped = job(conversation, { grouped: false });
  speech.busy = true;
  await sampler.pending();
  const attempts = env.db.select().from(transcripts).all();
  expect(attempts.filter((t) => t.excerptsAttemptedAt)).toHaveLength(4);
  expect(
    attempts.find((t) => t.jobId === jobs[4])?.excerptsAttemptedAt
  ).toBeNull();
  expect(
    attempts.find((t) => t.jobId === ungrouped)?.excerptsAttemptedAt
  ).toBeNull();
  speech.busy = false;
  const read: string[] = [];
  const restarted = excerptSampler(
    env.db,
    testConfig("http://localhost:1", {
      IDENTITY_SECRET: "identity-test-secret",
      IDENTITY_URL: `http://localhost:${speech.server.port}`,
    }),
    {
      ...audio,
      get: (key) => {
        read.push(key);
        return audio.get(key);
      },
    }
  );
  await restarted.pending();
  expect(read[0]).toBe(`blocks/test/${jobs[4]}.ogg`);
  expect(cutAt(jobs[4] ?? "")).toBeInstanceOf(Date);
});

test("two pending ticks never overlap a drain", async () => {
  job(conversation);
  job(conversation);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let reads = 0;
  const draining = excerptSampler(
    env.db,
    testConfig("http://localhost:1", {
      IDENTITY_SECRET: "identity-test-secret",
      IDENTITY_URL: `http://localhost:${speech.server.port}`,
    }),
    {
      ...audio,
      get: async (key) => {
        reads += 1;
        entered.resolve();
        await release.promise;
        return await audio.get(key);
      },
    }
  );
  const first = draining.pending();
  await entered.promise;
  await draining.pending();
  expect(reads).toBe(1);
  release.resolve();
  await first;
  expect(reads).toBe(2);
  expect(speech.ranges).toHaveLength(2);
});

test("recovery leaves rejected voices alone, while sampling an unanswered turn", async () => {
  const id = job([
    turn("speaker_0", 0, 5),
    turn("speaker_1", 5, 10),
    turn("speaker_2", 10, 15),
    turn("speaker_3", 15, 20),
  ]);
  for (const [speakerLabel, status, source] of [
    ["speaker_0", "unknown", "owner"],
    ["speaker_1", "media", "owner"],
    ["speaker_2", "stranger", "recognized"],
  ] as const) {
    env.db
      .insert(speakerAssignments)
      .values({ jobId: id, source, speakerLabel, status })
      .run();
  }
  await sampler.pending();
  expect(samplesOf(id).map((s) => s.turnIndex)).toEqual([3]);
  expect(speech.ranges).toEqual([[[15, 20]]]);
});

test("voice-a-polish-backpressure: a live identity call holds one slot while another job stays retryable", async () => {
  const first = job(conversation);
  const second = job(conversation);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const sample = excerptSampler(
    env.db,
    testConfig("http://localhost:1", {
      IDENTITY_SECRET: "identity-test-secret",
      IDENTITY_URL: `http://localhost:${speech.server.port}`,
    }),
    {
      ...audio,
      get: async (key) => {
        entered.resolve();
        await release.promise;
        return await audio.get(key);
      },
    }
  );
  const working = sample.job(first);
  await entered.promise;
  expect(await sample.job(second)).toBeNull();
  expect(cutAt(second)).toBeNull();
  release.resolve();
  await working;
  expect(await sample.job(second)).not.toBeNull();
  expect(speech.ranges).toHaveLength(2);
});

test("a wake can take the interactive speaker slot while a background sample waits", async () => {
  const first = job(conversation);
  const wake = job(conversation);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const sample = excerptSampler(
    env.db,
    testConfig("http://localhost:1", {
      IDENTITY_SECRET: "identity-test-secret",
      IDENTITY_URL: `http://localhost:${speech.server.port}`,
    }),
    {
      ...audio,
      get: async (key) => {
        if (key.includes(first)) {
          entered.resolve();
          await release.promise;
        }
        return await audio.get(key);
      },
    }
  );
  speech.rangePriorities.length = 0;
  const pending = sample.job(first);
  await entered.promise;
  try {
    expect(await sample.job(wake, true)).toBe(3);
    expect(samplesOf(wake).map((s) => s.turnIndex)).toEqual([0, 2, 3]);
    expect(speech.rangePriorities).toEqual(["interactive"]);
  } finally {
    release.resolve();
    await pending;
  }
  expect(speech.rangePriorities).toEqual(["interactive", "ordinary"]);
});

// Hey Life latency (21 Dec 2026): the wake's voices are embedded beside its MAI send, from its local words' turns.
const predictedOf = (turns: Turn[]) => ({
  languageCode: "en",
  languageProbability: 1,
  turns,
  words: [] as Word[],
});
const samplesBy = (jobId: string) =>
  samplesOf(jobId).map(
    ({ durationSeconds, embedding, speakerLabel, turnIndex }) => ({
      durationSeconds,
      embedding,
      speakerLabel,
      turnIndex,
    })
  );

test("a wake's voices embedded ahead of its transcript are kept as the sequential cut would keep them, with no second call", async () => {
  const sequential = job(conversation);
  expect(await sampler.job(sequential, true)).toBe(3);
  speech.ranges.length = 0;
  speech.rangePriorities.length = 0;

  const wake = job(conversation);
  // Before its transcript is stored: the speech service hears the ranges now, as his ask.
  await sampler.ahead(wake, predictedOf(conversation));
  expect(speech.ranges).toEqual([
    [
      [0, 5],
      [6, 36],
      [50, 55],
    ],
  ]);
  expect(speech.rangePriorities).toEqual(["interactive"]);
  expect(cutAt(wake)).toBeNull();
  // A requeued wake (MAI busy) is heard locally again: nothing is embedded twice.
  await sampler.ahead(wake, predictedOf(conversation));
  expect(speech.ranges).toHaveLength(1);
  expect(await sampler.job(wake, true)).toBe(3);
  expect(speech.ranges).toHaveLength(1);
  expect(samplesBy(wake)).toEqual(samplesBy(sequential));
  expect(aheadEvents()).toEqual([{ embedded: 0, job: wake, reused: 3 }]);
});

test("early embeddings are bounded so abandoned jobs leave nothing behind, and non-wake hybrid jobs use ordinary priority", async () => {
  const failed = job(conversation);
  await sampler.ahead(failed, predictedOf(conversation), false);
  expect(speech.rangePriorities.at(-1)).toBe("ordinary");
  for (let i = 0; i < 8; i += 1) {
    await sampler.ahead(job(conversation), predictedOf(conversation), true);
  }
  expect(speech.ranges).toHaveLength(9);
  // The oldest abandoned entry was evicted once the 8-entry cap was exceeded.
  expect(await sampler.job(failed, true)).toBe(3);
  expect(speech.ranges).toHaveLength(10);
});

const aheadEvents = () =>
  env.db
    .select()
    .from(events)
    .where(eq(events.name, "excerpts.ahead"))
    .all()
    .map((e) => e.fields);

test("a wake's stored turns that moved from its local ones are embedded again, only those", async () => {
  const wake = job(conversation);
  const local = conversation.map((t, i) => (i === 0 ? { ...t, end: 4.5 } : t));
  await sampler.ahead(wake, predictedOf(local));
  expect(await sampler.job(wake, true)).toBe(3);
  expect(speech.ranges).toEqual([
    [
      [0, 4.5],
      [6, 36],
      [50, 55],
    ],
    [[0, 5]],
  ]);
  expect(samplesOf(wake).map((s) => s.durationSeconds)).toEqual([5, 30, 5]);
  expect(aheadEvents()).toEqual([{ embedded: 1, job: wake, reused: 2 }]);
});

test("a quiet range keeps a wake's audio from identity ahead too", async () => {
  const wake = job(conversation);
  const [segment] = jobRow(wake).map?.segments ?? [];
  env.db
    .insert(quietRanges)
    .values({
      endedAt: new Date((segment?.[0] ?? 0) + 2000),
      id: crypto.randomUUID(),
      source: "com.apple.dictation",
      startedAt: new Date(segment?.[0] ?? 0),
    })
    .run();
  await sampler.ahead(wake, predictedOf(conversation));
  expect(speech.ranges).toEqual([]);
});

test("short 1.28 s wake turn is sampled via hey_life_wake, but an adjacent 1.28 s turn is not", async () => {
  const turns = [turn("speaker_0", 0.3, 1.58), turn("speaker_1", 1.8, 3.08)];
  const wakeJob = job(turns);
  const row = jobRow(wakeJob);
  if (row.sourceId === null) throw new Error("missing sourceId");
  const segStart = row.map?.segments[0]?.[0] ?? 0;
  env.db
    .insert(heyLifeWake)
    .values({
      askId: crypto.randomUUID(),
      sourceId: row.sourceId,
      wakeStart: new Date(segStart + 20),
    })
    .run();
  expect(await sampler.job(wakeJob, true)).toBe(1);
  expect(speech.ranges).toEqual([[[0.3, 1.58]]]);
  expect(samplesOf(wakeJob).map((s) => s.turnIndex)).toEqual([0]);
});

test("short wake turn starting inside a 400 ms separator or ending at the last segment boundary still keeps its 1 s floor", async () => {
  // Segment 0: [at, at + 1000] (prepared 0..1.0 s), 400 ms separator (1.0..1.4 s),
  // Segment 1: [at + 5000, at + 6400] (prepared 1.4..2.8 s).
  // Turn 0 starts at 1.2 s (inside separator) and ends at 2.8 s (exact end of last segment): 1.6 s -> wait: use 1.28 s!
  // Turn 0: [1.2, 2.48] (1.28 s, starts inside 400 ms separator).
  const sepJob = job([turn("speaker_0", 1.2, 2.48)]);
  const sepRow = jobRow(sepJob);
  if (sepRow.sourceId === null) throw new Error("missing sourceId");
  const at = sepRow.map?.segments[0]?.[0] ?? 0;
  mapJob(
    env.db,
    sepJob,
    [
      [at, at + 1000],
      [at + 5000, at + 6400],
    ],
    400
  );
  env.db
    .insert(heyLifeWake)
    .values({
      askId: crypto.randomUUID(),
      sourceId: sepRow.sourceId,
      wakeStart: new Date(at + 5050),
    })
    .run();
  expect(await sampler.job(sepJob, true)).toBe(1);
  expect(speech.ranges).toEqual([[[1.2, 2.48]]]);

  // Turn ending at the exact end of the last segment ([0.72, 2.0] in a 2.0 s map, 1.28 s).
  speech.ranges.length = 0;
  const endJob = job([turn("speaker_0", 0.72, 2)]);
  const endRow = jobRow(endJob);
  if (endRow.sourceId === null) throw new Error("missing sourceId");
  const endAt = endRow.map?.segments[0]?.[0] ?? 0;
  mapJob(env.db, endJob, [[endAt, endAt + 2000]], 400);
  env.db
    .insert(heyLifeWake)
    .values({
      askId: crypto.randomUUID(),
      sourceId: endRow.sourceId,
      wakeStart: new Date(endAt + 800),
    })
    .run();
  expect(await sampler.job(endJob, true)).toBe(1);
  expect(speech.ranges).toEqual([[[0.72, 2]]]);
});

test("multi-segment non-wake turn ending at Segment 0 boundary or in separator does not steal Segment 1 wake", async () => {
  // Segment 0: [at, at + 1300] (prepared 0..1.3 s), 400 ms separator (1.3..1.7 s),
  // Segment 1: [at + 5000, at + 6400] (prepared 1.7..3.1 s).
  const boundaryJob = job([
    turn("speaker_0", 0, 1.3),
    turn("speaker_1", 1.7, 2.98),
  ]);
  const boundaryRow = jobRow(boundaryJob);
  if (boundaryRow.sourceId === null) throw new Error("missing sourceId");
  const at = boundaryRow.map?.segments[0]?.[0] ?? 0;
  mapJob(
    env.db,
    boundaryJob,
    [
      [at, at + 1300],
      [at + 5000, at + 6400],
    ],
    400
  );
  env.db
    .insert(heyLifeWake)
    .values({
      askId: crypto.randomUUID(),
      sourceId: boundaryRow.sourceId,
      wakeStart: new Date(at + 5000),
    })
    .run();
  expect(await sampler.job(boundaryJob, true)).toBe(1);
  expect(speech.ranges).toEqual([[[1.7, 2.98]]]);
  expect(samplesOf(boundaryJob).map((s) => s.turnIndex)).toEqual([1]);

  // Turn 0 ends inside the 400 ms separator (1.5 s) before a clipped-onset wake in the cut-out gap (at + 4900).
  speech.ranges.length = 0;
  const sepEndJob = job([
    turn("speaker_0", 0.2, 1.5),
    turn("speaker_1", 1.7, 2.98),
  ]);
  const sepEndRow = jobRow(sepEndJob);
  if (sepEndRow.sourceId === null) throw new Error("missing sourceId");
  const sepAt = sepEndRow.map?.segments[0]?.[0] ?? 0;
  mapJob(
    env.db,
    sepEndJob,
    [
      [sepAt, sepAt + 1300],
      [sepAt + 5000, sepAt + 6400],
    ],
    400
  );
  env.db
    .insert(heyLifeWake)
    .values({
      askId: crypto.randomUUID(),
      sourceId: sepEndRow.sourceId,
      wakeStart: new Date(sepAt + 4900),
    })
    .run();
  expect(await sampler.job(sepEndJob, true)).toBe(1);
  expect(speech.ranges).toEqual([[[1.7, 2.98]]]);
  expect(samplesOf(sepEndJob).map((s) => s.turnIndex)).toEqual([1]);
});
