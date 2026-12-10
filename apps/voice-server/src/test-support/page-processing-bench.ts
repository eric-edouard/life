import { afterEach, beforeEach, expect, mock, spyOn } from "bun:test";
import { clock } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import {
  pagePieces,
  quietRanges,
  sources,
  speechFragments,
  timelineSpans,
} from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { oggOpusSeconds } from "../cut/audio";
import { startsOf } from "../shared/job-map";
import type { AudioStore } from "../store/audio-store";
import { memoryAudioStore } from "../store/audio-store";
import { vadWorker } from "../thin-phone/page-audio";
import { pageLabeler } from "../thin-phone/page-labels";
import { pageProcessor } from "../thin-phone/page-processing";
import { storePages } from "../thin-phone/pages";
import { VAD_WORKER_URL } from "../worker-urls";
import { testDb } from "./testing";

const tables =
  /\b(page_pieces|raw_pages|transcription_jobs|speech_fragments)\b/;
export async function pageProcessingBench() {
  const vad = vadWorker(VAD_WORKER_URL);
  const dir = new URL("../../../../fixtures/pages/", import.meta.url);
  const bin = new Uint8Array(
    await Bun.file(new URL("omi.bin", dir)).arrayBuffer()
  );
  const expected = await Bun.file(new URL("expected.json", dir)).json();
  const [kit] = expected.fragments;
  const SOURCE = "omi-pendant";

  const PAGES = bin.length / 444;
  const spanEnd = (i: number) => expected.pieces[i].end as number;
  let env: ReturnType<typeof testDb>;
  function setup(batchPages = 3000) {
    const audio = memoryAudioStore();
    const at = {
      clock: clock().getTime(),
      pokes: 0,
      vouched: Number.POSITIVE_INFINITY,
    };
    const pages = pageProcessor(
      env.db,
      audio,
      {
        poke: () => {
          at.pokes += 1;
        },
      },
      { batchPages, now: () => at.clock, vad, vouched: () => at.vouched }
    );
    return { at, audio, pages };
  }
  function store(audio: AudioStore, first = 0, last = PAGES, from = bin) {
    const bytes = from.subarray(first * 444, last * 444);
    const metadata = {
      codec: "omi" as const,
      pages: Array.from({ length: last - first }, (_, i) => ({
        index: first + i,
        length: 444,
      })),
      sha256: sha256Hex(bytes),
    };
    return storePages(env.db, audio, SOURCE, first, metadata, bytes);
  }
  const source = () =>
    env.db.select().from(sources).where(eq(sources.id, SOURCE)).get();
  const fragments = () => env.db.select().from(speechFragments).all();
  const pieces = () =>
    env.db
      .select()
      .from(pagePieces)
      .orderBy(pagePieces.firstPage)
      .all()
      .map((p) => ({
        end: p.endAt.getTime(),
        first: p.firstPage,
        last: p.lastPage,
        speech: p.speech,
        start: p.startAt.getTime(),
      }));
  const ms = (ranges: [string, string][]) =>
    ranges.map(([a, b]) => [Date.parse(a), Date.parse(b)]);
  const timeline = () =>
    env.db
      .select()
      .from(timelineSpans)
      .where(eq(timelineSpans.sourceId, SOURCE))
      .orderBy(timelineSpans.firstPage)
      .all()
      .map((s) => ({
        audible: ms(s.facts.audible),
        breaks: s.facts.breaks.map((b) => b.kind),
        end: s.endAt.getTime(),
        firstPage: s.firstPage,
        speech: ms(s.facts.speech),
        start: s.startAt.getTime(),
        unanalyzed: ms(s.facts.unanalyzed),
      }));
  const kitPieces = () =>
    expected.pieces.map(
      ({ probabilities: _, ...p }: Record<string, unknown>) => p
    );
  const quiet = ([start, end]: [number, number]) =>
    env.db
      .insert(quietRanges)
      .values({
        endedAt: new Date(end),
        id: crypto.randomUUID(),
        source: "mac",
        startedAt: new Date(start),
      })
      .run();
  async function expectKitFragment(audio: AudioStore) {
    const [fragment] = fragments();
    expect(fragments().map((f) => f.pages)).toEqual([kit.pages]);
    const map = fragment?.map ?? { segments: [], separatorMs: 0 };
    for (const [s, e] of map.segments) {
      expect(
        kit.segments.some(
          ([ks, ke]: [number, number]) =>
            ks <= s && e <= ke && e - s >= ke - ks - 40
        )
      ).toBe(true);
    }
    const bytes =
      (await audio.get(fragment?.objectKey ?? "")) ?? new Uint8Array();
    const [start, end] = map.segments.at(-1) ?? [0, 0];
    expect(oggOpusSeconds(bytes)).toBe(
      ((startsOf(map).at(-1) ?? 0) + end - start) / 1000
    );
  }
  function watching(
    onCall: (
      n: number,
      req: { continues: boolean; stream: string }
    ) => Error | undefined
  ) {
    const sent: number[] = [];
    let n = 0;
    const original = vad.label;
    spyOn(vad, "label").mockImplementation((req, packetsNow) => {
      n += 1;
      const failure = onCall(n, req);
      return failure
        ? Promise.reject(failure)
        : original(req, () => {
            const packets = packetsNow();
            sent.push(...(packets ?? []).map((p) => p.at));
            return packets;
          });
    });
    return sent;
  }
  async function labelAll(labelBatch: (sourceId: string) => Promise<boolean>) {
    // biome-ignore lint/performance/noAwaitInLoops: batch after batch
    while (await labelBatch(SOURCE)) {
      // the next batch
    }
  }
  async function lateOverBothSpans(stop: "none" | "fails" | "retreats") {
    const audio = memoryAudioStore();
    let vouched = Number.POSITIVE_INFINITY;
    const labelBatch = pageLabeler(env.db, audio, {
      batchPages: 3000,
      now: () => clock().getTime() + 11 * 60_000,
      vad,
      vouched: () => vouched,
    });
    await store(audio, 0, 100);
    await store(audio, 251);
    await labelAll(labelBatch);
    quiet([expected.pieces[1].start + 2000, expected.pieces[1].start + 5000]);
    await store(audio, 100, 251);
    const sent = watching((n) => {
      if (n === 2 && stop === "retreats") {
        vouched = expected.pieces[1].start;
      }
      return n === 2 && stop === "fails"
        ? new Error("the worker stopped")
        : undefined;
    });
    if (stop === "fails") {
      // Not `rejects`: it waits without letting the worker's answers in.
      const error = await labelAll(labelBatch).catch((e: Error) => e);
      expect(String(error)).toContain("the worker stopped");
    } else {
      await labelAll(labelBatch);
    }
    vouched = Number.POSITIVE_INFINITY;
    await labelAll(labelBatch);
    return { pieces: pieces(), sent: sent.toSorted(), timeline: timeline() };
  }
  function restamped(t0: number, at: number, jump: number) {
    const out = new Uint8Array(bin);
    for (let i = 0; i < PAGES; i += 1) {
      const end = t0 + (i + 1) * 100 + (i >= at ? jump : 0);
      new DataView(out.buffer).setUint32(i * 444, Math.floor(end / 1000));
    }
    return out;
  }
  const wholeHistory = (detail: string) =>
    tables.test(detail) &&
    (detail.startsWith("SCAN") ||
      (detail.endsWith("(source_id=?)") && !detail.includes("COVERING INDEX")));
  beforeEach(() => {
    env = testDb();
  });
  afterEach(() => {
    mock.restore();
    env.drop();
  });
  return {
    bin,
    dir,
    get env() {
      return env;
    },
    expected,
    expectKitFragment,
    fragments,
    kit,
    kitPieces,
    labelAll,
    lateOverBothSpans,
    ms,
    PAGES,
    pieces,
    quiet,
    restamped,
    SOURCE,
    setup,
    source,
    spanEnd,
    store,
    tables,
    timeline,
    vad,
    watching,
    wholeHistory,
  };
}
