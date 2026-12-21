import { expect, test } from "bun:test";

import { rawPages } from "@voice/db/schema";
import { eq } from "drizzle-orm";

import { pageProcessingBench } from "../test-support/page-processing-bench";
import { pageLabeler } from "./page-labels";

const bench = await pageProcessingBench();
const {
  setup,
  store,
  watching,
  vad,
  SOURCE,
  pieces,
  kitPieces,
  expected,
  labelAll,
} = bench;
test("the VAD worker failing on a batch's second piece: the first piece is kept and never sent again, and the rest is labeled on the next pass", async () => {
  const { at, audio, pages } = setup();
  at.clock += 11 * 60_000;
  await store(audio);
  const sent = watching((n) =>
    n === 2 ? new Error("the worker stopped") : undefined
  );
  expect(String(await pages.run().catch((error: unknown) => error))).toContain(
    "the worker stopped"
  );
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
  expect(String(await pages.run().catch((error: unknown) => error))).toContain(
    "the worker stopped"
  );
  await pages.run();
  const failed = calls.findIndex((c) => c.continues);
  expect(calls[failed + 1]).toEqual({
    continues: false,
    stream: calls[failed]?.stream ?? "",
  });
  expect(pieces()).toEqual(kitPieces());
});

test("a worker that dies mid-piece loses nothing: the piece is labeled again from its first page", async () => {
  const { audio, at } = setup();
  await store(audio);
  const labelBatch = pageLabeler(bench.db, audio, {
    batchPages: 100,
    now: () => at.clock,
    vad,
    vouched: () => Number.POSITIVE_INFINITY,
  });
  // Pages 0 to 99 are an open piece in the worker; then the worker ends.
  expect(await labelBatch(SOURCE)).toBe(true);
  vad.stop();
  await labelAll(labelBatch);
  expect(pieces()).toEqual(kitPieces());
  expect(
    bench.db.select().from(rawPages).where(eq(rawPages.labeled, false)).all()
  ).toEqual([]);
});

test("a call the worker can't answer settles: an exit rejects it, an unknown piece is refused", async () => {
  const request = {
    continues: false,
    end: 60_000,
    final: true,
    start: 0,
    stream: "exit",
  };
  const none = () => [];
  // packetsNow runs just before postMessage. Stop once that request is pending,
  // before the worker can answer on a later event loop turn.
  const pending = vad.label(request, () => {
    queueMicrotask(vad.stop);
    return [];
  });
  await expect(pending).rejects.toThrow("VAD worker");
  await expect(
    vad.label({ ...request, continues: true, stream: "nothing" }, none)
  ).rejects.toThrow("no piece");
  // The chain goes on.
  expect(
    (await vad.label({ ...request, end: 1000 }, none))?.probabilities
  ).toBeInstanceOf(Float32Array);
});
