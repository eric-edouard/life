import { afterAll, afterEach, expect, mock, spyOn } from "bun:test";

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
import { z } from "zod";

import { oggOpusSeconds } from "../src/cut/audio";
import { startsOf } from "../src/shared/job-map";
import type { AudioStore } from "../src/store/audio/audio-store";
import { memoryAudioStore } from "../src/store/audio/audio-store";
import { vadWorker } from "../src/thin-phone/page-audio";
import { pageLabeler } from "../src/thin-phone/page-labels";
import { pageProcessor } from "../src/thin-phone/page-processing";
import { storePages } from "../src/thin-phone/pages";
import { VAD_WORKER_URL } from "../src/worker-urls";
import { testDb } from "./testing";

const NumberPair = z.tuple([z.number(), z.number()]);
const ExpectedFragment = z.object({
  last: z.number(),
  pages: z.tuple([NumberPair]).rest(NumberPair),
  segments: z.tuple([NumberPair]).rest(NumberPair),
});
const ExpectedPiece = z.object({
  end: z.number(),
  first: z.number(),
  last: z.number(),
  probabilities: z.array(z.number()),
  speech: z.array(NumberPair),
  start: z.number(),
});
export const expectedPagesSchema = z.object({
  fragments: z.tuple([ExpectedFragment]).rest(ExpectedFragment),
  heardThrough: z.number(),
  kept: z.array(NumberPair),
  pieces: z.tuple([ExpectedPiece, ExpectedPiece]).rest(ExpectedPiece),
  quiet: z.tuple([NumberPair]).rest(NumberPair),
  timeline: z.array(
    z.object({
      audible: z.array(NumberPair),
      breaks: z.array(z.string()),
      end: z.number(),
      firstPage: z.number(),
      speech: z.array(NumberPair),
      start: z.number(),
      unanalyzed: z.array(NumberPair),
    })
  ),
});

const tables =
  /\b(page_pieces|raw_pages|transcription_jobs|speech_fragments)\b/;
export async function pageProcessingBench() {
  const vad = vadWorker(VAD_WORKER_URL);
  const dir = new URL("../../../fixtures/pages/", import.meta.url);
  const bin = new Uint8Array(
    await Bun.file(new URL("omi.bin", dir)).arrayBuffer()
  );
  const expected = expectedPagesSchema.parse(
    await Bun.file(new URL("expected.json", dir)).json()
  );
  const [kit] = expected.fragments;
  const SOURCE = "omi-pendant";

  const PAGES = bin.length / 444;
  const spanEnd = (i: number) => {
    const piece = expected.pieces[i];
    if (piece === undefined) {
      throw new Error(`missing expected piece ${i}`);
    }
    return piece.end;
  };
  const env = testDb();
  afterEach(() => {
    mock.restore();
    env.reset();
  });
  afterAll(() => {
    try {
      vad.stop();
    } finally {
      env.drop();
    }
  });

  function setup(batchPages = 3000) {
    const audio = memoryAudioStore();
    const at = {
      clock: clock().getTime(),
      pokes: 0,
    };
    const pages = pageProcessor(
      env.db,
      audio,
      {
        poke: () => {
          at.pokes += 1;
        },
      },
      { batchPages, now: () => at.clock, vad }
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
    expected.pieces.map(({ probabilities: _, ...p }) => p);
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
          ([ks, ke]) => ks <= s && e <= ke && e - s >= ke - ks - 40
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
    const original = vad.label.bind(vad);
    spyOn(vad, "label").mockImplementation((req, packetsNow) => {
      n += 1;
      const failure = onCall(n, req);
      return failure
        ? Promise.reject(failure)
        : original(req, () => {
            const packets = packetsNow();
            sent.push(...packets.map((p) => p.at));
            return packets;
          });
    });
    return sent;
  }
  async function labelAll(
    labelBatch: (sourceId: string) => Promise<boolean>
  ): Promise<void> {
    while (await labelBatch(SOURCE)) {
      // the next batch
    }
  }
  async function lateOverBothSpans(stop: "none" | "fails") {
    const audio = memoryAudioStore();
    const labelBatch = pageLabeler(env.db, audio, {
      batchPages: 3000,
      now: () => clock().getTime() + 11 * 60_000,
      vad,
    });
    await store(audio, 0, 100);
    await store(audio, 251);
    await labelAll(labelBatch);
    quiet([expected.pieces[1].start + 2000, expected.pieces[1].start + 5000]);
    await store(audio, 100, 251);
    const sent = watching((n) =>
      n === 2 && stop === "fails" ? new Error("the worker stopped") : undefined
    );
    if (stop === "fails") {
      // Not `rejects`: it waits without letting the worker's answers in.
      const error = await labelAll(labelBatch).catch((e: unknown) => e);
      expect(String(error)).toContain("the worker stopped");
    } else {
      await labelAll(labelBatch);
    }
    await labelAll(labelBatch);
    return {
      pieces: pieces(),
      sent: sent.toSorted((a, b) => a - b),
      timeline: timeline(),
    };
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
  return {
    db: env.db,
    reset: env.reset,
    expected,
    expectKitFragment,
    fragments,
    kit,
    kitPieces,
    labelAll,
    lateOverBothSpans,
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
