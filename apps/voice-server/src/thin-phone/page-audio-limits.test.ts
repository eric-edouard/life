import { expect, test } from "bun:test";

import { pageProcessingBench } from "../test-support/page-processing-bench";
import { PACKET_MS } from "./page-rules";

const { expected, setup, store, pieces, watching, spanEnd, quiet, kitPieces } =
  await pageProcessingBench();
const dictation = (): [number, number] => [
  expected.pieces[1].start + 2000,
  expected.pieces[1].start + 5000,
];

test("dictation is never decoded: a quiet range known before labeling is silence to Silero", async () => {
  const { audio, pages } = setup();
  await store(audio);
  // Inside the second span's first sentence, which Kit hears as speech.
  const range = dictation();
  quiet(range);
  await pages.run();
  const speech = pieces().flatMap((p) => p.speech);
  expect(
    speech.some(([s, e]) => s < range[1] - 1000 && e > range[0] + 1000)
  ).toBe(false);
});

test("a quiet range the Mac reports while a piece waits for Silero: none of its audio goes", async () => {
  const { audio, pages } = setup();
  await store(audio);
  const range = dictation();
  const sent = watching((n) => {
    if (n === 1) {
      quiet(range);
    }
  });
  await pages.run();
  expect(sent.some((at) => at < range[1] && at + PACKET_MS > range[0])).toBe(
    false
  );
});

test("the Mac's mark read again when Silero takes a piece: one past it is refused and none of its packets goes, the piece before is kept and never sent again", async () => {
  const { at, audio, pages } = setup();
  at.clock += 11 * 60_000;
  await store(audio);
  const sent = watching((n) => {
    if (n === 2) {
      at.vouched = spanEnd(0) + 1000;
    }
  });
  await pages.run();
  expect(pieces().map((p) => p.first)).toEqual([expected.pieces[0].first]);
  expect(sent.every((t) => t < spanEnd(0) + 1000)).toBe(true);
  at.vouched = Number.POSITIVE_INFINITY;
  await pages.run();
  expect(new Set(sent).size).toBe(sent.length);
  expect(pieces()).toEqual(kitPieces());
});
