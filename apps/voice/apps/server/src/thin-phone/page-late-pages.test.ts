import { expect, mock, test } from "bun:test";
import { events, rawPages } from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { memoryAudioStore } from "../store/audio-store";
import { pageProcessingBench } from "../test-support/page-processing-bench";
import { pageLabeler } from "./page-labels";

const bench = await pageProcessingBench();
const {
  vad,
  expected,
  SOURCE,
  setup,
  store,
  fragments,
  pieces,
  timeline,
  kitPieces,
  watching,
  labelAll,
  lateOverBothSpans,
  restamped,
} = bench;
test("the VAD worker failing on a batch's second piece: the first piece is kept and never sent again, and the rest is labeled on the next pass", async () => {
  const { at, audio, pages } = setup();
  at.clock += 11 * 60_000;
  await store(audio);
  const sent = watching((n) =>
    n === 2 ? new Error("the worker stopped") : undefined
  );
  await pages.run().catch(() => undefined);
  expect(pieces()[0]?.first).toBe(expected.pieces[0].first);
  await pages.run();
  expect(new Set(sent).size).toBe(sent.length);
  expect(pieces()).toEqual(kitPieces());
});

test("the VAD worker failing on a piece carried over from the batch before: it is labeled again from its first page in a fresh stream, never continued", async () => {
  const { at, audio, pages } = setup(100);
  at.clock += 11 * 60_000;
  await store(audio);
  const calls: { continues: boolean; stream: string }[] = [];
  watching((_, req) => {
    calls.push({ continues: req.continues, stream: req.stream });
    return req.continues && calls.filter((c) => c.continues).length === 1
      ? new Error("the worker stopped")
      : undefined;
  });
  await pages.run().catch(() => undefined);
  await pages.run();
  const failed = calls.findIndex((c) => c.continues);
  expect(calls[failed + 1]).toEqual({
    continues: false,
    stream: calls[failed]?.stream ?? "",
  });
  expect(pieces()).toEqual(kitPieces());
});

test.each(["fails", "retreats"] as const)(
  "a late batch stopped part way (%s) is placed again as on one pass: the same pieces, breaks and packets, none sent twice",
  async (stop) => {
    const whole = await lateOverBothSpans("none");
    mock.restore();
    bench.env.reset();
    const resumed = await lateOverBothSpans(stop);
    expect(resumed).toEqual(whole);
    expect(new Set(resumed.sent).size).toBe(resumed.sent.length);
  }
);

test("a late piece the worker fails on leaves the open piece of the same source in its stream", async () => {
  const audio = memoryAudioStore();
  // The second span stays open, past what the Mac vouches for.
  let vouched = expected.pieces[1].start + 5000;
  const labelBatch = pageLabeler(bench.env.db, audio, {
    batchPages: 3000,
    now: () => Date.now() + 11 * 60_000,
    vad,
    vouched: () => vouched,
  });
  await store(audio, 0, 40);
  await store(audio, 50);
  await labelAll(labelBatch);
  await store(audio, 40, 50);
  const calls: { continues: boolean; stream: string }[] = [];
  watching((n, req) => {
    calls.push({ continues: req.continues, stream: req.stream });
    return n === 1 ? new Error("the worker stopped") : undefined;
  });
  await labelAll(labelBatch).catch(() => undefined);
  vouched = Number.POSITIVE_INFINITY;
  await labelAll(labelBatch);
  const open = calls.find((c) =>
    c.stream.endsWith(`#${expected.pieces[1].first}`)
  );
  expect(open?.continues).toBe(true);
});

test("a late page is labeled on its own, and its speech is cut", async () => {
  const { at, audio, pages } = setup();
  // The second span's first pages, just before its speech, come after labeling went past them.
  await store(audio, 0, 171);
  await store(audio, 181);
  at.clock += 11 * 60_000;
  await pages.run();
  await store(audio, 171, 181);
  await pages.run();
  expect(pieces().some((p) => p.first === 171)).toBe(true);
  const late = bench.env.db
    .select()
    .from(events)
    .where(eq(events.name, "pages.late"))
    .all();
  expect(late.map((e) => e.fields)).toEqual([
    { first: 171, last: 180, source: SOURCE },
  ]);
  expect(
    bench.env.db
      .select()
      .from(rawPages)
      .where(eq(rawPages.labeled, false))
      .all()
  ).toEqual([]);
  expect(
    fragments().some((f) => f.pages.some(([a, z]) => a <= 171 && z >= 171))
  ).toBe(true);
  // The late pages are a span of their own; the span after the hole keeps its breaks.
  expect(timeline().map((s) => [s.firstPage, s.breaks])).toEqual([
    [0, []],
    [171, []],
    [181, ["missingPages", "timeGap"]],
  ]);
});

test("a span going on after a piece that caught up has no false unanalyzed seam", async () => {
  const { audio, pages } = setup();
  // 25 records end at 2.5 s and the batch is labeled whole; the next records' stamps jump 1.5 s.
  const t0 = expected.pieces[0].start as number;
  const records = restamped(t0, 25, 1500);
  await store(audio, 0, 25, records);
  await pages.run();
  await store(audio, 25, 45, records);
  await pages.run();
  const [span] = timeline();
  expect(timeline()).toHaveLength(1);
  expect(span?.unanalyzed).toEqual([]);
  expect(span?.start).toBe(t0);
});

test("voice-a-polish-page-state: committed late rows survive state eviction and a labeler restart without another service request", async () => {
  const { audio, at } = setup();
  at.clock += 11 * 60_000;
  const options = {
    batchPages: 3000,
    now: () => at.clock,
    vad,
    vouched: () => Number.POSITIVE_INFINITY,
  };
  const label = pageLabeler(bench.env.db, audio, options);
  await store(audio, 0, 100);
  await store(audio, 251);
  await labelAll(label);
  await store(audio, 100, 251);
  const sent = watching(() => undefined);
  await labelAll(label);
  expect(sent.length).toBeGreaterThan(0);
  const kept = pieces();
  sent.length = 0;
  // Successful save releases completed late state; disk rows own the result from then on.
  await labelAll(label);
  const restarted = pageLabeler(bench.env.db, audio, options);
  await labelAll(restarted);
  expect(sent).toEqual([]);
  expect(pieces()).toEqual(kept);
});
