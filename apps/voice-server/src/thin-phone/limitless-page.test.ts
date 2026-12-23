// Raw Limitless pages (made up here, in the Pendant's own format) from the upload to the fragments.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";
import { CONVERSATION_ENDS_AFTER } from "@life/server/src/core/quiet";
import {
  events,
  pagePieces,
  rawPages,
  sources,
  speechFragments,
  timelineSpans,
} from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { oggOpusSeconds } from "../cut/audio";
import { memoryAudioStore } from "../store/audio-store";
import { addQuietRange } from "../store/quiet-ranges";
import { testDb } from "../test-support/testing";
import { VAD_WORKER_URL } from "../worker-urls";
import { limitlessPage } from "./limitless-page";
import type { VadWorker } from "./page-audio";
import { packetsIn, vadWorker } from "./page-audio";
import { pageProcessor } from "./page-processing";
import type { PlacedRun } from "./page-rules";
import { omiRecord, placePages, runEnd } from "./page-rules";
import { storePages } from "./pages";

const SOURCE = "android-limitless";
const T = 1_767_348_000_123;

let env: ReturnType<typeof testDb>;
const vad = vadWorker(VAD_WORKER_URL);
beforeAll(() => {
  env = testDb();
});
afterEach(() => {
  env.reset();
});
afterAll(() => {
  vad.stop();
  env.drop();
});

// Protobuf, written as `ProtoWriter` does.
function varint(value: number | bigint) {
  const out: number[] = [];
  let left = BigInt.asUintN(64, BigInt(value));
  while (left >= 128n) {
    out.push(Number(left % 128n) + 128);
    left /= 128n;
  }
  return [...out, Number(left)];
}
const int = (field: number, value: number | bigint) => [
  ...varint(field * 8),
  ...varint(value),
];
const len = (field: number, bytes: ArrayLike<number>) => [
  ...varint(field * 8 + 2),
  ...varint(bytes.length),
  ...Array.from(bytes),
];
type At = [offset: number, packet: ArrayLike<number>];
const chunk = ([offset, packet]: At) =>
  len(3, [...int(1, offset), ...len(2, len(4, packet))]);
// A page opened at `stamp`; `chunks` as bytes already written.
const pageOf = (stamp: number, chunks: number[][], more: number[] = []) =>
  new Uint8Array([
    ...int(2, 7),
    ...int(3, 4),
    ...int(5, 100),
    ...len(6, [...int(1, stamp), ...int(2, 5000), ...chunks.flat()]),
    ...more,
  ]);
// 17 and 23 ms apart in turn, as the Pendant writes them.
const jittered = (count: number, from = 0, fill = 1): At[] =>
  Array.from({ length: count }, (_, i): At => [
    from + i * 20 - (i % 2) * 3,
    [0xb8, fill, i % 256],
  ]);
const audioPage = (stamp: number, packets: At[]) =>
  pageOf(stamp, packets.map(chunk));

test("a page reads as Kit reads it: its stamp, field 4 before 5, short packets kept, a negative offset", () => {
  const page = pageOf(T, [
    len(3, [
      ...int(1, -2),
      ...len(2, [...len(1, [9, 9]), ...len(4, [0xb8]), ...len(5, [7])]),
    ]),
    len(3, [...int(1, 21), ...len(2, len(5, [0x78, 1]))]),
    // Two packets in one chunk, an empty one dropped; then a lifecycle marker, a log line and a skipped fixed field.
    len(3, [
      ...int(1, 40),
      ...len(2, [...len(4, [1]), ...len(4, []), ...len(4, [2])]),
    ]),
    len(3, len(2, int(9, 1))),
    len(3, [...len(10, len(1, [65])), 14 * 8 + 5, 0, 0, 0, 0]),
  ]);
  expect(limitlessPage(page)).toEqual({
    frames: [[0xb8], [0x78, 1], [1], [2]].map((f) => new Uint8Array(f)),
    gap: null,
    offsets: [-2, 21, 40, 60],
    stampMs: T,
  });
});

test("a golden page both readers know, read at its offset in the notification", async () => {
  const golden = z
    .object({ packets: z.tuple([z.string()]) })
    .parse(
      await Bun.file(
        new URL(
          "../../../ios/Kit/Tests/PendantProtocolTests/Fixtures/omi/single_fragment_audio_page.json",
          import.meta.url
        )
      ).json()
    );
  const bytes = new Uint8Array(Buffer.from(golden.packets[0], "hex"));
  // Its audio is in field 1, which is never Opus.
  expect(limitlessPage(bytes.subarray(12))).toEqual({
    frames: [],
    gap: null,
    offsets: [],
    stampMs: 1_750_000_000_000,
  });
});

test("what can't be read is a gap, never audio and never a throw", () => {
  const sound = chunk([0, [0xb8, 1]]);
  const good = pageOf(T, [sound]);
  const encrypted = pageOf(T, [sound, len(3, len(2, len(13, [1, 2])))]);
  expect(limitlessPage(encrypted)).toMatchObject({
    frames: [],
    gap: "encrypted",
  });
  const unreadable = [
    pageOf(T, [sound], int(7, 1)), // the Pendant's own page error
    new Uint8Array(int(5, 77)), // no flash page
    new Uint8Array(len(6, sound)), // no stamp
    good.subarray(0, -1), // cut short
    new Uint8Array([...good, 0x0b]), // a group
    new Uint8Array([...good, 0x00]), // field 0
    new Uint8Array([8, ...Array.from({ length: 9 }, () => 0xff), 2]), // a varint past 64 bits
    // A lone packet at an offset no page reaches, either way, and more packets than one could hold.
    ...[600_001, 1e13, 9e18, -1001, -9e18].map((o) => audioPage(T, [[o, [1]]])),
    audioPage(
      T,
      Array.from({ length: 30_001 }, (): At => [0, [1]])
    ),
  ];
  for (const page of unreadable) {
    expect(limitlessPage(page)).toMatchObject({
      frames: [],
      gap: "unreadable",
    });
  }
  // Noise of any kind reads or is a gap.
  let seed = 7;
  const next = () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % 256;
  };
  for (let n = 0; n < 2000; n += 1) {
    const noise = Uint8Array.from({ length: n % 64 }, next);
    limitlessPage(noise);
    limitlessPage(new Uint8Array([...good.subarray(0, n % 30), ...noise]));
  }
});

test("placing pages: jitter back to back, a silence inside a page stays in its span, a gap breaks", () => {
  const read = (index: number, stamp: number, packets: At[]) => {
    const page = limitlessPage(audioPage(stamp, packets));
    return { ...page, index, packets: page.frames.length, stepMs: 0 };
  };
  const placed = placePages([
    read(0, T, jittered(50)),
    // 4 ms late: the page after continues it. Then 3 s of silence, and speech again.
    read(1, T + 1004, [...jittered(50), ...jittered(50, 4000, 2)]),
    { gap: "encrypted", index: 2, packets: 0, stampMs: null, stepMs: 0 },
    read(3, T + 8000, jittered(5)),
    read(4, 893, jittered(5)),
    read(5, T + 9000, jittered(5)),
  ]);
  expect(placed).toEqual([
    {
      breaks: [],
      runs: [
        { packets: 50, page: 0, start: T },
        { packets: 50, page: 1, start: T + 1000 },
        { packets: 50, page: 1, skip: 50, start: T + 5004 },
      ],
    },
    {
      breaks: ["recordedGap", "timeGap"],
      runs: [{ packets: 5, page: 3, start: T + 8000 }],
    },
    {
      breaks: ["untimedPage"],
      runs: [{ packets: 5, page: 5, start: T + 9000 }],
    },
  ]);
  // The run after the silence plays its own packets, not the page's first ones.
  const { frames } = limitlessPage(
    audioPage(T + 1004, [...jittered(50), ...jittered(50, 4000, 2)])
  );
  const played = [
    ...packetsIn(placed[0]?.runs ?? [], () => frames, [T + 5004, T + 5044]),
  ];
  expect(played.map((p) => [...p.data])).toEqual([
    [0xb8, 2, 0],
    [0xb8, 2, 1],
  ]);
});

// ---- Through the store and the processor -----------------------------------

function world(using: VadWorker) {
  const audio = memoryAudioStore();
  const at = { now: Date.now() };
  const processor = () =>
    pageProcessor(
      env.db,
      audio,
      { poke: () => undefined },
      { now: () => at.now, vad: using }
    );
  const put = (
    first: number,
    sent: Uint8Array[],
    startMs?: number[],
    codec: "limitless" | "omi" = "limitless"
  ) => {
    const bytes = new Uint8Array(Buffer.concat(sent));
    return storePages(
      env.db,
      audio,
      SOURCE,
      first,
      {
        codec,
        pages: sent.map((p, i) => ({
          index: first + i,
          length: p.length,
          ...(startMs && { startMs: startMs[i] }),
        })),
        sha256: sha256Hex(bytes),
      },
      bytes
    );
  };
  return { at, audio, pages: processor(), processor, put };
}
// Silero, as if every second were speech, keeping what it was given.
const hearsAll = () => {
  const given: number[][] = [];
  const using: VadWorker = {
    label: (req, packetsNow) => {
      given.push(...packetsNow().map((p) => [...p.data]));
      const millis = req.end - req.start;
      return Promise.resolve(
        req.final
          ? {
              power: new Float64Array(Math.ceil(millis / 1000)).fill(1),
              probabilities: new Float32Array(Math.ceil(millis / 32)).fill(1),
            }
          : null
      );
    },
    life: () => 0,
    stop: () => undefined,
  };
  return { given, using };
};
const pieces = () =>
  env.db.select().from(pagePieces).orderBy(pagePieces.firstPage).all();
const fragments = () => env.db.select().from(speechFragments).all();
const spans = () =>
  env.db
    .select()
    .from(timelineSpans)
    .orderBy(timelineSpans.firstPage)
    .all()
    .map((s) => [s.firstPage, s.facts.breaks.map((b) => b.kind)]);
const skipped = () =>
  env.db
    .select()
    .from(events)
    .where(eq(events.name, "pages.skipped"))
    .all()
    .map((e) => e.fields);

test("parity: Kit's made-up speech, sent as Limitless pages, is heard and cut as Kit does", async () => {
  const dir = new URL("../../../../fixtures/pages/", import.meta.url);
  const bin = await Bun.file(new URL("omi.bin", dir)).bytes();
  const range = z.tuple([z.number(), z.number()]);
  const kit = z
    .object({
      pieces: z.array(
        z.object({ end: z.number(), speech: z.array(range), start: z.number() })
      ),
      timeline: z.array(z.object({ breaks: z.array(z.string()) })),
    })
    .parse(await Bun.file(new URL("expected.json", dir)).json());
  const omi = Array.from({ length: bin.length / 444 }, (_, i) =>
    omiRecord(bin.subarray(i * 444, (i + 1) * 444))
  );
  const runs = placePages(
    omi.map((r, index) => ({
      index,
      packets: r?.frames.length ?? 0,
      stampMs: r?.stampMs ?? null,
      stepMs: 1000,
    }))
  ).flatMap((s) => s.runs);
  // The same packets at the same instants, about 1.5 s to a page, jittered as the Pendant's.
  const sent: Uint8Array[] = [];
  let group: PlacedRun[] = [];
  const seal = () => {
    const stamp = group[0]?.start ?? 0;
    const packets = group.flatMap((run) =>
      (omi[run.page]?.frames ?? []).map((f, k): At => [
        run.start + k * 20 - stamp,
        f,
      ])
    );
    sent.push(
      audioPage(
        stamp,
        packets.map(([at, f], i): At => [at - (i % 2) * 3, f])
      )
    );
    group = [];
  };
  for (const run of runs) {
    const last = group.at(-1);
    if (last && (group.length === 15 || run.start !== runEnd(last))) {
      seal();
    }
    group.push(run);
  }
  seal();

  const { at, pages, put } = world(vad);
  expect(await put(0, sent)).toMatchObject({ highestPage: sent.length - 1 });
  await pages.run();
  at.now += 11 * 60_000;
  await pages.run();
  expect(
    pieces().map((p) => [p.startAt.getTime(), p.endAt.getTime(), p.speech])
  ).toEqual(kit.pieces.map((p) => [p.start, p.end, p.speech]));
  expect(fragments().length).toBeGreaterThan(0);
  expect(spans().map(([, breaks]) => breaks)).toEqual(
    kit.timeline.map((s) => s.breaks)
  );
  expect(skipped()).toEqual([]);
});

test("a page kept is a page sent again safely; other bytes at its index are refused", async () => {
  const { put } = world(hearsAll().using);
  const page = audioPage(T, jittered(50));
  expect(await put(0, [page])).toMatchObject({ highestPage: 0 });
  expect(await put(0, [page])).toMatchObject({ highestPage: 0 });
  expect(await put(0, [audioPage(T + 1, jittered(50))])).toEqual({
    conflict: 0,
  });
  expect(env.db.select().from(rawPages).all()).toHaveLength(1);
});

test("an encrypted page is never given to Silero nor sent, is a known gap on record, and holds nothing back", async () => {
  const { given, using } = hearsAll();
  const { at, audio, pages, put } = world(using);
  const second = (n: number, fill: number) =>
    audioPage(T + n * 1000, jittered(50, 0, fill));
  const secret = pageOf(T + 5000, [
    ...jittered(50, 0, 99).map(chunk),
    len(3, len(2, len(13, [1]))),
  ]);
  await put(0, [
    ...[0, 1, 2, 3, 4].map((n) => second(n, 1)),
    secret,
    new Uint8Array([0xff]),
    ...[7, 8, 9, 10].map((n) => second(n, 1)),
  ]);
  at.now += 11 * 60_000;
  await pages.run();
  expect(given.length).toBe(450);
  expect(given.some(([, fill]) => fill === 99)).toBe(false);
  expect(
    fragments()
      .flatMap((f) => f.pages)
      .some(([a, z]) => a <= 6 && z >= 5)
  ).toBe(false);
  expect(spans()).toEqual([
    [0, []],
    [7, ["recordedGap", "timeGap"]],
  ]);
  expect(skipped()).toEqual([
    { count: 1, first: 5, source: SOURCE, why: "encrypted" },
    { count: 1, first: 6, source: SOURCE, why: "unreadable" },
  ]);
  expect(
    env.db.select().from(rawPages).where(eq(rawPages.labeled, false)).all()
  ).toEqual([]);
  // What is cut is the audio there was.
  const seconds = await Promise.all(
    fragments().map(async (f) =>
      oggOpusSeconds((await audio.get(f.objectKey ?? "")) ?? new Uint8Array())
    )
  );
  expect(
    seconds.reduce<number>((a, b) => a + (b ?? 0), 0)
  ).toBeGreaterThanOrEqual(9);
});

test("what he dictates to the Android app is never given to Silero nor cut from raw Limitless pages", async () => {
  const { given, using } = hearsAll();
  const { at, pages, put } = world(using);
  const [from, to] = [T + 10_000, T + 15_000];
  addQuietRange(env.db, {
    endedAt: new Date(to).toISOString(),
    id: crypto.randomUUID(),
    source: "android-dictation",
    startedAt: new Date(from).toISOString(),
  });
  // Filled with 9 while he dictates.
  await put(
    0,
    Array.from({ length: 25 }, (_, n) =>
      audioPage(T + n * 1000, jittered(50, 0, n >= 10 && n < 15 ? 9 : 1))
    )
  );
  at.now += 11 * 60_000;
  await pages.run();
  expect(given.some(([, fill]) => fill === 1)).toBe(true);
  expect(given.some(([, fill]) => fill === 9)).toBe(false);
  const sent = fragments().flatMap((f) => f.map.segments);
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.some(([s, e]) => s < to && e > from)).toBe(false);
});

test("the phone's placement wins over the page's clock; without either, the audio waits outside the timeline", async () => {
  const { at, pages, put } = world(hearsAll().using);
  // Opened before the clock was set: its stamp is the Pendant's uptime.
  await put(0, [audioPage(893, jittered(50))], [T]);
  await put(1, [audioPage(1893, jittered(50))]);
  at.now += 11 * 60_000;
  await pages.run();
  expect(pieces().map((p) => [p.firstPage, p.startAt.getTime()])).toEqual([
    [0, T],
  ]);
  expect(skipped()).toEqual([
    { count: 1, first: 1, source: SOURCE, why: "untimed" },
  ]);
});

test("a corrupt offset or clock never stops the source nor carries its heard-through", async () => {
  const { at, pages, put } = world(hearsAll().using);
  const later = at.now + 3 * 86_400_000;
  await put(0, [audioPage(T, jittered(50))]);
  await put(1, [audioPage(T + 1000, [[9e18, [1]]])]);
  await put(2, [audioPage(T + 2000, [[1e13, [1]]])]);
  await put(3, [audioPage(later, jittered(50))]);
  await put(4, [audioPage(T + 4000, jittered(50))], [later]);
  await put(5, [audioPage(9e15, jittered(50))]);
  await put(6, [audioPage(T + 6000, jittered(50))]);
  at.now += 11 * 60_000;
  await pages.run();
  expect(pieces().map((p) => p.endAt.getTime())).toEqual([T + 1000, T + 7000]);
  expect(env.db.select().from(sources).get()?.heardThrough?.getTime()).toBe(
    // The true end and the silence that closes a conversation: never the corrupt clock's days.
    T + 7000 + CONVERSATION_ENDS_AFTER
  );
  expect(skipped()).toEqual([
    { count: 2, first: 1, source: SOURCE, why: "unreadable" },
    { count: 3, first: 3, source: SOURCE, why: "untimed" },
  ]);
  expect(
    env.db.select().from(rawPages).where(eq(rawPages.labeled, false)).all()
  ).toEqual([]);
});

const quietPage = (n: number) =>
  pageOf(T + n * 1000, [len(3, len(12, int(2, 1)))]);
const omiPage = (seconds: number, frames: number) => {
  const record = new Uint8Array(444);
  new DataView(record.buffer).setUint32(0, seconds);
  record.set(Array.from({ length: frames }, () => [2, 0xb8, 1]).flat(), 4);
  return record;
};
const SECOND = Math.floor(T / 1000);
const omiKind = {
  codec: "omi" as const,
  sound: (n: number) => omiPage(SECOND + n, 5),
};
const limitlessKind = {
  codec: "limitless" as const,
  sound: (n: number) => audioPage(T + n * 1000, jittered(50)),
};
const secretPage = pageOf(T + 5000, [len(3, len(2, len(13, [1])))]);
const cases = [
  { ...omiKind, between: omiPage(SECOND + 60, 0), kind: "quiet" },
  { ...omiKind, between: omiPage(0x80_00_00_05, 5), kind: "untimed" },
  { ...omiKind, between: new Uint8Array([1, 2]), kind: "malformed" },
  { ...limitlessKind, between: quietPage(60), kind: "quiet" },
  {
    ...limitlessKind,
    between: audioPage(893, jittered(5)),
    kind: "untimed",
  },
  { ...limitlessKind, between: secretPage, kind: "encrypted" },
  { ...limitlessKind, between: new Uint8Array([0xff]), kind: "malformed" },
];
const BREAKS: Record<string, string[]> = {
  encrypted: ["recordedGap", "timeGap"],
  malformed: ["recordedGap", "timeGap"],
  quiet: ["timeGap"],
  untimed: ["timeGap", "untimedPage"],
};

test.each(cases)(
  "$codec, a $kind page: the same break in one upload, alone in its own, and unknown after a restart",
  async ({ between, codec, kind, sound }) => {
    const breaks = BREAKS[kind] ?? [];
    const sent = [sound(0), between, sound(900)];
    const { pages, put } = world(hearsAll().using);
    await put(0, sent, undefined, codec);
    await pages.run();
    expect(spans()).toEqual([
      [0, []],
      [2, breaks],
    ]);
    const noted = skipped().length;
    expect(noted).toBe(kind === "quiet" ? 0 : 1);

    for (const restarts of [false, true]) {
      env.reset();
      const again = world(hearsAll().using);
      let running = again.pages;
      for (const [i, page] of sent.entries()) {
        running = restarts ? again.processor() : running;
        await again.put(i, [page], undefined, codec);
        await running.run();
      }
      expect(spans()).toEqual([
        [0, []],
        [2, restarts ? ["missingPages", "timeGap"] : breaks],
      ]);
      expect(skipped()).toHaveLength(noted);
    }
  }
);

test("breaks add up over uploads without audio, and a page that never came is missing", async () => {
  const { at, pages, put } = world(hearsAll().using);
  const sent: [number, Uint8Array][] = [
    [0, limitlessKind.sound(0)],
    [1, secretPage],
    [2, audioPage(893, jittered(5))],
    [3, quietPage(60)],
    [4, limitlessKind.sound(900)],
    [6, limitlessKind.sound(902)],
  ];
  for (const [first, page] of sent) {
    await put(first, [page]);
    at.now += 3 * 60_000;
    await pages.run();
  }
  expect(spans()).toEqual([
    [0, []],
    [4, ["recordedGap", "timeGap", "untimedPage"]],
    [6, ["missingPages"]],
  ]);
});
