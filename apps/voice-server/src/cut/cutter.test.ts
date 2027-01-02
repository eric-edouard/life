import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { sha256Hex } from "@life/server/src/core/hash";
import {
  conversations,
  events,
  quietRanges,
  sources,
  speechFragments,
  transcriptionJobs,
} from "@voice/db/schema";
import type { PageRanges } from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import {
  CUTTER_AUTH as auth,
  CUTTER_SOURCE as SOURCE,
  createCutterHarness,
  fragmentDir as dir,
  fragmentFixture as fixture,
  lastEndOf as lastEnd,
  pieceA as a,
  pieceB as b,
  pieceC as c,
} from "../../test-support/cutter-harness";
import type { FragmentPiece as Piece } from "../../test-support/cutter-harness";
import { quietIn, touchesQuiet } from "../store/audio/quiet-ranges";
import { admit, QUIET_RANGES_FROM } from "../store/jobs/jobs";
import { priceAdmission } from "../transcribe/mai-pricing";
import { joinOggOpus, oggOpusSeconds } from "./audio";
import { cut } from "./cutter";

const ErrorBody = z.object({ error: z.string() });
const FeedRemoved = z.looseObject({ removed: z.array(z.unknown()) });

const h = createCutterHarness();
const {
  appWith,
  fragments,
  heard,
  held,
  jobs,
  putFragment,
  report,
  sentAudio,
  stored,
  uploads,
} = h;
let env: ReturnType<typeof h.env.db extends never ? never : () => typeof h.env>;
beforeAll(() => {
  h.init();
  env = h.env;
});
afterAll(() => {
  h.drop();
});
beforeEach(() => {
  h.reset();
});

test("fragments close into one job: joined exactly, the map's starts from packets, the fragments' audio gone", async () => {
  const app = appWith();
  for (const piece of [a, b, c]) {
    expect((await putFragment(app, piece)).status).toBe(200);
  }
  await app.s.worker.work();
  expect(jobs()).toHaveLength(0);
  expect(app.audio.objects.size).toBe(3);

  // The phone saw 50 s of quiet after c: the block closes, joined and sent.
  expect((await report(app, lastEnd(c) + 50_000)).status).toBe(200);
  await app.s.worker.work();
  const made = jobs();
  expect(made).toHaveLength(1);
  const job = made[0];
  if (job === undefined) {
    throw new Error("expected one job");
  }
  const {
    endedOnSilence,
    id,
    map,
    objectKey,
    pages,
    preparedDurationSeconds,
    state,
  } = job;
  expect({
    endedOnSilence,
    map,
    pages,
    preparedDurationSeconds,
    state,
  }).toEqual({
    endedOnSilence: true,
    map: {
      segments: [a, b, c].flatMap((p) => p.map.segments),
      separatorMs: 400,
      starts: fixture.joined.starts,
    },
    pages: [[1, 30]],
    preparedDurationSeconds: fixture.joined.seconds,
    state: "completed",
  });
  // The joined file is the fixture's, stored as a block's, and it is what MAI got.
  const joined = await Bun.file(new URL("joined.ogg", dir)).bytes();
  expect(joinOggOpus([a, b, c])).toMatchObject({ audio: joined });
  expect(objectKey).toStartWith(`blocks/${SOURCE}/1-`);
  expect(stored(app)).toEqual([objectKey]);
  expect(await sentAudio()).toEqual(joined);
  expect(fragments().map((f) => [f.jobId, f.objectKey])).toEqual([
    [id, null],
    [id, null],
    [id, null],
  ]);
});

test("paid once: a page is in one fragment and one job", async () => {
  const app = appWith();
  await putFragment(app, a);
  const { writes } = app.audio;

  // A fragment over a job's pages (a failed one's too), or another fragment's, is refused: nothing
  // kept.
  env.db
    .insert(transcriptionJobs)
    .values({
      audioSha256: randomUUID(),
      billableSeconds: 1,
      pages: [[31, 40]],
      preparedDurationSeconds: 1,
      settings: { keyterms: [], languageCode: null, numSpeakers: null },
      settingsHash: randomUUID(),
      sourceId: SOURCE,
      state: "failed",
    })
    .returning()
    .all();
  for (const pages of [[[35, 40]], [[8, 12]]] as [number, number][][]) {
    const answer = await putFragment(app, c, pages);
    expect(answer.status).toBe(409);
    expect(ErrorBody.parse(await answer.json()).error).toBe("held");
  }
  expect(app.audio.writes).toBe(writes);
  // What the server holds, jobs and open fragments: the phone renders around it.
  expect(await held(app)).toEqual([[[31, 40]], [[1, 10]]]);
  // A audio store that fails keeps nothing.
  app.audio.down = true;
  expect((await putFragment(app, b)).status).toBe(503);
  app.audio.down = false;
  expect(fragments()).toHaveLength(1);

  // Two cuts at once make one job.
  await putFragment(app, b);
  await putFragment(app, c);
  await report(app, lastEnd(c) + 50_000);
  await Promise.all([
    cut(env.db, app.audio, Date.now(), priceAdmission),
    cut(env.db, app.audio, Date.now(), priceAdmission),
  ]);
  const made = jobs().filter((j) => j.map?.starts);
  expect(made).toHaveLength(1);
  const owners = new Set(fragments().map((f) => f.jobId));
  expect([...owners]).toEqual([made[0]?.id ?? ""]);
});

// No two of these pages' ranges share a page.
const disjoint = (all: [number, number][]) =>
  all
    .toSorted(([x], [y]) => x - y)
    .every(
      ([, last], i, sorted) =>
        last < (sorted[i + 1]?.[0] ?? Number.POSITIVE_INFINITY)
    );

test("concurrent admissions never double-book a page", async () => {
  const app = appWith();
  // Fragments over overlapping pages, uploaded at once: the look and the insert are one
  // transaction, so one of each overlapping set is kept and the others are refused.
  const wanted: [number, number][][] = [
    [[1, 10]],
    [[5, 14]],
    [[10, 12]],
    [[8, 20]],
    [[30, 40]],
  ];
  const answers = await Promise.all(
    wanted.map(async (pages) => await putFragment(app, a, pages))
  );
  const statuses = answers.map((r) => r.status);
  expect(statuses.every((s) => s === 200 || s === 409)).toBe(true);
  expect(statuses.filter((s) => s === 409).length).toBeGreaterThan(0);
  const kept = fragments();
  expect(kept).toHaveLength(statuses.filter((s) => s === 200).length);
  expect(kept.some((f) => f.pages[0]?.[0] === 30)).toBe(true);
  expect(disjoint(kept.flatMap((f) => f.pages))).toBe(true);

  // Jobs over overlapping pages, admitted at once, and one over a kept fragment's pages: at most
  // one holds each page, the others are refused.
  const admitted = await Promise.allSettled(
    (
      [
        [[50, 60]],
        [[55, 65]],
        [[60, 70]],
        [[71, 80]],
        [[35, 36]],
      ] satisfies PageRanges[]
    ).map(async (pages: PageRanges) => {
      await Bun.sleep(0);
      return admit(
        env.db,
        {
          audioSha256: randomUUID(),
          endedOnSilence: true,
          map: a.map,
          objectKey: "k",
          pages,
          preparedDurationSeconds: 1,
          settings: { keyterms: [], languageCode: null, numSpeakers: null },
          sourceId: SOURCE,
        },
        [],
        priceAdmission
      );
    })
  );
  const refused = admitted.filter((r) => r.status === "rejected");
  expect(refused.length).toBeGreaterThanOrEqual(2);
  for (const r of refused) {
    expect(String(r.reason)).toContain("held");
  }
  const made = jobs();
  expect(made).toHaveLength(admitted.length - refused.length);
  expect(made.some((j) => j.pages?.[0]?.[0] === 71)).toBe(true);
  expect(
    disjoint([
      ...made.flatMap((j) => j.pages ?? []),
      ...kept.flatMap((f) => f.pages),
    ])
  ).toBe(true);
});

test("a fragment's duration is measured from its Ogg Opus audio, not trusted from the phone", async () => {
  const app = appWith();
  const seconds = oggOpusSeconds(a.audio) ?? 0;
  const notOgg = { ...a, audio: new Uint8Array(64) };
  for (const [piece, declared] of [
    [a, seconds + 2],
    [notOgg, 1],
  ] as const) {
    const refused = await putFragment(app, piece, piece.pages, declared);
    expect([
      refused.status,
      ErrorBody.parse(await refused.json()).error,
    ]).toEqual([400, "invalid_audio"]);
  }
  // A rounding difference is tolerated.
  expect((await putFragment(app, a, a.pages, seconds + 0.4)).status).toBe(200);
});

test("audio from before the Mac's quiet ranges is covered: kept without audio, its pages held, never cut", async () => {
  const app = appWith();
  const old = {
    ...a,
    map: {
      ...a.map,
      segments: a.map.segments.map(([from, to]): [number, number] => [
        from - lastEnd(a) + QUIET_RANGES_FROM - 60_000,
        to - lastEnd(a) + QUIET_RANGES_FROM - 60_000,
      ]),
    },
  };
  expect((await putFragment(app, old)).status).toBe(200);
  await report(app, lastEnd(c) + 50_000);
  await app.s.worker.work();
  expect(jobs()).toHaveLength(0);
  expect(stored(app)).toEqual([]);
  expect(fragments().map((f) => [f.jobId, f.objectKey])).toEqual([
    [null, null],
  ]);
  expect((await putFragment(app, a, [[5, 6]])).status).toBe(409);
});

test("a fragment bought while its block was open is covered alone; the others become one job", async () => {
  const app = appWith();
  // d: a's audio as one 2.9 s stretch 10 s after c, pages 31 to 40, in the same block.
  const d: Piece = {
    ...a,
    map: {
      ...a.map,
      segments: [[lastEnd(c) + 10_000, lastEnd(c) + 12_900]],
    },
    pages: [[31, 40]],
  };
  for (const piece of [a, b, c, d]) {
    await putFragment(app, piece);
  }
  await app.s.worker.work.idle();
  // Meanwhile another job, over d's audio only, went to MAI.
  const [elsewhere] = env.db
    .insert(transcriptionJobs)
    .values({
      audioSha256: randomUUID(),
      billableSeconds: 1,
      captureEnd: new Date(lastEnd(d)),
      captureStart: new Date(d.map.segments[0]?.[0] ?? 0),
      map: d.map,
      preparedDurationSeconds: 1,
      settings: { keyterms: [], languageCode: null, numSpeakers: null },
      settingsHash: randomUUID(),
      sourceId: SOURCE,
      state: "submitted",
    })
    .returning()
    .all();
  heard(lastEnd(d) + 50_000);
  await cut(env.db, app.audio, Date.now(), priceAdmission);
  const made = jobs().filter((j) => j.id !== elsewhere?.id);
  expect(made.map((j) => [j.pages, j.map?.starts])).toEqual([
    [[[1, 30]], fixture.joined.starts],
  ]);
  const dRow = fragments().find((f) => f.pages[0]?.[0] === 31);
  expect([dRow?.jobId, dRow?.objectKey]).toEqual([null, null]);
  expect(stored(app)).toEqual([made[0]?.objectKey]);
});

test("a block that fails is recorded, the next one still closes, and its third failure withdraws it", async () => {
  const app = appWith();
  await putFragment(app, c);
  await app.s.worker.work.idle();
  // A fragment whose audio no longer reads as Ogg, a minute before c.
  const shift = (at: number) => at - 60_000;
  env.db
    .insert(speechFragments)
    .values({
      ...a,
      audioSha256: randomUUID(),
      captureEnd: new Date(shift(lastEnd(c))),
      captureStart: new Date(shift(lastEnd(c)) - 1000),
      map: {
        segments: [[shift(lastEnd(c)) - 1000, shift(lastEnd(c))]],
        separatorMs: 400,
      },
      objectKey: "fragments/broken.ogg",
      pages: [[1, 10]],
      sourceId: SOURCE,
    })
    .run();
  await app.audio.put("fragments/broken.ogg", new Uint8Array(64));
  heard(lastEnd(c) + 50_000);
  await cut(env.db, app.audio, Date.now(), priceAdmission);
  expect(jobs().map((j) => j.pages)).toEqual([[[21, 30]]]);
  const failed = env.db
    .select()
    .from(events)
    .where(eq(events.name, "block.failed"))
    .all();
  expect(failed).toHaveLength(1);
  // Tried on each run; the third failure withdraws it, and the phone sends its pages again.
  await cut(env.db, app.audio, Date.now(), priceAdmission);
  await cut(env.db, app.audio, Date.now(), priceAdmission);
  expect(fragments().map((f) => f.pages)).toEqual([[[21, 30]]]);
  const feed = FeedRemoved.parse(
    await (await app.request("/changes?since=0", { headers: auth })).json()
  );
  expect(feed.removed).toContainEqual(
    expect.objectContaining({ firstPage: 1, kind: "job" })
  );
});

test("a fragment a quiet range touches is withdrawn, never sent, and the rest goes", async () => {
  const app = appWith();
  for (const piece of [a, b, c]) {
    await putFragment(app, piece);
  }
  await app.s.worker.work.idle();
  heard(lastEnd(c) + 50_000);

  // The owner dictated inside b.
  const [from = 0] = b.map.segments[0] ?? [];
  env.db
    .insert(quietRanges)
    .values({
      endedAt: new Date(from + 500),
      id: randomUUID(),
      source: "com.apple.dictation",
      startedAt: new Date(from + 100),
    })
    .run();
  const bId = fragments().find((f) => f.pages[0]?.[0] === 11)?.id;
  await app.s.worker.work();
  const [job, ...more] = jobs();
  expect(more).toHaveLength(0);
  expect(job?.pages).toEqual([
    [1, 10],
    [21, 30],
  ]);
  expect(await sentAudio()).toEqual(joinOggOpus([a, c])?.audio);
  expect(uploads()).toHaveLength(1);
  expect(fragments().map((f) => f.id)).not.toContain(bId);
  expect(stored(app)).toEqual([job?.objectKey]);
  const feed = FeedRemoved.parse(
    await (await app.request("/changes?since=0", { headers: auth })).json()
  );
  // Removed with its first page: the phone sends its pages again with no memory of its id.
  const removed = { firstPage: 11, kind: "job", ref: bId, sourceId: SOURCE };
  expect(feed.removed).toContainEqual(removed);
  // Its pages are free again: the phone sends them without the range.
  expect(await held(app)).toEqual([
    [
      [1, 10],
      [21, 30],
    ],
  ]);
});

test("a range that comes after the block closed withdraws its job in the worker, with its fragments", async () => {
  const app = appWith();
  await putFragment(app, a);
  await app.s.worker.work.idle();
  heard(lastEnd(a) + 50_000);
  // Closed, not sent yet; then the phone's playback range lands over it.
  await cut(env.db, app.audio, Date.now(), priceAdmission);
  const [job] = jobs();
  const [fragment] = fragments();
  const [from = 0] = a.map.segments[0] ?? [];
  env.db
    .insert(quietRanges)
    .values({
      endedAt: new Date(from + 500),
      id: randomUUID(),
      source: "playback",
      startedAt: new Date(from + 100),
    })
    .run();
  await app.s.worker.work();
  expect(uploads()).toHaveLength(0);
  expect(jobs()).toHaveLength(0);
  expect(fragments()).toHaveLength(0);
  expect(app.audio.objects.size).toBe(0);
  const feed = FeedRemoved.parse(
    await (await app.request("/changes?since=0", { headers: auth })).json()
  );
  const withdrawn = { firstPage: 1, kind: "job", sourceId: SOURCE };
  expect(feed.removed).toContainEqual({ ...withdrawn, ref: job?.id });
  expect(feed.removed).toContainEqual({ ...withdrawn, ref: fragment?.id });
});

test("the phone's copy of its own dictation leaves another source's audio at the same instant eligible", async () => {
  const app = appWith();
  await putFragment(app, a);
  await app.s.worker.work.idle();
  const [from = 0] = a.map.segments[0] ?? [];
  const at = (offset: number) => new Date(from + offset);
  env.db
    .insert(quietRanges)
    .values({
      endedAt: at(500),
      id: randomUUID(),
      source: "dictation",
      startedAt: at(100),
    })
    .run();
  expect(touchesQuiet(env.db, a.map, null)).toBe(false);
  expect(quietIn(env.db, [from, from + 1000])).toEqual([]);
  env.db
    .insert(quietRanges)
    .values({
      endedAt: at(500),
      id: randomUUID(),
      source: "playback",
      startedAt: at(100),
    })
    .run();
  expect(touchesQuiet(env.db, a.map, null)).toBe(true);
});

test("a quiet range that lands while a block's audio is stored: no job is admitted, its block's audio goes, and the rest closes without it", async () => {
  const app = appWith();
  for (const piece of [a, b, c]) {
    await putFragment(app, piece);
  }
  await app.s.worker.work.idle();
  heard(lastEnd(c) + 50_000);
  const [from = 0] = b.map.segments[0] ?? [];
  const { put } = app.audio;
  app.audio.put = (key, bytes) => {
    app.audio.put = put;
    env.db
      .insert(quietRanges)
      .values({
        endedAt: new Date(from + 500),
        id: randomUUID(),
        source: "com.apple.dictation",
        startedAt: new Date(from + 100),
      })
      .run();
    return put(key, bytes);
  };
  await app.s.worker.work();
  expect(jobs()).toHaveLength(0);
  expect(uploads()).toHaveLength(0);
  expect(stored(app).some((k) => String(k).includes("blocks/"))).toBe(false);

  await app.s.worker.work();
  expect(jobs().map((j) => j.pages)).toEqual([
    [
      [1, 10],
      [21, 30],
    ],
  ]);
  expect(await sentAudio()).toEqual(joinOggOpus([a, c])?.audio);
});

test("pausing dictation drops dictated audio while preserving non-dictation speech spoken right after (#1957)", async () => {
  const app = appWith();
  // Dictation A1 covers fragment `a`; a 4 s pause holds non-dictation fragment `b` shifted to start
  // 1 s after A1 stops; Dictation A2 starts 1.5 s after `b` ends.
  const aStart = a.map.segments[0]?.[0] ?? 0;
  const aEnd = lastEnd(a);
  const bStart = b.map.segments[0]?.[0] ?? 0;
  const shiftB = aEnd + 1000 - bStart;
  const afterPause: Piece = {
    ...b,
    map: {
      ...b.map,
      segments: b.map.segments.map(([from, to]) => [
        from + shiftB,
        to + shiftB,
      ]),
    },
  };
  const bEnd = lastEnd(afterPause);
  // The ranges a Mac dictation left, as stored before 22 December 2026.
  env.db
    .insert(quietRanges)
    .values([
      {
        endedAt: new Date(aEnd + 500),
        id: randomUUID(),
        source: "com.FluidApp.app",
        startedAt: new Date(aStart - 1000),
      },
      {
        endedAt: new Date(bEnd + 4000),
        id: randomUUID(),
        source: "com.FluidApp.app",
        startedAt: new Date(bEnd + 500),
      },
    ])
    .run();
  await putFragment(app, a);
  await putFragment(app, afterPause);
  await app.s.worker.work.idle();
  heard(bEnd + 60_000);
  await app.s.worker.work();
  // Real dictation fragment `a` is withdrawn as quiet; speech spoken during the pause closes cleanly.
  expect(jobs().map((j) => j.pages)).toEqual([afterPause.pages]);
  expect(await sentAudio()).toEqual(joinOggOpus([afterPause])?.audio);
});

test("an open fragment counts as uploaded for its conversation", async () => {
  const app = appWith();
  const id = randomUUID();
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(lastEnd(a) + 1000),
      captureStartedAt: new Date((a.map.segments[0]?.[0] ?? 0) - 1000),
      id,
      sourceId: SOURCE,
    })
    .run();
  await putFragment(app, a);
  app.s.states.refresh();
  const [row] = env.db
    .select({ state: conversations.state })
    .from(conversations)
    .where(eq(conversations.id, id))
    .all();
  expect(row?.state).toBe("uploaded");
});

test("speech fragment upload refuses payloads over 64 MB with 413", async () => {
  const app = appWith();
  const res = await app.request(`/sources/${SOURCE}/speech/1`, {
    body: new Uint8Array([1, 2, 3]),
    headers: {
      ...auth,
      "Content-Length": String(64 * 1024 * 1024 + 1),
    },
    method: "PUT",
  });
  expect(res.status).toBe(413);
  expect(await res.json()).toMatchObject({ error: "payload_too_large" });
});

test("two iPhone pendant sources with overlapping pages and capture times are both transcribed whole (#4913)", async () => {
  const app = appWith();
  const phoneA = "omi-pendant-11111111-1111-4111-8111-111111111111";
  const phoneB = "omi-pendant-22222222-2222-4222-8222-222222222222";
  const putFor = (sourceId: string, piece: Piece) => {
    const form = new FormData();
    form.append("audio", new File([piece.audio], "f.ogg"));
    form.append(
      "metadata",
      JSON.stringify({
        audioSha256: sha256Hex(piece.audio),
        durationSeconds: oggOpusSeconds(piece.audio),
        map: piece.map,
        pages: piece.pages,
      })
    );
    return app.request(
      `/sources/${sourceId}/speech/${piece.pages[0]?.[0] ?? 1}`,
      {
        body: form,
        headers: auth,
        method: "PUT",
      }
    );
  };
  const markHeard = (sourceId: string, at: number) =>
    env.db
      .insert(sources)
      .values({
        heardThrough: new Date(at),
        id: sourceId,
        sentThrough: new Date(at),
      })
      .onConflictDoUpdate({
        set: { heardThrough: new Date(at), sentThrough: new Date(at) },
        target: sources.id,
      })
      .run();

  // Phone A uploads pages [[1, 10]] and its job completes.
  expect((await putFor(phoneA, a)).status).toBe(200);
  markHeard(phoneA, lastEnd(a) + 60_000);
  await cut(env.db, app.audio, Date.now(), priceAdmission);
  const aJobs = jobs().filter((j) => j.sourceId === phoneA);
  expect(aJobs).toHaveLength(1);
  env.db
    .update(transcriptionJobs)
    .set({ completedAt: new Date(), state: "completed" })
    .where(eq(transcriptionJobs.id, aJobs[0]?.id ?? ""))
    .run();

  // Phone B uploads different audio bytes on the same page range [[1, 10]] overlapping in capture time (> 2 s):
  // neither `held` nor `alreadyBought` may drop Phone B's speech.
  const shift = (a.map.segments[0]?.[0] ?? 0) - (b.map.segments[0]?.[0] ?? 0);
  const phoneBPiece: Piece = {
    ...b,
    map: {
      ...b.map,
      segments: b.map.segments.map(([from, to]) => [from + shift, to + shift]),
    },
    pages: a.pages,
  };
  expect((await putFor(phoneB, phoneBPiece)).status).toBe(200);
  markHeard(phoneB, lastEnd(phoneBPiece) + 60_000);
  await cut(env.db, app.audio, Date.now(), priceAdmission);
  const bJobs = jobs().filter((j) => j.sourceId === phoneB);
  expect(bJobs).toHaveLength(1);
  expect(bJobs[0]?.pages).toEqual(a.pages);
});

test("upgrading from legacy fixed pendant id to per-device id never double-bills already-transcribed audio (#4913)", async () => {
  const app = appWith();
  const legacyId = "omi-pendant";
  const upgradedId = "omi-pendant-33333333-3333-4333-8333-333333333333";
  const putFor = (sourceId: string, piece: Piece) => {
    const form = new FormData();
    form.append("audio", new File([piece.audio], "f.ogg"));
    form.append(
      "metadata",
      JSON.stringify({
        audioSha256: sha256Hex(piece.audio),
        durationSeconds: oggOpusSeconds(piece.audio),
        map: piece.map,
        pages: piece.pages,
      })
    );
    return app.request(
      `/sources/${sourceId}/speech/${piece.pages[0]?.[0] ?? 1}`,
      {
        body: form,
        headers: auth,
        method: "PUT",
      }
    );
  };
  const markHeard = (sourceId: string, at: number) =>
    env.db
      .insert(sources)
      .values({
        heardThrough: new Date(at),
        id: sourceId,
        sentThrough: new Date(at),
      })
      .onConflictDoUpdate({
        set: { heardThrough: new Date(at), sentThrough: new Date(at) },
        target: sources.id,
      })
      .run();

  // Legacy fixed-ID upload completes first (a's 2.9 s audio as one stretch > BOUGHT_OVERLAP_MS).
  const start = a.map.segments[0]?.[0] ?? Date.parse("2026-10-15T10:00:00Z");
  const legacyPiece: Piece = {
    ...a,
    map: { ...a.map, segments: [[start, start + 2_900]] },
  };
  expect((await putFor(legacyId, legacyPiece)).status).toBe(200);
  markHeard(legacyId, start + 65_000);
  await cut(env.db, app.audio, Date.now(), priceAdmission);
  const legacyJobs = jobs().filter((j) => j.sourceId === legacyId);
  expect(legacyJobs).toHaveLength(1);
  env.db
    .update(transcriptionJobs)
    .set({ completedAt: new Date(), state: "completed" })
    .where(eq(transcriptionJobs.id, legacyJobs[0]?.id ?? ""))
    .run();

  // After iOS upgrade, per-device ID sends overlapping audio (> 2 s): alreadyBought must drop it, no second job.
  const overlapping: Piece = {
    ...a,
    map: { ...a.map, segments: [[start, start + 2_900]] },
    pages: a.pages,
  };
  expect((await putFor(upgradedId, overlapping)).status).toBe(200);
  markHeard(upgradedId, start + 65_000);
  await cut(env.db, app.audio, Date.now(), priceAdmission);
  expect(jobs().filter((j) => j.sourceId === upgradedId)).toHaveLength(0);
});
