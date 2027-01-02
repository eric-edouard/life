// Paid sends through the job worker with one MAI slot: dictation beside the pendant's blocks,
// authorization rechecks (including LIFE_CLOUD_SPEECH_SCOPE ceiling), and slots freed on settlement.
import { describe, expect, it, setSystemTime, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";

import {
  events,
  processingSwitches,
  transcriptionJobs,
} from "@voice/db/schema";
import { and, eq, sql } from "drizzle-orm";

import { jobBench } from "../../test-support/job-bench";
import { memoryAudioStore } from "../store/audio/audio-store";
import { addQuietRange } from "../store/audio/quiet-ranges";
import { loadSwitches, setSwitches } from "../store/housekeeping/switches";
import { settleInterruptedSends } from "../store/jobs/job-lifecycle";
import { getJob } from "../store/jobs/jobs";

const {
  admitFragment,
  appWith,
  audio,
  due,
  env,
  fake,
  jobRow,
  okAnswer,
  said,
  speech,
  speechAudio,
  T0,
  thaiAnswer,
  turn,
  uploads,
  withHybrid,
  withMai,
  withSpeech,
} = jobBench();

const MIN = 60_000;
const oneSlotHybrid = { ...withHybrid, MAI_SLOTS: "1" };
const oneSlotMai = { ...withMai, MAI_SLOTS: "1" };
type App = ReturnType<typeof appWith>;

// Dictation's paid send: it holds its slot from its grant (`posted`) until `free()`.
function dictate(app: App, required?: "hybrid" | "mai") {
  const posted = Promise.withResolvers<void>();
  // Freed before its grant too, so a test's cleanup always frees it.
  const held = Promise.withResolvers<void>();
  const done = app.s.worker.paidSend(
    "dictation",
    { priority: "interactive", required, waitMs: 10 * MIN },
    () => null,
    () => {
      posted.resolve();
      return held.promise;
    }
  );
  return { done, free: () => held.resolve(), posted: posted.promise };
}
const within = (ms: number, what: Promise<unknown>) =>
  Promise.race([what.then(() => true), Bun.sleep(ms).then(() => false)]);
async function until(holds: () => boolean) {
  for (let i = 0; i < 200 && !holds(); i += 1) {
    await Bun.sleep(5);
  }
  return holds();
}
// A block's job is queued for its slot once the worker logs that it heard it: from that event on, the
// routed turns' send is in the line (nothing awaits between the two), however long the Mac took to get there.
const heardLogged = (jobId: string) =>
  until(
    () =>
      env.db
        .select({ id: events.id })
        .from(events)
        .where(
          and(
            eq(events.name, "speech.heard"),
            sql`${events.fields}->>'job' = ${jobId}`
          )
        )
        .limit(1)
        .get() !== undefined
  );
const THAI = {
  durationSeconds: 30,
  models: {},
  turns: [
    turn(0, 10, "0", "en"),
    turn(10, 14, "1", "th"),
    turn(14, 30, "0", "fr"),
  ],
  words: [said(1, "Hello"), said(15, "Salut")],
};

test("a block at the speech service holds no slot: dictation gets it at once", async () => {
  const app = appWith(oneSlotHybrid);
  setSwitches(env.db, { transcriber: "hybrid" });
  speech.heard = {
    durationSeconds: 10,
    models: {},
    turns: [turn(0, 10, "0", "en")],
    words: [said(1, "Hello")],
  };
  let dictation: ReturnType<typeof dictate> | undefined;
  speech.meanwhile = () => {
    dictation = dictate(app, "hybrid");
  };
  const jobId = await admitFragment(app, speechAudio(10), 1);
  await app.s.worker.work();
  expect(
    await within(
      500,
      dictation?.posted ?? Promise.reject(new Error("dictation did not start"))
    )
  ).toBe(true);
  dictation?.free();
  expect(jobRow(jobId).state).toBe("completed");
});

test.each([false, true])(
  "dictation takes the next slot before queued work, then work resumes (wake marked %s)",
  async (marked) => {
    const app = appWith(oneSlotMai);
    setSwitches(env.db, { transcriber: "mai" });
    const firstRelease = Promise.withResolvers<void>();
    const firstStarted = Promise.withResolvers<void>();
    let callCount = 0;
    fake.respond = async () => {
      callCount += 1;
      if (callCount === 1) {
        firstStarted.resolve();
        await firstRelease.promise;
      }
      return okAnswer();
    };
    await admitFragment(app, audio(60), 1);
    const working = app.s.worker.work();
    let dictation: ReturnType<typeof dictate> | undefined;
    try {
      await firstStarted.promise;
      const older = await admitFragment(app, audio(60), 100);
      const job = jobRow(older);
      const start = job.captureStart?.getTime() ?? 0;
      setSwitches(env.db, { heyLife: marked });
      expect(
        app.s.worker.markWake({
          end: start + 600,
          sourceId: job.sourceId ?? "",
          start,
        })
      ).toBe(marked);
      dictation = dictate(app, "mai");
      expect(jobRow(older).state).toBe("queued");

      firstRelease.resolve();
      expect(await within(500, dictation.posted)).toBe(true);
      expect(jobRow(older).state).toBe("queued");
      expect(uploads()).toHaveLength(1);

      // No call to the worker: the freed slot sends what is queued.
      dictation.free();
      expect(await until(() => uploads().length === 2)).toBe(true);
      await working;
      expect(jobRow(older).state).toBe("completed");
    } finally {
      firstRelease.resolve();
      dictation?.free();
    }
  }
);

test("a routed excerpt holds the slot until its words are stored, then dictation waiting for it gets it by itself", async () => {
  const app = appWith(oneSlotHybrid);
  setSwitches(env.db, { transcriber: "hybrid" });
  speech.heard = THAI;
  let dictation: ReturnType<typeof dictate> | undefined;
  fake.respond = () => {
    dictation = dictate(app, "hybrid");
    return thaiAnswer();
  };
  const jobId = await admitFragment(app, speechAudio(30), 1);
  try {
    await app.s.worker.work();
    expect(jobRow(jobId)).toMatchObject({
      state: "completed",
      transcriber: "speech-mai",
    });
    expect(
      await within(
        500,
        dictation?.posted ??
          Promise.reject(new Error("dictation did not start"))
      )
    ).toBe(true);
  } finally {
    dictation?.free();
  }
});

test("the POST starts its clock after waiting for a slot", async () => {
  const app = appWith(oneSlotHybrid);
  setSwitches(env.db, { transcriber: "hybrid" });
  speech.heard = THAI;
  fake.respond = thaiAnswer;
  const start = Date.now();
  const dictation = dictate(app, "hybrid");
  await dictation.posted;
  const jobId = await admitFragment(app, speechAudio(30), 1);
  const working = app.s.worker.work();
  try {
    expect(await until(() => speech.blocks === 1)).toBe(true);
    expect(await heardLogged(jobId)).toBe(true);
    setSystemTime(start + 5 * MIN);
  } finally {
    dictation.free();
  }
  try {
    await working;
    const sent = jobRow(jobId);
    expect(sent).toMatchObject({
      state: "completed",
      transcriber: "speech-mai",
    });
    expect(sent.requestSentAt?.getTime()).toBeGreaterThanOrEqual(
      start + 5 * MIN
    );
  } finally {
    setSystemTime();
  }
});

test("a block's wait for a slot is what is left of its time since its claim, its audio's read included", async () => {
  const audioStore = memoryAudioStore();
  const slow = {
    ...audioStore,
    get: (key: string) => {
      // The read takes 9.5 of the block's 10 minutes.
      setSystemTime(Date.now() + 9.5 * MIN);
      return audioStore.get(key);
    },
  };
  const app = appWith(oneSlotHybrid, slow);
  setSwitches(env.db, { transcriber: "hybrid" });
  speech.heard = THAI;
  const dictation = dictate(app, "hybrid");
  await dictation.posted;
  const jobId = await admitFragment(app, speechAudio(30), 1);
  try {
    expect(await within(2000, app.s.worker.work())).toBe(true);
    expect(jobRow(jobId)).toMatchObject({ attempts: 0, state: "queued" });
    expect(uploads()).toHaveLength(0);
  } finally {
    setSystemTime();
    dictation.free();
  }
});

test("a MAI job is checked once its audio is read: transcription switched off meanwhile, nothing is sent", async () => {
  const audioStore = memoryAudioStore();
  const reading = {
    ...audioStore,
    get: (key: string) => {
      setSwitches(env.db, { transcription: false });
      return audioStore.get(key);
    },
  };
  const app = appWith(oneSlotMai, reading);
  setSwitches(env.db, { transcriber: "mai" });
  const jobId = await admitFragment(app, audio(60), 1);
  await app.s.worker.work();
  setSwitches(env.db, { transcription: true });
  expect(uploads()).toHaveLength(0);
  expect(jobRow(jobId)).toMatchObject({ requestSentAt: null, state: "queued" });
});

test("a block cut off while MAI may have billed it holds the slot until reconcile fails it, and is never sent again", async () => {
  const app = appWith(oneSlotMai);
  setSwitches(env.db, { transcriber: "mai" });
  const billed = await admitFragment(app, speechAudio(10), 1);
  env.db
    .update(transcriptionJobs)
    .set({
      maybeBilled: true,
      requestSentAt: new Date(Date.now() - 11 * MIN),
      state: "submitted",
      transcriber: "speech-mai",
    })
    .where(eq(transcriptionJobs.id, billed))
    .run();
  const waiting = await admitFragment(app, audio(60), 100);
  await app.s.worker.work();
  expect(jobRow(waiting).state).toBe("queued");
  expect(uploads()).toHaveLength(0);

  await app.s.worker.tick();
  expect(jobRow(billed)).toMatchObject({ maybeBilled: true, state: "failed" });
  expect(jobRow(waiting).state).toBe("completed");
  expect(uploads()).toHaveLength(1);
});

test("startup recovery fails interrupted paid sends (mai, speech-mai, old scribe) without replay and requeues unbilled speech", async () => {
  const app = appWith(withMai);
  const oldScribe = await admitFragment(app, audio(10), 1);
  const oldMai = await admitFragment(app, audio(10), 100);
  const oldRouted = await admitFragment(app, audio(10), 200);
  const localSpeech = await admitFragment(app, audio(10), 300);
  for (const [id, transcriber, maybeBilled] of [
    [oldScribe, "scribe", false],
    [oldMai, "mai", true],
    [oldRouted, "speech-mai", true],
    [localSpeech, "speech", false],
  ] as const) {
    env.db
      .update(transcriptionJobs)
      .set({
        maybeBilled,
        requestSentAt: new Date(),
        state: "submitted",
        transcriber,
      })
      .where(eq(transcriptionJobs.id, id))
      .run();
  }
  expect(settleInterruptedSends(env.db)).toEqual({ failed: 3, requeued: 1 });
  expect(jobRow(oldScribe)).toMatchObject({
    maybeBilled: true,
    state: "failed",
  });
  expect(jobRow(oldMai)).toMatchObject({ maybeBilled: true, state: "failed" });
  expect(jobRow(oldRouted)).toMatchObject({
    maybeBilled: true,
    state: "failed",
  });
  expect(jobRow(localSpeech)).toMatchObject({
    maybeBilled: false,
    requestSentAt: null,
    state: "queued",
  });

  // Even under authorized `mai` mode, none of the failed paid sends replay.
  setSwitches(env.db, { transcriber: "mai" });
  await app.s.worker.work();
  expect(uploads()).toHaveLength(1);
  expect(jobRow(localSpeech).state).toBe("completed");
});

const quietStart = 11_000;
const quietEnd = 13_000;

const watchPreparation = (
  jobId: string
): Disposable & { changed: () => boolean } => {
  let hasChanged = false;
  const prepare = spyOn(Blob.prototype, "arrayBuffer").mockImplementation(
    async function readPayload(this: Blob) {
      const data = await new Response(this).arrayBuffer();
      if (!hasChanged && jobRow(jobId).maybeBilled) {
        hasChanged = true;
        addQuietRange(env.db, {
          endedAt: new Date(T0 + quietEnd).toISOString(),
          id: randomUUID(),
          source: "playback",
          startedAt: new Date(T0 + quietStart).toISOString(),
        });
      }
      return data;
    }
  );
  return {
    changed: () => hasChanged,
    [Symbol.dispose](): void {
      prepare.mockRestore();
    },
  };
};

describe("mai-final-privacy", () => {
  it.each(["mai", "hybrid"] as const)(
    "%s stops before upload after a quiet range during payload preparation",
    async (mode) => {
      const app = appWith(mode === "mai" ? oneSlotMai : oneSlotHybrid);
      setSwitches(env.db, { transcriber: mode });
      speech.heard = THAI;
      const jobId = await admitFragment(
        app,
        speechAudio(THAI.durationSeconds),
        1
      );
      using preparation = watchPreparation(jobId);
      await app.s.worker.work();
      expect(preparation.changed()).toBe(true);
      expect(uploads()).toHaveLength(0);
      expect(jobRow(jobId)).toMatchObject({
        maybeBilled: false,
        state: "queued",
      });
      expect(jobRow(jobId).requestSentAt).toBeNull();
    }
  );
});

test("a quiet range that comes while a block's audio is read keeps it from the speech service", async () => {
  const audioStore = memoryAudioStore();
  const reading = {
    ...audioStore,
    get: (key: string) => {
      addQuietRange(env.db, {
        endedAt: new Date(T0 + 5000).toISOString(),
        id: randomUUID(),
        source: "playback",
        startedAt: new Date(T0).toISOString(),
      });
      return audioStore.get(key);
    },
  };
  const app = appWith(oneSlotHybrid, reading);
  setSwitches(env.db, { transcriber: "hybrid" });
  const jobId = await admitFragment(app, speechAudio(10), 1);
  await app.s.worker.work();
  expect(speech.blocks).toBe(0);
  expect(jobRow(jobId)).toMatchObject({ attempts: 0, state: "queued" });
  // Due again, the claim withdraws it, unsent.
  due(jobId);
  await app.s.worker.work();
  expect(speech.blocks).toBe(0);
  expect(getJob(env.db, jobId)).toBeUndefined();
});

test("the transcriber switched from mai to local while audio is read: it stays local, never sent to MAI", async () => {
  const audioStore = memoryAudioStore();
  const reading = {
    ...audioStore,
    get: (key: string) => {
      setSwitches(env.db, { transcriber: "local" });
      return audioStore.get(key);
    },
  };
  const app = appWith({ ...withSpeech, ...oneSlotMai }, reading);
  setSwitches(env.db, { transcriber: "mai" });
  speech.heard = {
    durationSeconds: 10,
    models: {},
    turns: [turn(0, 10, "0", "en")],
    words: [said(1, "Hello")],
  };
  const jobId = await admitFragment(app, speechAudio(10), 1);
  await app.s.worker.work();
  expect(uploads()).toHaveLength(0);
  expect(speech.blocks).toBe(1);
  expect(jobRow(jobId)).toMatchObject({
    state: "completed",
    transcriber: "speech",
  });
});

test("cloud speech scope ceiling: mismatched scope blocks cloud even with key set", async () => {
  speech.heard = THAI;
  fake.respond = thaiAnswer;

  // Stale DB `mai` at startup with new `hybrid` grant -> never sends whole or routed to MAI.
  const staleMaiApp = appWith({
    ...withSpeech,
    LIFE_CLOUD_SPEECH_SCOPE: "hybrid",
  });
  setSwitches(env.db, { transcriber: "mai" });
  const j1 = await admitFragment(staleMaiApp, speechAudio(30, 1), 1);
  await staleMaiApp.s.worker.work();
  expect(uploads()).toHaveLength(0);
  expect(jobRow(j1)).toMatchObject({
    billableSeconds: 0,
    state: "completed",
    transcriber: "speech",
  });
  expect(
    await staleMaiApp.s.worker.paidSend(
      "stale-mai",
      { priority: "ordinary", waitMs: 0 },
      () => null,
      () => Promise.resolve("sent")
    )
  ).toEqual({ unsent: "cloud speech scope does not match transcriber" });

  // Reverse: DB `hybrid` with host `mai` grant -> never sends to MAI.
  const reverseApp = appWith({ ...withSpeech, LIFE_CLOUD_SPEECH_SCOPE: "mai" });
  setSwitches(env.db, { transcriber: "hybrid" });
  const j2 = await admitFragment(reverseApp, speechAudio(30, 2), 100);
  await reverseApp.s.worker.work();
  expect(uploads()).toHaveLength(0);
  expect(jobRow(j2)).toMatchObject({
    billableSeconds: 0,
    state: "completed",
    transcriber: "speech",
  });
});

test("cloud speech scope ceiling: absent scope or legacy db switches grant nothing", async () => {
  const noScopeApp = appWith({});
  setSwitches(env.db, { transcriber: "mai" });
  const j3 = await admitFragment(noScopeApp, audio(60), 200);
  await noScopeApp.s.worker.work();
  expect(uploads()).toHaveLength(0);
  expect(jobRow(j3).state).toBe("queued");
  expect(
    await noScopeApp.s.worker.paidSend(
      "no-scope",
      { priority: "ordinary", waitMs: 0 },
      () => null,
      () => Promise.resolve("sent")
    )
  ).toEqual({ unsent: "cloud speech scope is not granted" });

  // Legacy DB `scribe` or `speech` rows grant nothing even with a host ceiling + key.
  const checkLegacy = async (legacy: "scribe" | "speech") => {
    env.db
      .insert(processingSwitches)
      .values({
        ai: false,
        id: 1,
        openAppAfterMinutes: 15,
        transcriber: "local",
        transcription: true,
      })
      .onConflictDoNothing()
      .run();
    env.db.$client.run(
      `update processing_switches set transcriber = '${legacy}' where id = 1`
    );
    expect(loadSwitches(env.db).transcriber).toBe("local");
    const legacyApp = appWith(withMai);
    expect(
      await legacyApp.s.worker.paidSend(
        `legacy-${legacy}`,
        { priority: "ordinary", waitMs: 0 },
        () => null,
        () => Promise.resolve("sent")
      )
    ).toEqual({ unsent: "transcriber is local: audio stays on the Mac" });
  };
  await checkLegacy("scribe");
  await checkLegacy("speech");
});

test("a speech service that only recognizes voices leaves a local job queued, unattempted", async () => {
  const recognizing = appWith({ ...withHybrid, IDENTITY_TRANSCRIPTION: "off" });
  setSwitches(env.db, { transcriber: "local" });
  speech.failing = true;
  const jobId = await admitFragment(recognizing, speechAudio(10), 1);
  for (let i = 0; i < 4; i += 1) {
    await recognizing.s.worker.work();
  }
  expect(jobRow(jobId)).toMatchObject({ attempts: 0, state: "queued" });
  expect(uploads()).toHaveLength(0);
});

test("local mode never falls back to MAI when the speech service fails repeatedly", async () => {
  const app = appWith(withHybrid);
  setSwitches(env.db, { transcriber: "local" });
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
  const failedEvents = env.db.$client
    .query<{ fields: string }, []>(
      "select fields from events where name = 'speech.local_failed'"
    )
    .all();
  expect(failedEvents).toHaveLength(1);
  expect(JSON.parse(failedEvents[0]?.fields ?? "{}")).toMatchObject({
    error: "identity_unavailable",
    job: jobId,
  });

  // Final dispatch boundary: paidSend also refuses to send to MAI in local mode.
  let posted = false;
  const refused = await app.s.worker.paidSend(
    "local-guard",
    { priority: "ordinary", waitMs: 0 },
    () => null,
    () => {
      posted = true;
      return Promise.resolve("sent");
    }
  );
  expect(posted).toBe(false);
  expect(refused).toEqual({
    unsent: "transcriber is local: audio stays on the Mac",
  });
});
