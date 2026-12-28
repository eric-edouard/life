// The job worker with the speech service (jobs.ts `hear`): what it keeps, what it routes to MAI,
// its failures, and authorized release of legacy unsent credit waits.
import { expect, onTestFinished, spyOn, test } from "bun:test";

import {
  events,
  sources,
  transcriptionJobs,
  transcripts,
  UNTIL_CREDITS,
} from "@voice/db/schema";
import type { JobMap } from "@voice/db/schema";
import { eq } from "drizzle-orm";

import { oggOpusSeconds } from "../cut/index";
import { feed } from "../reads/index";
import { coversWake, latestSeq } from "../store/index";
import { setSwitches } from "../store/switches";
import { jobBench } from "../test-support/job-bench";
import { withDictationPriority } from "./speech-service";
import { wakeClipOf } from "./transcript";

const {
  admitFragment,
  appWith,
  due,
  env,
  fake,
  jobRow,
  keep,
  SOURCE,
  T0,
  said,
  sentAudio,
  speech,
  speechAudio,
  thaiAnswer,
  turn,
  uploads,
  withHybrid,
  withSpeech,
} = jobBench();

test("hybrid mode: six local languages stay local, nonlocal turns >= 1 s go to MAI cut strictly without padding, once", async () => {
  const app = appWith(withHybrid);
  setSwitches(env.db, { transcriber: "hybrid" });
  speech.heard = {
    durationSeconds: 60,
    models: {},
    turns: [
      turn(0, 10, "0", "en"),
      turn(10, 14, "1", "th"),
      turn(14, 60, "0", "fr"),
    ],
    words: [said(1, "Hello"), said(15, "Salut")],
  };
  fake.respond = thaiAnswer;
  const jobId = await admitFragment(app, speechAudio(60), 1);
  await app.s.worker.work();

  expect(speech.blocks).toBe(1);
  expect(uploads()).toHaveLength(1);
  const job = jobRow(jobId);
  expect(job).toMatchObject({
    billableSeconds: 4,
    maybeBilled: false,
    state: "completed",
    transcriber: "speech-mai",
  });
  const stored = env.db
    .select()
    .from(transcripts)
    .where(eq(transcripts.jobId, jobId))
    .get();
  // Exact packet containment in [10, 14) starts at 10.0 s: MAI's word at 0.5 s is 10.5 s in block time.
  expect(
    stored?.parsed.words.map((w) => [w.text, w.start, w.speakerId])
  ).toEqual([
    ["Hello", 1, "speaker_0"],
    ["สวัสดี", 10.5, "speaker_1"],
    ["Salut", 15, "speaker_0"],
  ]);
  await app.s.worker.work();
  expect(uploads()).toHaveLength(1);
});

test("hybrid mode: majority nonlocal turns never promote to whole recording; local turns stay local", async () => {
  const app = appWith(withHybrid);
  setSwitches(env.db, { transcriber: "hybrid" });
  speech.busy = true;
  const jobId = await admitFragment(app, speechAudio(10), 1);
  await app.s.worker.work();
  expect(jobRow(jobId)).toMatchObject({
    attempts: 0,
    requestSentAt: null,
    state: "queued",
  });
  expect(uploads()).toHaveLength(0);

  speech.busy = false;
  speech.heard = {
    durationSeconds: 10,
    models: {},
    turns: [turn(0, 2, "0", "en"), turn(2, 10, "1", "th")],
    words: [said(1, "Hi")],
  };
  fake.respond = thaiAnswer;
  due(jobId);
  await app.s.worker.work();
  expect(uploads()).toHaveLength(1);
  expect(jobRow(jobId)).toMatchObject({
    state: "completed",
    transcriber: "speech-mai",
  });
  const stored = env.db
    .select()
    .from(transcripts)
    .where(eq(transcripts.jobId, jobId))
    .get();
  expect(stored?.parsed.words.map((w) => w.text)).toEqual(["Hi", "สวัสดี"]);
});

test("legacy unsent credit waits stay held without authorized cloud, and release only unsent rows under authorized cloud", async () => {
  const app = appWith(withHybrid);
  speech.heard = {
    durationSeconds: 30,
    models: {},
    turns: [
      turn(0, 10, "0", "en"),
      turn(10, 14, "1", "th"),
      turn(14, 30, "0", "fr"),
    ],
    words: [said(1, "Hello"), said(15, "Salut")],
  };
  fake.respond = thaiAnswer;
  const unsentWait = await admitFragment(app, speechAudio(30, 1), 1);
  const billedWait = await admitFragment(app, speechAudio(30, 2), 100);
  const sentWait = await admitFragment(app, speechAudio(30, 3), 200);
  env.db
    .update(transcriptionJobs)
    .set({
      error: "waiting for credits",
      nextAttemptAt: UNTIL_CREDITS,
      requestSentAt: null,
      state: "queued",
    })
    .run();
  env.db
    .update(transcriptionJobs)
    .set({ maybeBilled: true })
    .where(eq(transcriptionJobs.id, billedWait))
    .run();
  env.db
    .update(transcriptionJobs)
    .set({ requestSentAt: new Date(1000) })
    .where(eq(transcriptionJobs.id, sentWait))
    .run();

  // In default local mode, credit waits are NOT released.
  await app.s.worker.work();
  expect(jobRow(unsentWait).nextAttemptAt?.getTime()).toBe(
    UNTIL_CREDITS.getTime()
  );
  expect(uploads()).toHaveLength(0);

  // Under authorized cloud operation (hybrid + matching scope), ONLY the unsent wait is released.
  setSwitches(env.db, { transcriber: "hybrid" });
  await app.s.worker.work();
  expect(jobRow(unsentWait)).toMatchObject({
    state: "completed",
    transcriber: "speech-mai",
  });
  expect(jobRow(billedWait).nextAttemptAt?.getTime()).toBe(
    UNTIL_CREDITS.getTime()
  );
  expect(jobRow(sentWait).nextAttemptAt?.getTime()).toBe(
    UNTIL_CREDITS.getTime()
  );
  expect(uploads()).toHaveLength(1);
});

test("the speech service: one cut off by a restart goes again only if unbilled local speech; paid sends fail", async () => {
  const app = appWith(withHybrid);
  const fresh = await admitFragment(app, speechAudio(10), 1);
  const billedSpeech = await admitFragment(app, speechAudio(10, 1), 100);
  const cutOffMai = await admitFragment(app, speechAudio(10, 2), 200);
  const oldScribe = await admitFragment(app, speechAudio(10, 3), 300);
  const sent = Date.now() - 11 * 60_000;
  env.db
    .update(transcriptionJobs)
    .set({
      requestSentAt: new Date(sent),
      state: "submitted",
      transcriber: "speech",
    })
    .run();
  env.db
    .update(transcriptionJobs)
    .set({ maybeBilled: true })
    .where(eq(transcriptionJobs.id, billedSpeech))
    .run();
  env.db
    .update(transcriptionJobs)
    .set({ transcriber: "speech-mai" })
    .where(eq(transcriptionJobs.id, cutOffMai))
    .run();
  env.db
    .update(transcriptionJobs)
    .set({ requestSentAt: new Date(), transcriber: "scribe" })
    .where(eq(transcriptionJobs.id, oldScribe))
    .run();
  setSwitches(env.db, { transcription: false });
  await app.s.worker.tick();
  setSwitches(env.db, { transcription: true });
  expect(jobRow(fresh)).toMatchObject({ requestSentAt: null, state: "queued" });
  expect(jobRow(billedSpeech)).toMatchObject({
    maybeBilled: true,
    state: "failed",
  });
  expect(jobRow(cutOffMai)).toMatchObject({
    maybeBilled: true,
    state: "failed",
  });
  expect(jobRow(oldScribe)).toMatchObject({
    maybeBilled: true,
    state: "failed",
  });
  expect(uploads()).toHaveLength(0);
});

test("hybrid mode never falls back to MAI when the speech service fails repeatedly; a moved job is never sent", async () => {
  const app = appWith(withHybrid);
  setSwitches(env.db, { transcriber: "hybrid" });
  speech.failing = true;
  const jobId = await admitFragment(app, speechAudio(10), 1);
  for (const attempt of [1, 2]) {
    await app.s.worker.work();
    expect(jobRow(jobId)).toMatchObject({ attempts: attempt, state: "queued" });
    due(jobId);
  }
  await app.s.worker.work();
  expect(uploads()).toHaveLength(0);
  expect(jobRow(jobId)).toMatchObject({
    attempts: 3,
    state: "failed",
    transcriber: "speech",
  });

  // Moved back while the service heard it: nothing is bought.
  speech.failing = false;
  speech.heard = {
    durationSeconds: 10,
    models: {},
    turns: [turn(0, 10, "0", "th")],
    words: [],
  };
  const moved = await admitFragment(app, speechAudio(10, 2), 100);
  speech.meanwhile = () => {
    speech.meanwhile = () => undefined;
    env.db
      .update(transcriptionJobs)
      .set({
        nextAttemptAt: new Date(Date.now() + 60_000),
        requestSentAt: null,
        state: "queued",
      })
      .where(eq(transcriptionJobs.id, moved))
      .run();
  };
  await app.s.worker.work();
  expect(uploads()).toHaveLength(0);
  expect(jobRow(moved)).toMatchObject({
    state: "queued",
    transcriber: "speech",
  });
});

test("speech-service-down: a recording waits for a service nothing listens for, however long, and is heard once it is back", async () => {
  const gone = Bun.serve({ fetch: () => new Response(), port: 0 });
  const port = gone.port;
  await gone.stop(true);
  const down = appWith({
    ...withSpeech,
    IDENTITY_URL: `http://localhost:${port}`,
  });
  const jobId = await admitFragment(down, speechAudio(10), 1);
  for (let outage = 0; outage < 4; outage += 1) {
    await down.s.worker.work();
    expect(jobRow(jobId)).toMatchObject({ attempts: 0, state: "queued" });
    due(jobId);
  }
  await down.s.worker.stop();

  speech.heard = {
    durationSeconds: 10,
    models: {},
    turns: [turn(0, 10, "0", "en")],
    words: [said(1, "Hello")],
  };
  await appWith(withSpeech, down.audio).s.worker.work();
  expect(jobRow(jobId)).toMatchObject({ state: "completed" });
});

test("hybrid mode with no local speech helper never falls back to whole MAI", async () => {
  const app = appWith({ LIFE_CLOUD_SPEECH_SCOPE: "hybrid" });
  setSwitches(env.db, { transcriber: "hybrid" });
  const jobId = await admitFragment(app, speechAudio(10), 1);
  await app.s.worker.work();
  expect(uploads()).toHaveLength(0);
  expect(jobRow(jobId).state).toBe("queued");

  // And without LIFE_CLOUD_SPEECH_SCOPE, even local speech works locally without cloud.
  const localOnly = appWith(withSpeech, app.audio);
  speech.heard = {
    durationSeconds: 10,
    models: {},
    turns: [turn(0, 10, "0", "th")],
    words: [said(1, "local")],
  };
  await localOnly.s.worker.work();
  expect(uploads()).toHaveLength(0);
  expect(jobRow(jobId)).toMatchObject({
    billableSeconds: 0,
    state: "completed",
    transcriber: "speech",
  });
});

test("marked speech goes next without expanding cloud authority", async () => {
  const app = appWith(withSpeech);
  setSwitches(env.db, { heyLife: true });
  speech.priorities.length = 0;
  speech.heard = {
    durationSeconds: 5,
    models: {},
    turns: [turn(0, 5, "0", "en")],
    words: [said(1, "Hello")],
  };
  const first = await admitFragment(app, speechAudio(5), 1);
  const older = await admitFragment(app, speechAudio(5, 1), 11);
  env.db
    .update(transcriptionJobs)
    .set({ createdAt: new Date(1) })
    .where(eq(transcriptionJobs.id, first))
    .run();
  const at = T0 + 1_200_000;
  await keep(app, speechAudio(5, 2), 21, [[at, at + 5000]]);
  const { worker } = app.s;
  speech.meanwhile = () => {
    speech.meanwhile = () => undefined;
    const through = new Date(at + 7000);
    env.db
      .insert(sources)
      .values({ id: SOURCE, heardThrough: through, sentThrough: through })
      .onConflictDoUpdate({
        target: sources.id,
        set: { heardThrough: through, sentThrough: through },
      })
      .run();
    worker.markWake({ end: at + 700, sourceId: SOURCE, start: at + 100 });
    worker.poke();
  };
  const order: [number, boolean][] = [];
  let marked = "";
  // Only the wake's block goes to the voices before its transcript (excerpts.ts `ahead`).
  const heardAhead: string[] = [];
  worker.onWakeHeard((job) => {
    heardAhead.push(job.id);
  });
  worker.onCompleted((job, isWake) => {
    order.push([job.captureStart?.getTime() ?? 0, isWake]);
    if (isWake) {
      marked = job.id;
    }
    return Promise.resolve();
  });
  await worker.work();
  expect(order).toEqual([
    [T0, false],
    [at, true],
    [jobRow(older).captureStart?.getTime() ?? 0, false],
  ]);
  expect(speech.priorities).toEqual(["ordinary", "interactive", "ordinary"]);
  expect(heardAhead).toEqual([marked]);
  expect(uploads()).toHaveLength(0);
  // Its clip starts 100 ms in, at the greeting, and runs to the block's end.
  expect(
    env.db
      .select()
      .from(events)
      .where(eq(events.name, "wake.clip"))
      .all()
      .map((e) => e.fields)
  ).toEqual([
    {
      end: jobRow(marked).preparedDurationSeconds,
      job: marked,
      start: 0.1,
    },
  ]);
});

test("a wake's block is cut while a long send is still under way", async () => {
  const app = appWith(withSpeech);
  setSwitches(env.db, { heyLife: true });
  speech.heard = {
    durationSeconds: 5,
    models: {},
    turns: [turn(0, 5, "0", "en")],
    words: [said(1, "Hello")],
  };
  await admitFragment(app, speechAudio(5), 1);
  const at = T0 + 1_200_000;
  await keep(app, speechAudio(5, 2), 21, [[at, at + 5000]]);
  const { worker } = app.s;
  const markedJob = () =>
    env.db
      .select()
      .from(transcriptionJobs)
      .all()
      .find((j) => j.captureStart?.getTime() === at);
  let cutDuringSend = false;
  // The first send stays open until the marked block has its job, or 2 s pass.
  speech.meanwhile = async () => {
    speech.meanwhile = () => undefined;
    const through = new Date(at + 7000);
    env.db
      .insert(sources)
      .values({ id: SOURCE, heardThrough: through, sentThrough: through })
      .onConflictDoUpdate({
        target: sources.id,
        set: { heardThrough: through, sentThrough: through },
      })
      .run();
    worker.markWake({ end: at + 700, sourceId: SOURCE, start: at + 100 });
    worker.poke();
    for (let waited = 0; waited < 2000 && !markedJob(); waited += 20) {
      await Bun.sleep(20);
    }
    cutDuringSend = markedJob() !== undefined;
  };
  await worker.work();
  expect(cutDuringSend).toBe(true);
  expect(markedJob()?.state).toBe("completed");
});

// A background block at the speech service that answers only once `released`; the marked block (proved by
// the Mac, its mark posted meanwhile) beside it. What completes, in order, and each block's `X-Priority`.
async function wakeBesideBackground(duringDictation: boolean) {
  const app = appWith(withSpeech);
  setSwitches(env.db, { heyLife: true });
  speech.priorities.length = 0;
  speech.heard = {
    durationSeconds: 5,
    models: {},
    turns: [turn(0, 5, "0", "en")],
    words: [said(1, "Hello")],
  };
  await admitFragment(app, speechAudio(5), 1);
  const at = T0 + 1_200_000;
  await keep(app, speechAudio(5, 2), 21, [[at, at + 5000]]);
  const { worker } = app.s;
  const order: [number, boolean][] = [];
  let lease = Promise.resolve();
  // A dictation lease, if any, begins once the background block is at the service and lasts until the wake is heard.
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  worker.onCompleted((job, isWake) => {
    order.push([job.captureStart?.getTime() ?? 0, isWake]);
    if (isWake) {
      release();
    }
    return Promise.resolve();
  });
  speech.meanwhile = () => {
    speech.meanwhile = () => undefined;
    const through = new Date(at + 7000);
    env.db
      .insert(sources)
      .values({ heardThrough: through, id: SOURCE, sentThrough: through })
      .onConflictDoUpdate({
        set: { heardThrough: through, sentThrough: through },
        target: sources.id,
      })
      .run();
    worker.markWake({ end: at + 700, sourceId: SOURCE, start: at + 100 });
    if (duringDictation) {
      lease = withDictationPriority(() => released, 0);
    }
    worker.poke();
    // Bounded, so a wake that never came fails the expectations, not the test's timeout.
    return Promise.race([released, Bun.sleep(2000)]);
  };
  await worker.work();
  await lease;
  return { at, order };
}

test("a marked block overtakes a background block already at the speech service, at interactive priority", async () => {
  const { at, order } = await wakeBesideBackground(false);
  expect(order).toEqual([
    [at, true],
    [T0, false],
  ]);
  expect(speech.priorities).toEqual(["ordinary", "interactive"]);
  expect(uploads()).toHaveLength(0);
});

test("a dictation lease turns background blocks back, never the marked one: the service lets dictation go first", async () => {
  const { at, order } = await wakeBesideBackground(true);
  expect(order).toEqual([
    [at, true],
    [T0, false],
  ]);
  expect(speech.priorities).toEqual(["ordinary", "interactive"]);
});

test("a marked block keeps its interactive priority when a later mark replaces the one it was claimed on", async () => {
  const app = appWith(withSpeech);
  setSwitches(env.db, { heyLife: true });
  speech.priorities.length = 0;
  speech.heard = {
    durationSeconds: 5,
    models: {},
    turns: [turn(0, 5, "0", "en")],
    words: [said(1, "Hello")],
  };
  await admitFragment(app, speechAudio(5), 1);
  const { worker } = app.s;
  expect(
    worker.markWake({ end: T0 + 2600, sourceId: SOURCE, start: T0 + 2000 })
  ).toBe(true);
  // Claimed and launched as the wake's; a greeting elsewhere comes while its audio is read.
  const read = app.audio.get.bind(app.audio);
  app.audio.get = (key) => {
    worker.markWake({ end: T0 + 9e6, sourceId: "pendant-2", start: T0 + 9e6 });
    return read(key);
  };
  await worker.work();
  expect(speech.priorities).toEqual(["interactive"]);
});

// One source, two requests: the second "Hey Life" comes while the first one's block is still queued.
test("a second wake leaves the first one its own: both blocks go first, each with its own wake", async () => {
  const app = appWith(withSpeech);
  setSwitches(env.db, { heyLife: true });
  speech.priorities.length = 0;
  speech.heard = {
    durationSeconds: 5,
    models: {},
    turns: [turn(0, 5, "0", "en")],
    words: [said(1, "Hello")],
  };
  const { worker } = app.s;
  await admitFragment(app, speechAudio(5), 1);
  const first = await admitFragment(app, speechAudio(5, 1), 11);
  const second = await admitFragment(app, speechAudio(5, 2), 21);
  const startOf = (id: string) => jobRow(id).captureStart?.getTime() ?? 0;
  const mark = (id: string) => {
    const start = startOf(id) + 1000;
    worker.markWake({ end: start + 700, sourceId: SOURCE, start });
    return { end: start + 700, start };
  };
  const wakes = [mark(first), mark(second)];
  const done: [string, boolean][] = [];
  worker.onCompleted((job, isWake) => {
    done.push([job.id, isWake]);
    return Promise.resolve();
  });
  await worker.work();
  // The block of no wake comes after both, now or once the speech service has room.
  expect(done.slice(0, 2)).toEqual([
    [first, true],
    [second, true],
  ]);
  expect([first, second].map((id) => jobRow(id).settings.wake)).toEqual(wakes);
  // He speaks on after either one: both still take a speech end.
  for (const { start } of wakes) {
    expect(worker.markSpeechEnd(SOURCE, start, start + 9000)).toBe(true);
  }
});

test("an ask listens 120 s from its first wake, however late a wake joined it", () => {
  const app = appWith(withSpeech);
  setSwitches(env.db, { heyLife: true });
  const { worker } = app.s;
  const wake = (start: number, ask: string) =>
    worker.markWake({ ask, end: start + 700, sourceId: SOURCE, start });
  wake(T0, "one");
  wake(T0 + 60_000, "one");
  const end = (start: number, at: number) =>
    worker.markSpeechEnd(SOURCE, start, at);
  expect(end(T0 + 60_000, T0 + 120_000)).toBe(true);
  expect(end(T0 + 60_000, T0 + 120_001)).toBe(false);
  // A new ask starts its own.
  wake(T0 + 130_000, "two");
  expect(end(T0 + 130_000, T0 + 250_000)).toBe(true);
  expect(end(T0 + 130_000, T0 + 250_001)).toBe(false);
});

test("a speech end goes to the nearest wake, and a wake long done is forgotten at the next one", async () => {
  const app = appWith(withSpeech);
  setSwitches(env.db, { heyLife: true });
  speech.heard = {
    durationSeconds: 5,
    models: {},
    turns: [turn(0, 5, "0", "en")],
    words: [said(1, "Hello")],
  };
  const { worker } = app.s;
  const id = await admitFragment(app, speechAudio(5), 1);
  const start = (jobRow(id).captureStart?.getTime() ?? 0) + 1000;
  worker.markWake({ end: start + 700, sourceId: SOURCE, start });
  await worker.work();
  expect(worker.markSpeechEnd(SOURCE, start + 2, start + 3000)).toBe(true);
  // The recordings here are weeks old by the worker's clock.
  const later = start + 9e6;
  worker.markWake({ end: later + 700, sourceId: SOURCE, start: later });
  expect(worker.markSpeechEnd(SOURCE, start, start + 3000)).toBe(false);
  expect(worker.markSpeechEnd(SOURCE, later, later + 3000)).toBe(true);
});

test("a closed end reaches the feed, before or after the job is done, and no later end reopens it", async () => {
  const app = appWith(withSpeech);
  setSwitches(env.db, { heyLife: true });
  speech.heard = {
    durationSeconds: 5,
    models: {},
    turns: [turn(0, 5, "0", "en")],
    words: [said(1, "Hello")],
  };
  const { worker } = app.s;
  const ids = [
    await admitFragment(app, speechAudio(5), 1),
    await admitFragment(app, speechAudio(5, 1), 11),
  ];
  const [before, after] = ids.map((id) => {
    const start = (jobRow(id).captureStart?.getTime() ?? 0) + 1000;
    worker.markWake({ end: start + 700, sourceId: SOURCE, start });
    return { end: start + 700, start };
  });
  if (!before || !after) throw new Error("no wakes");
  const close = (start: number) =>
    worker.markSpeechEnd(SOURCE, start, start + 2000, { closed: true });
  expect(close(before.start)).toBe(true);
  await worker.work();
  const wakes = () => ids.map((id) => jobRow(id).settings.wake);
  const closedAt = (w: typeof before) => ({
    ...w,
    closed: true,
    speechEnd: w.start + 2000,
  });
  expect(wakes()).toEqual([closedAt(before), after]);

  const since = latestSeq(env.db);
  expect(close(after.start)).toBe(true);
  expect(worker.markSpeechEnd(SOURCE, after.start, after.start + 9000)).toBe(
    false
  );
  expect(wakes()).toEqual([closedAt(before), closedAt(after)]);
  expect(feed(env.db, since).jobs).toMatchObject([
    {
      id: ids[1],
      wakeRange: {
        closed: true,
        speechEnd: new Date(after.start + 2000).toISOString(),
      },
    },
  ]);
});

test("one block with two wakes of an ask: a close after either is the block's, and the other's quiet end keeps it", async () => {
  const app = appWith(withSpeech);
  setSwitches(env.db, { heyLife: true });
  speech.heard = {
    durationSeconds: 5,
    models: {},
    turns: [turn(0, 5, "0", "en")],
    words: [said(1, "Hello")],
  };
  const { worker } = app.s;
  const id = await admitFragment(app, speechAudio(5), 1);
  const start = (jobRow(id).captureStart?.getTime() ?? 0) + 500;
  const again = start + 2000;
  for (const at of [start, again]) {
    worker.markWake({ ask: "one", end: at + 700, sourceId: SOURCE, start: at });
  }
  worker.markSpeechEnd(SOURCE, again, again + 1500, { closed: true });
  await worker.work();
  const wake = {
    closed: true,
    end: start + 700,
    speechEnd: again + 1500,
    start,
  };
  expect(jobRow(id).settings.wake).toEqual(wake);
  worker.markSpeechEnd(SOURCE, start, start + 9000);
  expect(jobRow(id).settings.wake).toEqual(wake);
});

test("MAI busy on a routed turn: the wake's job goes again after 5 s once, then after the minute; others after the minute", async () => {
  const app = appWith(withHybrid);
  setSwitches(env.db, { heyLife: true, transcriber: "hybrid" });
  speech.heard = {
    durationSeconds: 5,
    models: {},
    turns: [turn(0, 5, "1", "th")],
    words: [said(1, "local")],
  };
  fake.respond = () => new Response("busy", { status: 429 });
  // Stamped together by the requeue, so no wall clock under load moves it.
  const retryIn = (id: string) => {
    const job = jobRow(id);
    return (
      (job.nextAttemptAt?.getTime() ?? 0) - (job.lastAttemptAt?.getTime() ?? 0)
    );
  };
  const timers = spyOn(globalThis, "setTimeout");
  onTestFinished(() => timers.mockRestore());
  const quickPokes = () =>
    timers.mock.calls.filter(([, ms]) => ms === 5050).length;

  const other = await admitFragment(app, speechAudio(5), 1);
  await app.s.worker.work();
  expect(jobRow(other).state).toBe("queued");
  expect(retryIn(other)).toBeGreaterThanOrEqual(60_000);
  expect(quickPokes()).toBe(0);

  const wake = await admitFragment(app, speechAudio(5, 1), 11);
  const at = jobRow(wake).captureStart?.getTime() ?? 0;
  app.s.worker.markWake({ end: at + 1700, sourceId: SOURCE, start: at + 1000 });
  await app.s.worker.work();
  expect(jobRow(wake).state).toBe("queued");
  expect(retryIn(wake)).toBeGreaterThanOrEqual(5000);
  expect(retryIn(wake)).toBeLessThan(6000);
  // The worker wakes itself just after it is due, not at the next poke.
  expect(quickPokes()).toBe(1);
  // Still busy on the second try: the minute, so a busy provider is not asked every 5 s.
  due(wake);
  await app.s.worker.work();
  expect(retryIn(wake)).toBeGreaterThanOrEqual(60_000);
  expect(quickPokes()).toBe(1);
});

// One 5 s block heard locally ("Before" at 1 s, "Local" at 3 s), marked 2 s in: its wake clip is [2, 5].
async function markedBlock(overrides: Record<string, string | undefined>) {
  const app = appWith(overrides);
  speech.heard = {
    durationSeconds: 5,
    models: {},
    turns: [turn(0, 5, "0", "en")],
    words: [said(1, "Before"), said(3, "Local")],
  };
  const jobId = await admitFragment(app, speechAudio(5), 1);
  expect(
    app.s.worker.markWake({
      end: T0 + 2600,
      sourceId: SOURCE,
      start: T0 + 2000,
    })
  ).toBe(true);
  await app.s.worker.work();
  const stored = env.db
    .select()
    .from(transcripts)
    .where(eq(transcripts.jobId, jobId))
    .get();
  return {
    job: jobRow(jobId),
    words: stored?.parsed.words.map((w) => [w.text, w.start]),
  };
}
const WAKE_GRANT = { ...withSpeech, LIFE_WAKE_CLIP_GRANTED: "1" };
const maiAsk = () =>
  Response.json({
    language: "eng",
    text: "Hey",
    usage: { cost: 0.0005, seconds: 3 },
    words: [{ end: 0.8, speaker: 0, start: 0.5, word: "Hey" }],
  });

test("Hey Life on MAI, granted: only the wake clip goes, and MAI's words replace the local ones there", async () => {
  setSwitches(env.db, { heyLife: true, heyLifeTranscriber: "mai" });
  fake.respond = maiAsk;
  const { job, words } = await markedBlock(WAKE_GRANT);
  expect(uploads()).toHaveLength(1);
  // The clip alone: from the greeting's 2 s to the block's 5 s, nothing before it.
  expect(oggOpusSeconds(sentAudio() ?? new Uint8Array())).toBe(3);
  expect(words).toEqual([
    ["Before", 1],
    ["Hey", 2.5],
  ]);
  expect(job).toMatchObject({
    state: "completed",
    transcriber: "speech-mai",
  });
});

// Hey Life latency (21 Dec 2026): his ask's voices were embedded only after MAI answered, 0.6 s spent in sequence.
test("the wake block's local turns go to the voices before MAI answers", async () => {
  setSwitches(env.db, { heyLife: true, heyLifeTranscriber: "mai" });
  const app = appWith(WAKE_GRANT);
  speech.heard = {
    durationSeconds: 5,
    models: {},
    turns: [turn(0, 5, "0", "en")],
    words: [said(1, "Before"), said(3, "Local")],
  };
  const heard: { job: string; turns: unknown }[] = [];
  app.s.worker.onWakeHeard((job, predicted) => {
    heard.push({ job: job.id, turns: predicted.turns });
  });
  let heardBeforeMai = false;
  fake.respond = () => {
    heardBeforeMai = heard.length === 1;
    return maiAsk();
  };
  const wake = await admitFragment(app, speechAudio(5), 1);
  app.s.worker.markWake({ end: T0 + 2600, sourceId: SOURCE, start: T0 + 2000 });
  await app.s.worker.work();
  expect(uploads()).toHaveLength(1);
  expect(heardBeforeMai).toBe(true);
  expect(heard).toEqual([
    {
      job: wake,
      turns: [
        { end: 3.3, speakerId: "speaker_0", start: 1, text: "Before Local" },
      ],
    },
  ]);
});

test.each([
  ["local choice", "local" as const, WAKE_GRANT],
  ["no host grant", "mai" as const, withSpeech],
])(
  "Hey Life with %s: nothing is sent and the local words stay",
  async (_, choice, overrides) => {
    setSwitches(env.db, { heyLife: true, heyLifeTranscriber: choice });
    fake.respond = maiAsk;
    const { job, words } = await markedBlock(overrides);
    expect(uploads()).toHaveLength(0);
    expect(words).toEqual([
      ["Before", 1],
      ["Local", 3],
    ]);
    expect(job).toMatchObject({ state: "completed", transcriber: "speech" });
  }
);

test.each([
  ["refused", 500],
  ["rate-limited", 429],
])(
  "Hey Life on MAI, %s: the clip keeps its local words and the job completes",
  async (_, status) => {
    setSwitches(env.db, { heyLife: true, heyLifeTranscriber: "mai" });
    fake.respond = () => new Response("no", { status });
    const { job, words } = await markedBlock(WAKE_GRANT);
    expect(uploads()).toHaveLength(1);
    expect(words).toEqual([
      ["Before", 1],
      ["Local", 3],
    ]);
    expect(job.state).toBe("completed");
    expect(
      env.db
        .select()
        .from(events)
        .where(eq(events.name, "wake.clip_local"))
        .all()
    ).toHaveLength(1);
  }
);

const wakeCoverJob = (
  map: JobMap,
  sourceId: string
): typeof transcriptionJobs.$inferSelect =>
  ({
    admittedAt: new Date(0),
    approvalId: null,
    attempts: 0,
    audioSha256: "a".repeat(64),
    audioTier: 0,
    billableSeconds: 0,
    captureEnd: null,
    captureStart: null,
    completedAt: null,
    createdAt: new Date(0),
    endedOnSilence: null,
    error: null,
    firstPage: null,
    id: "wake-cover-stub",
    lastAttemptAt: null,
    lastPage: null,
    map,
    maybeBilled: false,
    nextAttemptAt: null,
    objectKey: null,
    pages: null,
    preparedDurationSeconds: 4,
    providerRequestId: null,
    providerTranscriptionId: null,
    requestSentAt: null,
    settings: { keyterms: [], languageCode: null, numSpeakers: null },
    settingsHash: "stub",
    sourceId,
    state: "queued",
    transcriber: "speech",
    updatedAt: new Date(0),
  }) satisfies typeof transcriptionJobs.$inferSelect;

test("wakeClipOf and coversWake clamp 19ms pre-fragment starts and reject touching edges", () => {
  const map = {
    segments: [[10_000, 14_000]] as [number, number][],
    separatorMs: 0,
  };
  const job = { map, preparedDurationSeconds: 4, sourceId: SOURCE };
  const jobFull = wakeCoverJob(map, SOURCE);
  // 19ms pre-fragment start clamps to segment start (0 s), never earlier speech.
  const preMark = { end: 10_600, sourceId: SOURCE, start: 9981 };
  expect(coversWake(jobFull, preMark)).toBe(true);
  expect(wakeClipOf(job, preMark)).toStrictEqual({ end: 4, start: 0 });
  // Nonzero mark ending exactly when the segment starts must NOT authorize it.
  const touching = { end: 10_000, sourceId: SOURCE, start: 9500 };
  expect(coversWake(jobFull, touching)).toBe(false);
  expect(wakeClipOf(job, touching)).toBeNull();
  // Point mark inside the segment still matches.
  const point = { end: 11_000, sourceId: SOURCE, start: 11_000 };
  expect(coversWake(jobFull, point)).toBe(true);
  expect(wakeClipOf(job, point)).toStrictEqual({ end: 4, start: 1 });
});

test("Hey Life on MAI, MAI hears no words in the clip: its local words stay", async () => {
  setSwitches(env.db, { heyLife: true, heyLifeTranscriber: "mai" });
  fake.respond = () =>
    Response.json({
      language: "eng",
      text: "",
      usage: { cost: 0.0005, seconds: 3 },
      words: [],
    });
  const { job, words } = await markedBlock(WAKE_GRANT);
  expect(uploads()).toHaveLength(1);
  expect(words).toEqual([
    ["Before", 1],
    ["Local", 3],
  ]);
  expect(job.state).toBe("completed");
});

test("local mode skips VoxLingua107 (X-Languages: 0) while hybrid mode keeps it", async () => {
  const app = appWith(withHybrid);
  speech.heard = {
    durationSeconds: 10,
    models: {},
    turns: [turn(0, 10, "0", "en")],
    words: [said(1, "Hello")],
  };
  setSwitches(env.db, { transcriber: "local" });
  await admitFragment(app, speechAudio(10, 1), 1);
  await app.s.worker.work();
  setSwitches(env.db, { transcriber: "hybrid" });
  await admitFragment(app, speechAudio(10, 2), 20);
  await app.s.worker.work();
  expect(speech.languages).toEqual([false, true]);
});

test("hybrid mode overlaps speaker embedding and the next local block with MAI network wait", async () => {
  const app = appWith(withHybrid);
  setSwitches(env.db, { transcriber: "hybrid" });
  speech.heard = {
    durationSeconds: 10,
    models: {},
    turns: [turn(0, 4, "0", "en"), turn(4, 10, "1", "th")],
    words: [said(1, "Hello")],
  };
  let releaseMai!: () => void;
  const maiWaiting = new Promise<void>((resolve) => {
    releaseMai = resolve;
  });
  let blocksSeenBeforeMaiReturned = 0;
  let maiCalls = 0;
  fake.respond = async () => {
    maiCalls += 1;
    if (maiCalls === 1) {
      // Wait until the second block starts local /transcribe while this MAI call is still in flight.
      await maiWaiting;
    }
    return thaiAnswer();
  };
  speech.meanwhile = () => {
    if (speech.blocks === 2) {
      blocksSeenBeforeMaiReturned = speech.blocks;
      releaseMai();
    }
  };
  const aheadCalls: [string, boolean][] = [];
  app.s.worker.onWakeHeard((job, _predicted, isWake) => {
    aheadCalls.push([job.id, isWake]);
  });
  const first = await admitFragment(app, speechAudio(10, 1), 1);
  const second = await admitFragment(app, speechAudio(10, 2), 20);
  await app.s.worker.work();

  expect(blocksSeenBeforeMaiReturned).toBe(2);
  expect(aheadCalls).toEqual([
    [first, false],
    [second, false],
  ]);
  expect(jobRow(first).state).toBe("completed");
  expect(jobRow(second).state).toBe("completed");
});
