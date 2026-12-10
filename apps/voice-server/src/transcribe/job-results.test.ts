// What comes back for a sent job (job-results.ts): the send's answer, the webhook and reconcile.
import { expect, test } from "bun:test";
import { countRows } from "@voice/db";
import { transcripts, turns } from "@voice/db/schema";
import { sql } from "drizzle-orm";
import { jobBench } from "../test-support/job-bench";
import { providerTranscript, signature } from "../test-support/testing";

const {
  accept,
  admitFragment,
  appWith,
  audio,
  auth,
  completeByWebhook,
  deliver,
  due,
  env,
  fake,
  jobRow,
  keep,
  sentAudio,
  T0,
  uploads,
} = jobBench();

test("lost: a job ElevenLabs doesn't know 30 min after it was sent goes again, from the audio store", async () => {
  const app = appWith();
  const a = audio(60);
  const jobId = await admitFragment(app, a, 1);
  await app.s.worker.work();
  const recent = await admitFragment(app, audio(60), 100);
  await app.s.worker.work();
  env.db.run(
    sql`update transcription_jobs set request_sent_at = ${Date.now() - 3_600_000} where id = ${jobId}`
  );
  fake.respond = () => new Response("not found", { status: 404 });
  const settled = await app.s.worker.tick();
  expect(settled).toEqual({ checked: 2, completed: 0, failed: 0, retried: 1 });
  expect(settled).toMatchObject({ failed: 0 });
  expect(jobRow(jobId)).toMatchObject({
    attempts: 1,
    maybeBilled: false,
    providerRequestId: null,
    providerTranscriptionId: null,
    state: "queued",
  });
  expect(jobRow(recent).state).toBe("submitted");

  fake.respond = accept;
  due(jobId);
  await app.s.worker.work();
  expect(jobRow(jobId).state).toBe("submitted");
  expect(await sentAudio()).toEqual(a.data);
});

test("a stale reconcile moves nothing: the job went again while it fetched", async () => {
  const app = appWith();
  const jobId = await admitFragment(app, audio(60), 1);
  await app.s.worker.work();
  env.db.run(
    sql`update transcription_jobs set request_sent_at = ${Date.now() - 3_600_000} where id = ${jobId}`
  );
  // While this reconcile asks, a webhook settled it and the worker sent it again.
  fake.respond = (call) => {
    if (call.path.includes("/transcripts/")) {
      env.db.run(
        sql`update transcription_jobs set request_sent_at = ${Date.now()} where id = ${jobId}`
      );
      return new Response("not found", { status: 404 });
    }
    return accept();
  };
  expect(await app.s.worker.tick()).toMatchObject({ retried: 0 });
  expect(jobRow(jobId)).toMatchObject({
    attempts: 0,
    state: "submitted",
  });
});

test("reconcile fetches a submitted job by its transcription id; one cut off mid-send waits for its webhook, then fails, never sent again", async () => {
  const app = appWith();
  const done = await admitFragment(app, audio(60), 1);
  const severed = await admitFragment(app, audio(60), 100);
  await app.s.worker.work();
  const cutOff = (agoMs: number) =>
    env.db.run(
      sql`update transcription_jobs set provider_request_id = null, provider_transcription_id = null, request_sent_at = ${Date.now() - agoMs} where id = ${severed}`
    );
  cutOff(2 * 3_600_000);
  const { providerTranscriptionId } = jobRow(done);
  fake.respond = (call) =>
    call.path.endsWith(providerTranscriptionId ?? "")
      ? Response.json(providerTranscript)
      : accept();
  expect(await app.s.worker.tick()).toEqual({
    checked: 2,
    completed: 1,
    failed: 0,
    retried: 0,
  });
  expect(jobRow(done)).toMatchObject({ state: "completed" });
  expect(jobRow(done).completedAt).not.toBeNull();
  expect(jobRow(severed).state).toBe("submitted");

  cutOff(25 * 3_600_000);
  expect(await app.s.worker.tick()).toMatchObject({ failed: 1 });
  expect(jobRow(severed)).toMatchObject({
    attempts: 0,
    maybeBilled: true,
    state: "failed",
  });
  expect(uploads()).toHaveLength(2);
  // Its webhook after all: the transcript was bought, so it is kept.
  expect(await (await completeByWebhook(app, jobRow(severed))).json()).toEqual({
    result: "applied",
  });
  expect(jobRow(severed).state).toBe("completed");
});

test("a refusal fails the job at once; a 5xx may be billed: it waits for its webhook, never sent again", async () => {
  const app = appWith();
  fake.respond = () => new Response('{"detail":"bad"}', { status: 422 });
  const jobId = await admitFragment(app, audio(60), 1);
  await app.s.worker.work();
  due(jobId);
  await app.s.worker.work();
  expect(jobRow(jobId)).toMatchObject({ attempts: 0, state: "failed" });
  expect(uploads()).toHaveLength(1);
  // Its pages stay with it: a fragment on them is refused, never bought.
  expect(await keep(app, audio(60), 5)).toBe("held");

  fake.respond = () => new Response("upstream", { status: 503 });
  const maybe = await admitFragment(app, audio(60), 100);
  await app.s.worker.work();
  await app.s.worker.tick();
  expect(jobRow(maybe)).toMatchObject({
    attempts: 0,
    maybeBilled: true,
    state: "submitted",
  });
  expect(uploads()).toHaveLength(2);
  // Its failure webhook: it may have been billed, so it fails, never sent again.
  await deliver(app, {
    data: {
      error: "failed after all",
      webhook_metadata: uploads()[1]?.form?.get("webhook_metadata"),
    },
    type: "speech_to_text_transcription",
  });
  expect(jobRow(maybe)).toMatchObject({ state: "failed" });

  // Audio gone from the audio store fails its job.
  fake.respond = accept;
  const lost = await admitFragment(app, audio(60), 200);
  app.audio.objects.clear();
  await app.s.worker.work();
  expect(jobRow(lost)).toMatchObject({
    error: "its audio is not in the audio store",
    state: "failed",
  });
});

// Bun names it ConnectionRefused on macOS, ECONNREFUSED on Linux (30 Oct: Linux sent it to maybe billed).
const REFUSED = /ConnectionRefused|ECONNREFUSED/;
test("a refused connection never left: queued again, not an attempt, not maybe billed", async () => {
  const app = appWith({ ELEVENLABS_BASE_URL: "http://127.0.0.1:1" });
  const jobId = await admitFragment(app, audio(60), 1);
  await app.s.worker.work();
  const job = jobRow(jobId);
  expect(job).toMatchObject({
    attempts: 0,
    maybeBilled: false,
    state: "queued",
  });
  expect(job.error).toMatch(REFUSED);
});

test("audio the provider can't read is a gap: no words, not billed, never sent again", async () => {
  const app = appWith();
  fake.respond = () =>
    new Response(
      '{"detail":{"type":"validation_error","code":"invalid_audio","message":"File is corrupted"}}',
      { status: 400 }
    );
  const corrupt = audio(60);
  const jobId = await admitFragment(app, corrupt, 1);
  await app.s.worker.work();
  const job = jobRow(jobId);
  expect(job.state).toBe("completed");
  expect(job.error).toContain("invalid_audio");
  expect(job.billableSeconds).toBe(0);
  const transcript = await (
    await app.request(`/transcription-jobs/${job.id}/transcript`, {
      headers: auth,
    })
  ).json();
  expect(transcript.words).toEqual([]);
  expect(await admitFragment(app, corrupt, 1)).toBe(job.id);
  await app.s.worker.work();
  expect(uploads()).toHaveLength(1);
});

test("a transcript that completes on a block gets its turns in capture time at once", async () => {
  const app = appWith();
  const jobId = await admitFragment(app, audio(120), 1);
  await app.s.worker.work();
  expect(countRows(env.db, turns)).toBe(0);
  expect((await completeByWebhook(app, jobRow(jobId))).status).toBe(200);
  const rows = env.db.select().from(turns).orderBy(turns.turnIndex).all();
  expect(
    rows.map((r) => [r.speakerLabel, r.text, r.startAt.getTime()])
  ).toEqual([
    ["speaker_0", "Hello there.", T0],
    ["speaker_1", "Bonjour!", T0 + 1500],
  ]);
});

test("without a webhook, a send waits for its transcript, and the webhook route opens for no one", async () => {
  const app = appWith({ ELEVENLABS_WEBHOOK_SECRET: undefined });
  fake.respond = () => Response.json(providerTranscript);
  const jobId = await admitFragment(app, audio(120), 1);
  await app.s.worker.work();
  expect(uploads().at(-1)?.form?.get("webhook")).toBeNull();
  expect(jobRow(jobId).state).toBe("completed");
  expect(countRows(env.db, turns)).toBe(2);
  const body = JSON.stringify({ type: "speech_to_text_transcription" });
  const res = await app.request("/webhooks/elevenlabs", {
    body,
    headers: { "ElevenLabs-Signature": signature(body) },
    method: "POST",
  });
  expect(res.status).toBe(401);

  // A 5xx may have been billed: it waits, never sent again, though no webhook will come.
  fake.respond = () => new Response("upstream", { status: 503 });
  const maybe = await admitFragment(app, audio(60), 100);
  await app.s.worker.work();
  await app.s.worker.tick();
  expect(jobRow(maybe)).toMatchObject({
    maybeBilled: true,
    state: "submitted",
  });
  expect(uploads()).toHaveLength(2);
});

test("a webhook naming no job is recorded by its type and field names, never its content", async () => {
  const app = appWith();
  const answer = await deliver(app, {
    data: { secret: "words" },
    type: "voice_changed",
  });
  expect(await answer.json()).toEqual({ result: "ignored" });
  const [event] = env.db.all<{ fields: string }>(
    sql`select fields from events where name = 'elevenlabs.webhook' order by at desc limit 1`
  );
  expect(JSON.parse(event?.fields ?? "null")).toMatchObject({
    dataFields: "secret",
    result: "ignored",
    type: "voice_changed",
  });
  expect(JSON.stringify(event)).not.toContain("words");
});

test("webhook: verified, stored once, replay is a no-op, bad or stale signature rejected", async () => {
  const app = appWith();
  const jobId = await admitFragment(app, audio(), 1);
  await app.s.worker.work();
  const job = jobRow(jobId);
  const body = JSON.stringify({
    data: {
      request_id: job.providerRequestId,
      transcription: providerTranscript,
      webhook_metadata: JSON.stringify({ jobId: job.id }),
    },
    event_timestamp: 1,
    type: "speech_to_text_transcription",
  });
  const send = (sig: string) =>
    app.request("/webhooks/elevenlabs", {
      body,
      headers: { "ElevenLabs-Signature": sig },
      method: "POST",
    });

  expect((await send("t=1,v0=00")).status).toBe(401);
  const stale = Math.floor(Date.now() / 1000) - 31 * 60;
  expect((await send(signature(body, stale))).status).toBe(401);

  expect(await (await send(signature(body))).json()).toEqual({
    result: "applied",
  });
  expect(await (await send(signature(body))).json()).toEqual({
    result: "duplicate",
  });

  const transcript = await (
    await app.request(`/transcription-jobs/${job.id}/transcript`, {
      headers: auth,
    })
  ).json();
  expect(transcript.turns).toHaveLength(2);
  expect(countRows(env.db, transcripts)).toBe(1);
});

test("voice-migration-recovery-deleted-or-tested: a failure callback without its send timestamp cannot retry a current send", async () => {
  const app = appWith();
  const id = await admitFragment(app, audio(60), 1);
  await app.s.worker.work();
  const send = jobRow(id);
  const { applyWebhook } = await import("./job-results");
  expect(
    applyWebhook(
      env.db,
      JSON.stringify({
        data: {
          request_id: send.providerRequestId,
          status: "failed",
          webhook_metadata: { jobId: id },
        },
        type: "speech_to_text_transcription",
      }),
      () => Promise.resolve()
    )
  ).toMatchObject({ result: "stale" });
  expect(jobRow(id)).toMatchObject({ attempts: 0, state: "submitted" });
  expect(uploads()).toHaveLength(1);
});
