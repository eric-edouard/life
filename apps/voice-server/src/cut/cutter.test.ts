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

import { createApp } from "../app";
import { applyMacEvent } from "../mac/mac-transitions";
import { services } from "../services";
import { memoryAudioStore } from "../store/audio-store";
import { admit, QUIET_RANGES_FROM } from "../store/jobs";
import { quietIn, touchesQuiet } from "../store/quiet-ranges";
import { setSwitches } from "../store/switches";
import {
  fakeMai,
  maiTranscript,
  OWNER_TOKEN,
  testConfig,
  testDb,
} from "../test-support/testing";
import { priceAdmission } from "../transcribe/mai-pricing";
import { joinOggOpus, oggOpusSeconds } from "./audio";
import type { Span } from "./cutter";
import { blockFrom, cut } from "./cutter";

const fake = fakeMai();
const audioStore = memoryAudioStore();
let env: Awaited<ReturnType<typeof testDb>>;
beforeAll(() => {
  env = testDb();
});
afterAll(() => {
  env.drop();
  fake.server.stop(true);
});
beforeEach(() => {
  env.reset();
  setSwitches(env.db, { transcriber: "mai" });
  audioStore.objects.clear();
  audioStore.writes = 0;
  fake.calls.length = 0;
  fake.respond = () => Response.json(maiTranscript);
});

const SOURCE = "pendant-1";
const auth = { Authorization: `Bearer ${OWNER_TOKEN}` };
const build = () => {
  const s = services(
    testConfig(`http://localhost:${fake.server.port}`, {
      LIFE_CLOUD_SPEECH_SCOPE: "mai",
    }),
    env.db,
    { audio: audioStore }
  );
  return Object.assign(createApp(s), { audio: audioStore, s });
};
type App = ReturnType<typeof build>;
let built: App | undefined;
const appWith = () => {
  built ??= build();
  return built;
};

const dir = new URL("../../../../fixtures/fragments/", import.meta.url);
const fixture = z
  .object({
    fragments: z.array(
      z.object({
        file: z.string(),
        segments: z.array(z.tuple([z.number(), z.number()])),
      })
    ),
    joined: z.object({ seconds: z.number(), starts: z.array(z.number()) }),
    separatorMs: z.number(),
  })
  .parse(await Bun.file(new URL("fragments.json", dir)).json());
const SHIFT = [0, -30_000, -30_000];
interface Piece {
  audio: Uint8Array<ArrayBuffer>;
  map: { segments: [number, number][]; separatorMs: number };
  pages: [number, number][];
}
const pieces: Piece[] = await Promise.all(
  fixture.fragments.map(
    async (
      f: { file: string; segments: [number, number][] },
      i: number
    ): Promise<Piece> => ({
      audio: await Bun.file(new URL(f.file, dir)).bytes(),
      map: {
        segments: f.segments.map(([from, to]) => [
          from + (SHIFT[i] ?? 0),
          to + (SHIFT[i] ?? 0),
        ]),
        separatorMs: fixture.separatorMs,
      },
      pages: [[1 + 10 * i, 10 + 10 * i]],
    })
  )
);
const pieceAt = (i: number): Piece => {
  const piece = pieces[i];
  if (piece === undefined) {
    throw new Error(`fragments.json has no fragment ${i}`);
  }
  return piece;
};
const [a, b, c] = [pieceAt(0), pieceAt(1), pieceAt(2)];
const lastEnd = (p: Piece) => p.map.segments.at(-1)?.[1] ?? 0;

function putFragment(
  app: App,
  piece: Piece,
  pages = piece.pages,
  durationSeconds = oggOpusSeconds(piece.audio)
) {
  const form = new FormData();
  form.append("audio", new File([piece.audio], "f.ogg"));
  form.append(
    "metadata",
    JSON.stringify({
      audioSha256: sha256Hex(piece.audio),
      durationSeconds,
      map: piece.map,
      pages,
    })
  );
  return app.request(`/sources/${SOURCE}/speech/${pages[0]?.[0]}`, {
    body: form,
    headers: auth,
    method: "PUT",
  });
}

const report = (app: App, at: number, sent = at) =>
  app.request(`/sources/${SOURCE}/timeline`, {
    body: JSON.stringify({
      heardThrough: new Date(at).toISOString(),
      sentThrough: new Date(sent).toISOString(),
      spans: [],
    }),
    headers: { ...auth, "Content-Type": "application/json" },
    method: "PUT",
  });

const heard = (at: number) =>
  env.db
    .insert(sources)
    .values({
      heardThrough: new Date(at),
      id: SOURCE,
      sentThrough: new Date(at),
    })
    .onConflictDoUpdate({
      set: { heardThrough: new Date(at), sentThrough: new Date(at) },
      target: sources.id,
    })
    .run();

const jobs = () => env.db.select().from(transcriptionJobs).all();
const fragments = () => env.db.select().from(speechFragments).all();
const uploads = () =>
  fake.calls.filter(
    (call) =>
      call.method === "POST" && call.path.endsWith("/audio/transcriptions")
  );
const held = async (app: App): Promise<unknown> =>
  (
    await (
      await app.request(`/sources/${SOURCE}/blocks`, { headers: auth })
    ).json()
  ).blocks.map((x: { pages: unknown }) => x.pages);
const stored = (app: App): unknown[] => [...app.audio.objects.keys()];
const sentAudio = (): Promise<unknown> => {
  const data = uploads().at(-1)?.body?.input_audio?.data;
  return Promise.resolve(
    data ? new Uint8Array(Buffer.from(data, "base64")) : null
  );
};

const span = (start: number, kept: number, end = start + kept): Span => ({
  end: end * 1000,
  kept: kept * 1000,
  start: start * 1000,
});

const firstBlock = (
  open: Span[],
  sent: number | null,
  heardAt: number | null,
  now: number
) => blockFrom(open, 0, sent, heardAt, now);

test("a wake needs a proven pause after the greeting, even when the phone stops reporting", () => {
  const close = (
    sent: number,
    greeting: { end: number; start: number },
    open = [span(0, 4)]
  ) => blockFrom(open, 0, sent, sent, 8000, [], greeting);
  expect(close(4000, { end: 1500, start: 1000 }).last).toBeNull();
  expect(close(5999, { end: 1500, start: 1000 }).last).toBeNull();
  expect(close(6000, { end: 1500, start: 1000 })).toEqual({
    last: 0,
    onSilence: false,
    wakeAt: null,
  });
  expect(close(6000, { end: 5000, start: 4500 }).last).toBeNull();
  expect(
    close(8000, { end: 1500, start: 1000 }, [span(0, 4), span(5, 1)]).last
  ).toBe(1);
  // Regression: detector start 19ms before VAD opens the fragment still matches when [start, end] overlaps.
  expect(close(6000, { end: 600, start: -19 })).toEqual({
    last: 0,
    onSilence: false,
    wakeAt: null,
  });
  // Regression: a nonzero mark ending right as an unrelated segment starts must NOT match it.
  expect(close(6000, { end: 0, start: -500 }).last).toBeNull();
  // Point marks (start === end) still match when contained in the fragment.
  expect(close(6000, { end: 1000, start: 1000 })).toEqual({
    last: 0,
    onSilence: false,
    wakeAt: null,
  });
  // Pre-wake fragments wait until the wake pause completes, then close separately so the wake block stays small.
  expect(
    close(8000, { end: 6200, start: 5500 }, [span(0, 4), span(5, 3)]).last
  ).toBeNull();
  expect(
    close(12_000, { end: 6200, start: 5500 }, [span(0, 4), span(5, 3)])
  ).toEqual({
    last: 0,
    onSilence: false,
    wakeAt: null,
  });
  expect(
    close(123_000, { end: 120_000, start: 119_000 }, [
      span(0, 118),
      span(119, 5),
    ])
  ).toEqual({
    last: 0,
    onSilence: false,
    wakeAt: null,
  });
  // Regression: a greeting spanning two fragments stays in one wake job (never split across the seam).
  expect(
    close(11_000, { end: 5300, start: 3800 }, [span(0, 4), span(4.5, 4.5)])
  ).toEqual({
    last: 1,
    onSilence: false,
    wakeAt: null,
  });
});

test("a wake on a later fragment splits pre-wake fragments into their own job", async () => {
  setSwitches(env.db, { heyLife: true });
  const app = build();
  const greeting = (b.map.segments[0]?.[0] ?? 0) + 100;
  try {
    expect((await putFragment(app, a)).status).toBe(200);
    expect((await putFragment(app, b)).status).toBe(200);
    expect(
      await (await postWake(app, SOURCE, greeting, greeting + 800)).json()
    ).toEqual({ accepted: true });
    // Before the 2 s pause (phone still hearing speech), neither fragment closes so pre-wake won't clog the worker.
    await report(app, lastEnd(b) + 1000, lastEnd(b));
    await app.s.worker.work();
    expect(jobs()).toHaveLength(0);
    // Once the 2 s pause is proven, pre-wake (`a`) and wake (`b`) close as two separate jobs.
    await report(app, lastEnd(b) + 3000, lastEnd(b) + 2000);
    await app.s.worker.work();
    expect(jobs().map((j) => j.pages)).toEqual([a.pages, b.pages]);
    const wakeJob = jobs().find(
      (j) => JSON.stringify(j.pages) === JSON.stringify(b.pages)
    );
    // Both jobs run at once, so which finishes first is a race: compare the set.
    const completed = env.db
      .select()
      .from(events)
      .where(eq(events.name, "mai.completed"))
      .all()
      .map((e) => z.object({ job: z.string() }).parse(e.fields).job);
    expect(completed).toHaveLength(2);
    for (const job of jobs()) {
      expect(completed.filter((id) => id === job.id)).toHaveLength(1);
    }
    expect(
      env.db
        .select()
        .from(events)
        .where(eq(events.name, "wake.clip"))
        .all()
        .map((e) => e.fields)
    ).toEqual([
      { end: wakeJob?.preparedDurationSeconds, job: wakeJob?.id, start: 0.1 },
    ]);
  } finally {
    await app.s.worker.stop();
  }
});

const postWake = (app: App, source: string, start: number, end: number) =>
  app.request(`/sources/${source}/wakes`, {
    body: JSON.stringify({
      end: new Date(end).toISOString(),
      start: new Date(start).toISOString(),
    }),
    headers: { ...auth, "Content-Type": "application/json" },
    method: "POST",
  });

test("a wake mark needs its end 0 to 5 s after its start", async () => {
  setSwitches(env.db, { heyLife: true });
  const app = appWith();
  expect((await postWake(app, SOURCE, 10_000, 9999)).status).toBe(400);
  expect((await postWake(app, SOURCE, 10_000, 15_001)).status).toBe(400);
  expect(await (await postWake(app, SOURCE, 10_000, 15_000)).json()).toEqual({
    accepted: true,
  });
});

test("a live wake hint only accelerates its own source when the switch is on, without a press, and records its clip", async () => {
  // The greeting starts 500 ms into `a`'s second kept stretch: its first stretch is speech before it.
  const greeting = (a.map.segments[1]?.[0] ?? 0) + 500;
  const hint = async (app: App, source = SOURCE) =>
    await (await postWake(app, source, greeting, greeting + 1000)).json();
  setSwitches(env.db, { heyLife: false });
  expect(await hint(appWith())).toEqual({ accepted: false });
  setSwitches(env.db, { heyLife: true });
  const app = build();
  try {
    expect((await putFragment(app, a)).status).toBe(200);
    expect(await hint(app, "other")).toEqual({ accepted: true });
    await report(app, lastEnd(a) + 3000, lastEnd(a) + 2000);
    await app.s.worker.work();
    expect(jobs()).toHaveLength(0);
    expect(await hint(app)).toEqual({ accepted: true });
    expect(await hint(app)).toEqual({ accepted: true });
    await app.s.worker.work();
    expect(jobs()).toMatchObject([{ endedOnSilence: false }]);
    expect(uploads()).toHaveLength(1);
    const [job] = jobs();
    expect(job?.state).toBe("completed");
    // In the block's seconds: the first stretch (1 s) and its separator (0.4 s), then 0.5 s.
    expect(
      env.db
        .select()
        .from(events)
        .where(eq(events.name, "wake.clip"))
        .all()
        .map((e) => e.fields)
    ).toEqual([
      { end: job?.preparedDurationSeconds, job: job?.id, start: 1.9 },
    ]);
    const changes = z
      .object({
        jobs: z.array(
          z.object({
            id: z.string(),
            wakeRange: z
              .object({ end: z.string(), start: z.string() })
              .nullable(),
          })
        ),
        presses: z.array(z.unknown()),
      })
      .parse(
        await (
          await app.request("/changes?since=0&wait=0", { headers: auth })
        ).json()
      );
    expect(changes.presses).toEqual([]);
    expect(changes.jobs.find((j) => j.id === job?.id)?.wakeRange).toEqual({
      end: new Date(greeting + 1000).toISOString(),
      start: new Date(greeting).toISOString(),
    });
  } finally {
    await app.s.worker.stop();
  }
});

test("close rules: a pause the phone saw closes a block of a minute at 5 s, any block at 30 s", () => {
  const now = 10_000_000;
  expect(firstBlock([span(0, 70)], 76_000, 90_000, now)).toMatchObject({
    last: 0,
    onSilence: false,
  });
  expect(firstBlock([span(0, 40)], 46_000, 90_000, now).last).toBeNull();
  expect(firstBlock([span(0, 40)], 70_000, 90_000, now)).toMatchObject({
    last: 0,
    onSilence: true,
  });
  expect(
    firstBlock([span(0, 70), span(76, 10)], 86_000, 90_000, now).last
  ).toBe(0);
  expect(firstBlock([span(0, 70)], 71_000, 90_000, now).last).toBeNull();
  const late = [span(0, 10), span(5000, 10)];
  expect(firstBlock(late, 5_010_000, 5_020_000, 5_015_000).last).toBe(0);
});

test("close rules: the server's clock closes 30 s after the last speech once the phone had nothing left", () => {
  const end = 40_000;
  // Nothing left on the phone (sent reached heard-through): 30 s later by the server's clock.
  expect(firstBlock([span(0, 40)], end, end, end + 29_000)).toEqual({
    last: null,
    onSilence: false,
    wakeAt: end + 30_000,
  });
  expect(firstBlock([span(0, 40)], end, end, end + 30_000).last).toBe(0);
  // Speech the phone hasn't sent yet: no clock, the phone's next word decides.
  expect(firstBlock([span(0, 40)], end, end + 5000, end + 60_000)).toEqual({
    last: null,
    onSilence: false,
    wakeAt: null,
  });
  // Talk resumed 30 s or more later: it starts the next block.
  const resumed = [span(0, 40), span(75, 5)];
  expect(firstBlock(resumed, 80_000, 80_000, 90_000).last).toBe(0);
  // Nothing said by the phone yet: only the cap.
  expect(firstBlock([span(0, 40)], null, null, end + 60_000).last).toBeNull();
});

test("close rules: 2 minutes cap a block at its widest gap after 1.5; a seam only without a pause", () => {
  const now = 10_000_000;
  // 50 + 50 s, a 4 s pause, 10 s, a seam (gap 0), 20 s: the pause, past 1.5 min, wins.
  const talk = [span(0, 50), span(50, 50), span(104, 10), span(114, 20)];
  expect(firstBlock(talk, 120_000, 200_000, now).last).toBe(1);
  // Talk with no pause: cut at the first seam past 1.5 minutes.
  const seams = [span(0, 60), span(60, 40), span(100, 40)];
  expect(firstBlock(seams, 130_000, 200_000, now).last).toBe(1);
  // One fragment over 2 minutes is a block of its own; the cap says nothing of what followed.
  expect(firstBlock([span(0, 130)], 130_000, 200_000, now)).toMatchObject({
    last: 0,
    onSilence: false,
  });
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
    expect((await answer.json()).error).toBe("held");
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
    cut(env.db, app.audio, () => new Date(), Date.now(), priceAdmission),
    cut(env.db, app.audio, () => new Date(), Date.now(), priceAdmission),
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
    wanted.map((pages) => putFragment(app, a, pages))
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
    expect([refused.status, (await refused.json()).error]).toEqual([
      400,
      "invalid_audio",
    ]);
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
  await cut(env.db, app.audio, () => new Date(), Date.now(), priceAdmission);
  const made = jobs().filter((j) => j.id !== elsewhere?.id);
  expect(made.map((j) => [j.pages, j.map?.starts])).toEqual([
    [[[1, 30]], fixture.joined.starts],
  ]);
  const dRow = fragments().find((f) => f.pages[0]?.[0] === 31);
  expect([dRow?.jobId, dRow?.objectKey]).toEqual([null, null]);
  expect(stored(app)).toEqual([made[0]?.objectKey]);
});

test("the Mac's gate reads the block's latest end, not its last fragment's", async () => {
  const app = appWith();
  // x starts first and ends last: its second stretch is a minute and a half after its first.
  const [one, two] = a.map.segments;
  const x: Piece = {
    ...a,
    map: {
      ...a.map,
      segments: [
        one ?? [0, 0],
        [(two?.[0] ?? 0) + 90_000, (two?.[1] ?? 0) + 90_000],
      ],
    },
  };
  await putFragment(app, x);
  await putFragment(app, b);
  await app.s.worker.work.idle();
  heard(lastEnd(x) + 50_000);
  await cut(
    env.db,
    app.audio,
    () => new Date(lastEnd(b) + 1000),
    Date.now(),
    priceAdmission
  );
  expect(jobs()).toHaveLength(0);
  await cut(
    env.db,
    app.audio,
    () => new Date(lastEnd(x)),
    Date.now(),
    priceAdmission
  );
  expect(jobs()).toHaveLength(1);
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
  await cut(env.db, app.audio, () => new Date(), Date.now(), priceAdmission);
  expect(jobs().map((j) => j.pages)).toEqual([[[21, 30]]]);
  const failed = env.db
    .select()
    .from(events)
    .where(eq(events.name, "block.failed"))
    .all();
  expect(failed).toHaveLength(1);
  // Tried on each run; the third failure withdraws it, and the phone sends its pages again.
  await cut(env.db, app.audio, () => new Date(), Date.now(), priceAdmission);
  await cut(env.db, app.audio, () => new Date(), Date.now(), priceAdmission);
  expect(fragments().map((f) => f.pages)).toEqual([[[21, 30]]]);
  const feed = await (
    await app.request("/changes?since=0", { headers: auth })
  ).json();
  expect(feed.removed).toContainEqual(
    expect.objectContaining({ firstPage: 1, kind: "job" })
  );
});

test("dictation: a block waits for the Mac; a fragment a quiet range touches is withdrawn, never sent, and the rest goes", async () => {
  const app = appWith();
  for (const piece of [a, b, c]) {
    await putFragment(app, piece);
  }
  await app.s.worker.work.idle();
  heard(lastEnd(c) + 50_000);

  // The Mac hasn't vouched past the block's end: nothing closes, nothing is read.
  expect(
    await cut(
      env.db,
      app.audio,
      () => new Date(lastEnd(c) - 1),
      Date.now(),
      priceAdmission
    )
  ).toBeNull();
  expect(jobs()).toHaveLength(0);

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
  const feed = await (
    await app.request("/changes?since=0", { headers: auth })
  ).json();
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
  await cut(env.db, app.audio, () => new Date(), Date.now(), priceAdmission);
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
  const feed = await (
    await app.request("/changes?since=0", { headers: auth })
  ).json();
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
  expect(touchesQuiet(env.db, a.map)).toBe(false);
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
  expect(touchesQuiet(env.db, a.map)).toBe(true);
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
  const micEvents: [number, string[]][] = [
    [aStart, ["com.FluidApp.app"]],
    [aEnd, []],
    [bEnd + 1500, ["com.FluidApp.app"]],
    [bEnd + 3500, []],
  ];
  for (const [index, [at, capturing]] of micEvents.entries()) {
    applyMacEvent(env.db, {
      at,
      capturing,
      kind: "mic",
      sent: at,
      seq: index + 1,
    });
  }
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
