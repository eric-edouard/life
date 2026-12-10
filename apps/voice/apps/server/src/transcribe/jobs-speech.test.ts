// The job worker with the speech service (jobs.ts `hear`): what it keeps, what it routes to Scribe, and its failures.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { MIGRATIONS } from "@voice/db";
import { transcriptionJobs, transcripts } from "@voice/db/schema";
import { eq, sql } from "drizzle-orm";
import { setSwitches } from "../switches";
import { jobBench } from "./job-bench";

const {
  admitFragment,
  appWith,
  due,
  env,
  fake,
  inThaiZone,
  jobRow,
  said,
  speech,
  speechAudio,
  thaiAnswer,
  turn,
  uploads,
  withSpeech,
} = jobBench();

test("the speech service: English and French stay with it, other turns go to Scribe cut from the block, once", async () => {
  const app = appWith(withSpeech);
  setSwitches(env.db, { transcriber: "speech" });
  inThaiZone();
  // One Thai turn in English and French, Parakeet writing nothing in it: it goes alone, not the block.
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
  const form = uploads()[0]?.form;
  expect(form?.get("diarize")).toBe("false");
  expect(form?.get("webhook")).toBeNull();
  const job = jobRow(jobId);
  expect(job).toMatchObject({
    billableSeconds: 4.5,
    maybeBilled: false,
    state: "completed",
    transcriber: "speech",
  });
  const stored = env.db
    .select()
    .from(transcripts)
    .where(eq(transcripts.jobId, jobId))
    .get();
  // The cut starts with the first packet in [9.75, 14.25), at 9.76 s: Scribe's word at 0.5 s of it
  // is 10.26 s into the block, in the Thai turn.
  expect(
    stored?.parsed.words.map((w) => [w.text, w.start, w.speakerId])
  ).toEqual([
    ["Hello", 1, "speaker_0"],
    ["สวัสดี", 10.26, "speaker_1"],
    ["Salut", 15, "speaker_0"],
  ]);
  await app.s.worker.work();
  expect(uploads()).toHaveLength(1);
});

test("the speech service, credits used up: English and French still complete on the Mac", async () => {
  const app = appWith(withSpeech);
  setSwitches(env.db, { transcriber: "speech" });
  fake.respond = () =>
    Response.json({ character_count: 1000, character_limit: 1000 });
  await app.s.worker.checkCredits();
  speech.heard = {
    durationSeconds: 30,
    models: {},
    turns: [turn(0, 10, "0", "en"), turn(10, 30, "1", "fr")],
    words: [said(1, "Hello"), said(15, "Salut")],
  };
  const jobId = await admitFragment(app, speechAudio(30), 1);
  await app.s.worker.work();
  expect(uploads()).toHaveLength(0);
  expect(jobRow(jobId)).toMatchObject({
    state: "completed",
    transcriber: "speech",
  });
  // Nothing waits for the credits, so no conversation says it does.
  expect(app.s.worker.creditsOut()).toBe(false);
});

test("the speech service, credits used up: a block with Thai turns waits for them, and goes when they are back", async () => {
  const app = appWith(withSpeech);
  setSwitches(env.db, { transcriber: "speech" });
  inThaiZone();
  let used = 1000;
  fake.respond = (call) =>
    call.path.endsWith("/v1/user/subscription")
      ? Response.json({ character_count: used, character_limit: 1000 })
      : thaiAnswer();
  await app.s.worker.checkCredits();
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
  const jobId = await admitFragment(app, speechAudio(30), 1);
  await app.s.worker.work();
  expect(uploads()).toHaveLength(0);
  const held = jobRow(jobId);
  expect(held).toMatchObject({ maybeBilled: false, state: "queued" });
  expect(held.error).toContain("credits");
  await app.s.worker.work();
  expect(speech.blocks).toBe(1);
  // Not every conversation: only the one with this block says it waits for credits.
  expect(app.s.worker.creditsOut()).toBe(false);

  used = 100;
  await app.s.worker.tick();
  expect(uploads()).toHaveLength(1);
  // Released, it is heard again on the Mac before its turns go.
  expect(speech.blocks).toBe(2);
  expect(jobRow(jobId)).toMatchObject({ state: "completed" });
});

test("credits used up, the 24 Oct migration makes the blocks waiting for them due once: one the routing now keeps local completes on the Mac", async () => {
  const app = appWith(withSpeech);
  setSwitches(env.db, { transcriber: "speech" });
  fake.respond = (call) =>
    call.path.endsWith("/v1/user/subscription")
      ? Response.json({ character_count: 1000, character_limit: 1000 })
      : thaiAnswer();
  await app.s.worker.checkCredits();
  speech.heard = {
    durationSeconds: 30,
    models: {},
    turns: [turn(0, 10, "0", "en"), turn(10, 14, "1", "th")],
    words: [said(1, "Hello")],
  };
  const jobId = await admitFragment(app, speechAudio(30), 1);
  await app.s.worker.work();
  expect(jobRow(jobId).state).toBe("queued");
  await app.s.worker.work();
  expect(speech.blocks).toBe(1);
  // The migration, as the server runs it at its next start; heard again as French, the block completes.
  env.db.run(
    sql.raw(
      await Bun.file(
        join(MIGRATIONS, "20261024140119_rehear_credit_waits.sql")
      ).text()
    )
  );
  speech.heard = {
    durationSeconds: 30,
    models: {},
    turns: [turn(0, 10, "0", "en"), turn(10, 14, "1", "fr")],
    words: [said(1, "Hello"), said(11, "Salut")],
  };
  await app.s.worker.work();
  expect(speech.blocks).toBe(2);
  expect(uploads()).toHaveLength(0);
  expect(jobRow(jobId)).toMatchObject({
    state: "completed",
    transcriber: "speech",
  });
});

test("the speech service: a block with enough Thai goes to Scribe whole, as a Scribe job; busy, it waits", async () => {
  const app = appWith(withSpeech);
  setSwitches(env.db, { transcriber: "speech" });
  inThaiZone();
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
  due(jobId);
  await app.s.worker.work();
  expect(uploads()).toHaveLength(1);
  expect(uploads()[0]?.form?.get("diarize")).toBe("true");
  expect(jobRow(jobId)).toMatchObject({
    state: "submitted",
    transcriber: "scribe",
  });
});

test("the speech service: one cut off by a restart goes again, unless Scribe may have billed its turns", async () => {
  const app = appWith(withSpeech);
  const fresh = await admitFragment(app, speechAudio(10), 1);
  const billed = await admitFragment(app, speechAudio(10, 1), 100);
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
    .where(eq(transcriptionJobs.id, billed))
    .run();
  setSwitches(env.db, { transcription: false });
  await app.s.worker.tick();
  setSwitches(env.db, { transcription: true });
  expect(jobRow(fresh)).toMatchObject({ requestSentAt: null, state: "queued" });
  expect(jobRow(billed).state).toBe("failed");
  expect(uploads()).toHaveLength(0);
});

test("the speech service: a block it keeps failing goes to Scribe whole after its attempts; a moved job is never sent", async () => {
  const app = appWith(withSpeech);
  setSwitches(env.db, { transcriber: "speech" });
  inThaiZone();
  speech.failing = true;
  const jobId = await admitFragment(app, speechAudio(10), 1);
  for (const attempt of [1, 2]) {
    // biome-ignore lint/performance/noAwaitInLoops: one attempt after the other
    await app.s.worker.work();
    expect(jobRow(jobId)).toMatchObject({ attempts: attempt, state: "queued" });
    due(jobId);
  }
  await app.s.worker.work();
  expect(uploads()).toHaveLength(1);
  expect(jobRow(jobId)).toMatchObject({
    attempts: 2,
    state: "submitted",
    transcriber: "scribe",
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
  expect(uploads()).toHaveLength(1);
  expect(jobRow(moved)).toMatchObject({
    state: "queued",
    transcriber: "speech",
  });
});
