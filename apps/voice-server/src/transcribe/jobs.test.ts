import { describe, expect, it, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { sha256Hex } from "@life/server/src/core/hash";
import { countRows } from "@voice/db";
import {
  buttonPresses,
  conversations,
  events,
  macWatch,
  people,
  quietRanges,
  sources,
  transcriptionJobs,
  transcripts,
} from "@voice/db/schema";
import { eq, sql } from "drizzle-orm";

import { MAC_PROTOCOL, vouchedThrough } from "../mac/mac-socket";
import { idle } from "../mac/quiet-dictation";
import { latency, spread } from "../reads/latency";
import {
  claimDueJobs,
  claimDueJobsQuery,
  coversWake,
} from "../store/job-claim";
import { admit, bought, getJob } from "../store/jobs";
import { setSwitches } from "../store/switches";
import { blockKeyterms } from "../store/vocabulary";
import { jobBench } from "../test-support/job-bench";
import {
  macHello,
  providerTranscript,
  seedTranscript,
  testDb,
} from "../test-support/testing";
import { PARSER_VERSION } from "./mai";
import { priceAdmission } from "./mai-pricing";
import { wakeClipOf } from "./transcript";
import { rebuildTurns } from "./turns";

const {
  admitFragment,
  appWith,
  audio,
  auth,
  due,
  env,
  fake,
  jobRow,
  keep,
  okAnswer,
  SOURCE,
  T0,
  uploads,
  withMai,
} = jobBench();

test("owner token is required except for health", async () => {
  const app = appWith();
  const usage = "/switches";
  expect((await app.request(usage)).status).toBe(401);
  expect(
    (await app.request(usage, { headers: { Authorization: "Bearer nope" } }))
      .status
  ).toBe(401);
  expect((await app.request(usage, { headers: auth })).status).toBe(200);
  expect((await app.request("/health")).status).toBe(200);
});

test("page ranges round-trip, and admission never buys a page a job holds, failed or not", () => {
  const request = (pages: [number, number][]) => ({
    audioSha256: randomUUID(),
    endedOnSilence: true,
    map: {
      segments: [[T0, T0 + 1000]] as [number, number][],
      separatorMs: 400,
    },
    objectKey: "k",
    pages,
    preparedDurationSeconds: 1,
    settings: { keyterms: [], languageCode: null, numSpeakers: null },
    sourceId: SOURCE,
  });
  const first = admit(
    env.db,
    request([
      [1200, 1290],
      [1293, 1301],
    ]),
    [],
    priceAdmission
  );
  expect(jobRow(first.id).pages).toEqual([
    [1200, 1290],
    [1293, 1301],
  ]);

  // Overlapping by one page: refused.
  expect(() =>
    admit(env.db, request([[1301, 1310]]), [], priceAdmission)
  ).toThrow("held");
  // The gap between its ranges is free.
  expect(
    admit(env.db, request([[1291, 1292]]), [], priceAdmission).pages
  ).toEqual([[1291, 1292]]);
  // A failed job's pages stay its own: paid work happens once.
  env.db
    .update(transcriptionJobs)
    .set({ state: "failed" })
    .where(eq(transcriptionJobs.id, first.id))
    .run();
  expect(() =>
    admit(env.db, request([[1301, 1310]]), [], priceAdmission)
  ).toThrow("held");
});

test("block keyterms are the vocabulary then the people, and a new person never buys a block twice", async () => {
  const app = appWith();
  // The owner's list, whole each time: sent again, nothing changes.
  const words = (terms: string[]) =>
    app.request("/vocabulary", {
      body: JSON.stringify({ terms }),
      headers: { ...auth, "Content-Type": "application/json" },
      method: "PUT",
    });
  await words(["Oakridge", "Lifelog"]);
  for (const _ of [1, 2]) {
    expect(await (await words(["Lifelog"])).json()).toEqual({
      terms: ["Lifelog"],
    });
  }
  expect((await words(["<bad>"])).status).toBe(400);
  // Life's settings read the list back.
  expect(
    await (await app.request("/vocabulary", { headers: auth })).json()
  ).toEqual({ terms: ["Lifelog"] });
  expect(
    (await (await app.request("/changes", { headers: auth })).json()).vocabulary
  ).toEqual(["Lifelog"]);
  env.db
    .insert(people)
    .values([
      { aliases: ["Jojo", "Lifelog"], name: "Marie-Jo" },
      { name: "Nok" },
    ])
    .run();
  const a = audio(300);
  const jobId = await admitFragment(app, a, 1200);
  expect(jobRow(jobId).settings.keyterms).toEqual([
    "Lifelog",
    "Marie-Jo",
    "Jojo",
    "Nok",
  ]);
  // Sent again with new keyterms: the same fragment, and its job.
  env.db.insert(people).values({ name: "Théo" }).run();
  expect(await keep(app, a, 1200)).toMatchObject({ jobId });
  expect(countRows(env.db, transcriptionJobs)).toBe(1);

  // Never more than the provider takes.
  env.db
    .insert(people)
    .values(Array.from({ length: 120 }, (_, i) => ({ name: `Person ${i}` })))
    .run();
  expect(blockKeyterms(env.db)).toHaveLength(100);
});

test("a job past the Mac's watermark waits queued in the worker too, then goes once the Mac vouches", async () => {
  const app = appWith(withMai);
  setSwitches(env.db, { transcriber: "mai" });
  const jobId = await admitFragment(app, audio(60), 1);
  // The Mac is awake and heard, its watermark 30 s into the minute: an open dictation there isn't a
  // range yet.
  const open = { source: "claude", start: T0 + 31_000 };
  env.db
    .insert(macWatch)
    .values({ heardAt: new Date(T0 + 35_000), state: { ...idle, open } })
    .run();
  await app.s.worker.work();
  expect(uploads()).toHaveLength(0);
  expect(getJob(env.db, jobId)?.state).toBe("queued");
  env.db.update(macWatch).set({ heardAt: new Date(), state: idle }).run();
  await app.s.worker.work();
  expect(uploads()).toHaveLength(1);
  expect(jobRow(jobId)).toMatchObject({
    billableSeconds: 2,
    state: "completed",
    transcriber: "mai",
  });
});

test("a block's words group its source at once", async () => {
  const app = appWith(withMai);
  setSwitches(env.db, { transcriber: "mai" });
  const iso = (ms: number) => new Date(ms).toISOString();
  // The phone heard 5 minutes, no speech labelled: only the words make a conversation.
  const timeline = await app.request(`/sources/${SOURCE}/timeline`, {
    body: JSON.stringify({
      heardThrough: iso(T0 + 120_000),
      spans: [
        {
          audible: [[iso(T0), iso(T0 + 300_000)]],
          breaks: [],
          endAt: iso(T0 + 300_000),
          firstPage: 1,
          pauses: [],
          speech: [],
          startAt: iso(T0),
          unanalyzed: [],
        },
      ],
    }),
    headers: { ...auth, "Content-Type": "application/json" },
    method: "PUT",
  });
  expect(timeline.status).toBe(200);
  expect(countRows(env.db, conversations)).toBe(0);
  await admitFragment(app, audio(60), 1);
  await app.s.worker.work();
  const [conversation] = env.db.select().from(conversations).all();
  expect(conversation?.captureStartedAt.getTime()).toBe(T0);
});

test("a span placed again more than 1 s off under a job's pages is logged, its map left", async () => {
  const app = appWith();
  const jobId = await admitFragment(app, audio(60), 1);
  const put = (firstPage: number, at: number) =>
    app.request(`/sources/${SOURCE}/timeline`, {
      body: JSON.stringify({
        heardThrough: null,
        spans: [
          {
            audible: [],
            breaks: [],
            endAt: new Date(at + 60_000).toISOString(),
            firstPage,
            pauses: [],
            speech: [],
            startAt: new Date(at).toISOString(),
            unanalyzed: [],
          },
        ],
      }),
      headers: { ...auth, "Content-Type": "application/json" },
      method: "PUT",
    });
  // Page 1 is the job's, page 50 nobody's; 1 s off is within the clock's play.
  for (const [page, at] of [
    [1, T0],
    [50, T0],
    [1, T0 + 1000],
    [1, T0 + 6000],
    [50, T0 + 9000],
  ] as const) {
    expect((await put(page, at)).status).toBe(200);
  }
  const logged = env.db
    .select({ fields: events.fields })
    .from(events)
    .where(eq(events.name, "job.span_moved"))
    .all();
  expect(logged.map((e) => e.fields)).toEqual([{ jobId, ms: 5000 }]);
  expect(jobRow(jobId).map?.segments).toEqual([[T0, T0 + 60_000]]);
});

test("the worker keeps at most `mai.slots` jobs at MAI; a finished one makes room", async () => {
  const app = appWith({ ...withMai, MAI_SLOTS: "2" });
  setSwitches(env.db, { transcriber: "mai" });
  const ids: string[] = [];
  for (const page of [0, 100, 200]) {
    ids.push(await admitFragment(app, audio(60), page));
  }
  const releases: (() => void)[] = [];
  const started = Promise.withResolvers<void>();
  fake.respond = () =>
    new Promise<Response>((resolve) => {
      releases.push(() => resolve(okAnswer()));
      if (releases.length === 2) {
        started.resolve();
      }
    });
  const working = app.s.worker.work();
  try {
    await started.promise;
    expect(uploads()).toHaveLength(2);
    expect(jobRow(ids[2] ?? "").state).toBe("queued");

    // Settling the first frees a slot and starts the third.
    releases[0]?.();
    await until(() => uploads().length === 3);
    releases[1]?.();
    releases[2]?.();
    await working;
  } finally {
    for (const release of releases) {
      release();
    }
  }
  expect(uploads()).toHaveLength(3);
  expect(ids.map((id) => jobRow(id).state)).toEqual([
    "completed",
    "completed",
    "completed",
  ]);
});

test("429: the job stays queued, not an attempt, and goes once its next attempt is due", async () => {
  const app = appWith(withMai);
  setSwitches(env.db, { transcriber: "mai" });
  fake.respond = () => new Response("busy", { status: 429 });
  const jobId = await admitFragment(app, audio(60), 1);
  await app.s.worker.work();
  const waiting = jobRow(jobId);
  expect(waiting).toMatchObject({
    attempts: 0,
    maybeBilled: false,
    requestSentAt: null,
    state: "queued",
  });
  expect(waiting.nextAttemptAt?.getTime()).toBeGreaterThan(Date.now());
  await app.s.worker.work();
  expect(uploads()).toHaveLength(1);

  fake.respond = okAnswer;
  due(jobId);
  await app.s.worker.work();
  expect(jobRow(jobId)).toMatchObject({
    maybeBilled: false,
    state: "completed",
    transcriber: "mai",
  });
  expect(uploads()).toHaveLength(2);
});

test("transcription off: nothing is sent; jobs wait queued until turned back on", async () => {
  const app = appWith(withMai);
  setSwitches(env.db, { transcriber: "mai", transcription: false });
  const jobId = await admitFragment(app, audio(60), 1);
  await app.s.worker.work();
  expect(uploads()).toHaveLength(0);
  expect(jobRow(jobId).state).toBe("queued");

  setSwitches(env.db, { transcription: true });
  await app.s.worker.work();
  expect(uploads()).toHaveLength(1);
  expect(jobRow(jobId).state).toBe("completed");
});

test("the Mac's watermark cases", async () => {
  const { cases } = await Bun.file(
    `${import.meta.dir}/../../fixtures/mac-vouches.json`
  ).json();
  for (const c of cases) {
    expect([
      c.why,
      new Date(c.end) <= vouchedThrough(c.watch, new Date(c.now)),
    ]).toEqual([c.why, c.vouches]);
  }
});

// Polls a condition the Mac's socket reaches asynchronously.
const until = async (ok: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 300; i += 1) {
    if (await ok()) {
      return;
    }
    await Bun.sleep(10);
  }
  throw new Error("never happened");
};

test("dictation the Mac hasn't reported yet reaches the audio store, never MAI: its range withdraws the job, and the Mac's word sends the rest", async () => {
  const MacToken = "mac-test-token";
  const app = appWith({ ...withMai, MAC_TOKEN_HASH: sha256Hex(MacToken) });
  setSwitches(env.db, { transcriber: "mai" });
  const server = Bun.serve({
    fetch: app.fetch,
    port: 0,
    websocket: app.s.mac.websocket,
  });
  try {
    // The owner dictated 21 s into the first minute while open: the watermark holds at its start.
    const open = { source: "claude", start: T0 + 21_000 };
    env.db
      .insert(macWatch)
      .values({ heardAt: new Date(T0 + 25_000), state: { ...idle, open } })
      .run();

    // Two jobs made past the watermark wait in the audio store: the worker's gate holds them.
    const dictated = await admitFragment(app, audio(60), 1);
    const clean = await admitFragment(app, audio(60), 11);
    await app.s.worker.work();
    expect(uploads()).toHaveLength(0);
    expect(app.audio.objects.size).toBe(2);

    // Closing the dictation stores the range; hello frees the watermark and runs the worker.
    const BunSocket = WebSocket as unknown as new (
      url: string,
      options: Bun.WebSocketOptions
    ) => WebSocket;
    const ws = new BunSocket(
      `ws://localhost:${server.port}/quiet-ranges/socket?protocol=${MAC_PROTOCOL}`,
      { headers: { Authorization: `Bearer ${MacToken}` } }
    );
    await new Promise((resolve) => {
      ws.onopen = resolve;
    });
    const at = new Date(T0 + 29_000).toISOString();
    ws.send(JSON.stringify({ at, capturing: [], seq: 1, type: "mic" }));
    ws.send(macHello(["claude"], { lastSeq: 1 }));
    await until(() => countRows(env.db, quietRanges) === 1);
    await until(() => uploads().length === 1);
    await until(() => getJob(env.db, dictated) === undefined);
    await until(() => jobRow(clean).state === "completed");
    expect(uploads()).toHaveLength(1);
    expect(app.audio.objects.size).toBe(1);

    // The feed brings the range, then says the job went from page 1: the phone sends those pages
    // again without it.
    const feed = await (
      await app.request("/changes?since=0", { headers: auth })
    ).json();
    expect(feed.quietRanges).toHaveLength(1);
    const removed = { firstPage: 1, kind: "job", sourceId: SOURCE };
    expect(feed.removed).toContainEqual({ ...removed, ref: dictated });
    ws.close();
    await until(() => app.s.mac.live() === null);
  } finally {
    await server.stop(true);
  }
});

test("a fresh pendant has no cutover and can submit its first speech", async () => {
  const app = appWith(withMai);
  const blocks = await app.request(`/sources/${SOURCE}/blocks`, {
    headers: auth,
  });
  expect(await blocks.json()).toEqual({
    blocks: [],
    handedOver: false,
    sentThrough: null,
  });
  setSwitches(env.db, { transcriber: "mai" });
  expect(await admitFragment(app, audio(60), 1)).toBeTruthy();
});

test("handed over: old parts' pages and bought audio are never bought again", async () => {
  const app = appWith(withMai);
  setSwitches(env.db, { transcriber: "mai" });
  const [old] = env.db
    .insert(transcriptionJobs)
    .values({
      audioSha256: "old",
      billableSeconds: 1,
      // Bought before the handover (instants are milliseconds: not the same one).
      createdAt: new Date(Date.now() - 60_000),
      preparedDurationSeconds: 1,
      settings: { keyterms: [], languageCode: null, numSpeakers: null },
      settingsHash: "h",
      state: "completed",
    })
    .returning()
    .all();
  const blocks = async () =>
    await (
      await app.request(`/sources/${SOURCE}/blocks`, { headers: auth })
    ).json();
  expect((await blocks()).handedOver).toBe(false);
  // As the cutover left it: the old part holds its pages and the source is handed over.
  env.db
    .insert(sources)
    .values({ handedOverAt: new Date(), id: SOURCE })
    .onConflictDoUpdate({
      set: { handedOverAt: new Date() },
      target: sources.id,
    })
    .run();
  env.db
    .update(transcriptionJobs)
    .set({ pages: [[0, 9]], sourceId: SOURCE })
    .where(eq(transcriptionJobs.id, old?.id ?? ""))
    .run();
  expect(await blocks()).toEqual({
    blocks: [{ pages: [[0, 9]] }],
    handedOver: true,
    sentThrough: null,
  });
  // The phone's last word: a new install starts its cursor at the page holding it.
  const sent = new Date("2026-10-23T10:56:37.615Z");
  env.db
    .update(sources)
    .set({ sentThrough: sent })
    .where(eq(sources.id, SOURCE))
    .run();
  expect((await blocks()).sentThrough).toBe(sent.toISOString());

  // A fragment on an old part's pages is refused: nothing is bought twice.
  expect(await keep(app, audio(60), 0)).toBe("held");
  // Old audio on other pages that the old job bought (it kept no pages, or lost them to another
  // job): bought, so the cutter covers it.
  env.db
    .update(transcriptionJobs)
    .set({
      captureEnd: new Date(T0 + 1_300_000),
      captureStart: new Date(T0 + 1_150_000),
      map: { segments: [[T0 + 1_150_000, T0 + 1_300_000]], separatorMs: 400 },
    })
    .where(eq(transcriptionJobs.id, old?.id ?? ""))
    .run();
  const at = (from: number) => ({
    segments: [[from, from + 60_000]] as [number, number][],
    separatorMs: 400,
  });
  expect(bought(env.db, at(T0 + 1_200_000), SOURCE)).toBe(true);
  const later = Date.now() - 5 * 60_000;
  await admitFragment(app, audio(60), 60, at(later).segments);
  await app.s.worker.work();
  expect(uploads()).toHaveLength(1);
  // Since the handover the source's own jobs are their pages: a sent job's map placed by an older
  // clock model (it overlaps here by 30 s) covers nothing on other pages.
  expect(bought(env.db, at(later + 30_000), SOURCE)).toBe(false);
});

test("latency: median and 90th percentile from speech end to upload to words", async () => {
  const app = appWith(withMai);
  setSwitches(env.db, { transcriber: "mai" });
  await admitFragment(app, audio(60), 1);
  await app.s.worker.work();
  env.db.run(
    sql`update transcription_jobs set capture_end = created_at - 120000, completed_at = created_at + 40000`
  );
  expect(latency(env.db, new Date(Date.now() - 60_000))).toEqual({
    jobs: 1,
    transcriptionSeconds: { median: 40, p90: 40 },
    uploadSeconds: { median: 120, p90: 120 },
  });
  // Interpolated as Postgres' percentile_cont, rounded.
  expect(spread([1, 2, 3, 4])).toEqual({ median: 3, p90: 4 });
  expect(spread([0, 10])).toEqual({ median: 5, p90: 9 });
  expect(spread([])).toEqual({ median: null, p90: null });
});

test("a parser bump gives stored words their spacing from raw and leaves turns alone", () => {
  // Stored before the pause split: one turn where today's parser would make two.
  const spoken = [
    { end: 5.5, speakerId: "speaker_0", start: 0, text: "One two three" },
  ];
  const jobId = seedTranscript(env.db, spoken);
  env.db
    .update(transcripts)
    .set({ parserVersion: PARSER_VERSION - 1, raw: providerTranscript })
    .where(sql`job_id = ${jobId}`)
    .run();
  rebuildTurns(env.db, jobId);
  const row = env.db.query.transcripts
    .findFirst({
      where: (t, { eq: is }) => is(t.jobId, jobId),
    })
    .sync();
  expect(row?.parserVersion).toBe(PARSER_VERSION);
  expect(row?.parsed.turns).toEqual(spoken);
  expect(row?.parsed.words.map((w) => [w.spacing, w.text])).toEqual([
    ["", "Hello"],
    [" ", "there."],
    [" ", "Bonjour!"],
  ]);
});

test("voice-claim-unattempted-first: retried work yields to fresh work without releasing unready jobs", () => {
  const fixture = testDb();
  try {
    const older = seedTranscript(fixture.db, []);
    const fresh = seedTranscript(fixture.db, []);
    fixture.db
      .update(transcriptionJobs)
      .set({
        captureEnd: null,
        createdAt: new Date(1),
        lastAttemptAt: new Date(20),
        nextAttemptAt: null,
        objectKey: "fixture-audio",
        state: "queued",
      })
      .where(eq(transcriptionJobs.id, older))
      .run();
    fixture.db
      .update(transcriptionJobs)
      .set({
        captureEnd: null,
        createdAt: new Date(10),
        lastAttemptAt: null,
        nextAttemptAt: null,
        objectKey: "fixture-audio",
        state: "queued",
      })
      .where(eq(transcriptionJobs.id, fresh))
      .run();
    expect(
      claimDueJobs(fixture.db, new Date(100), new Date(100), 1).map((j) => j.id)
    ).toEqual([fresh]);
    fixture.db
      .update(transcriptionJobs)
      .set({ nextAttemptAt: new Date(200) })
      .where(eq(transcriptionJobs.id, fresh))
      .run();
    expect(
      claimDueJobs(fixture.db, new Date(100), new Date(100), 1).map((j) => j.id)
    ).toEqual([older]);
    expect(fixture.db.select().from(transcriptionJobs).all()).toHaveLength(2);
  } finally {
    fixture.drop();
  }
});

test("wake priority respects held audio, retry deadlines, source and trimmed silence", () => {
  const fixture = testDb();
  try {
    const id = seedTranscript(fixture.db, []);
    fixture.db
      .update(transcriptionJobs)
      .set({
        sourceId: SOURCE,
        captureStart: new Date(10),
        captureEnd: new Date(90),
        map: {
          segments: [
            [10, 30],
            [50, 90],
          ],
          separatorMs: 400,
        },
        objectKey: "fixture-audio",
        state: "queued",
        nextAttemptAt: new Date(95),
      })
      .where(eq(transcriptionJobs.id, id))
      .run();
    const claimAt = (now: number, through: number) =>
      claimDueJobs(fixture.db, new Date(now), new Date(through), 1, {
        end: 25,
        sourceId: SOURCE,
        start: 20,
      });
    expect(claimAt(94, 100)).toEqual([]);
    expect(claimAt(100, 89)).toEqual([]);
    const [job] = claimAt(100, 100);
    if (!job) {
      throw new Error("missing eligible job");
    }
    expect(coversWake(job, { end: 25, sourceId: SOURCE, start: 20 })).toBe(
      true
    );
    expect(coversWake(job, { end: 45, sourceId: SOURCE, start: 40 })).toBe(
      false
    );
    expect(coversWake(job, { end: 25, sourceId: "other", start: 20 })).toBe(
      false
    );
    // The clip starts at the greeting: the kept speech before it ([10, 30], then a 400 ms separator) is left out.
    expect(wakeClipOf(job, { end: 65, sourceId: SOURCE, start: 60 })).toEqual({
      end: job.preparedDurationSeconds,
      start: 0.43,
    });
    expect(
      wakeClipOf(job, { end: 45, sourceId: SOURCE, start: 40 })
    ).toBeNull();
    expect(
      wakeClipOf(job, { end: 65, sourceId: "other", start: 60 })
    ).toBeNull();
  } finally {
    fixture.drop();
  }
});

test("every job a pending press waits on is claimed first, past a backlog, even ended before the press; a press on another source changes nothing", () => {
  const fixture = testDb();
  try {
    const queued = (createdAt: number, start: number, sourceId = SOURCE) => {
      const id = seedTranscript(fixture.db, []);
      fixture.db
        .update(transcriptionJobs)
        .set({
          captureEnd: new Date(start + 50),
          captureStart: new Date(start),
          createdAt: new Date(createdAt),
          map: { segments: [[start, start + 50]], separatorMs: 400 },
          nextAttemptAt: null,
          objectKey: "fixture-audio",
          sourceId,
          state: "queued",
        })
        .where(eq(transcriptionJobs.id, id))
        .run();
      return id;
    };
    const backlog = queued(1, 100);
    // He spoke, paused, then pressed: both jobs end before the press, within its lookback.
    const earlier = queued(2, 100_000);
    const pressed = queued(3, 120_000);
    const press = (sourceId: string) =>
      fixture.db
        .insert(buttonPresses)
        .values({ id: randomUUID(), pressedAt: new Date(121_000), sourceId })
        .run();
    const claimed = (room: number) =>
      claimDueJobs(fixture.db, new Date(200_000), new Date(200_000), room).map(
        (j) => j.id
      );
    expect(claimed(1)).toEqual([backlog]);
    press("other-source");
    expect(claimed(1)).toEqual([backlog]);
    press(SOURCE);
    expect(claimed(1)).toEqual([earlier]);
    expect(claimed(3)).toEqual([earlier, pressed, backlog]);
  } finally {
    fixture.drop();
  }
});

const CLAIM_SCAN = /SCAN transcription_jobs|USE TEMP B-TREE/u;
const CLAIM_SORT = /USE TEMP B-TREE/u;
const CLAIM_TIME = 100;
const CLAIM_ROOM = 2;
describe("claim query plan", (): void => {
  it("voice-claim-uses-eligibility-index: production claim seeks queued jobs in claim order", (): void => {
    const fixture = testDb();
    const query = claimDueJobsQuery(
      fixture.db,
      new Date(CLAIM_TIME),
      new Date(CLAIM_TIME),
      CLAIM_ROOM
    ).toSQL();
    const readPlan = (): string => {
      const statement = fixture.db.$client.prepare<
        { detail: string },
        number[]
      >(`EXPLAIN QUERY PLAN ${query.sql}`);
      try {
        return statement
          .all(...query.params.map(Number))
          .map((r): string => r.detail)
          .join("\n");
      } finally {
        statement.finalize();
      }
    };
    try {
      expect(readPlan()).toContain("USING INDEX transcription_jobs_claim_due");
      expect(readPlan()).not.toMatch(CLAIM_SCAN);
      fixture.db.$client.run("drop index transcription_jobs_claim_due");
      expect(readPlan()).not.toContain(
        "USING INDEX transcription_jobs_claim_due"
      );
      expect(readPlan()).toMatch(CLAIM_SORT);
    } finally {
      fixture.drop();
    }
  });
});
