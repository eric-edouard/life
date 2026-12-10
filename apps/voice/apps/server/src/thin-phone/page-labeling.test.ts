import { expect, test } from "bun:test";
import { sources, speechFragments } from "@voice/db/schema";
import { ingestState } from "../store/pages";
import { pageProcessingBench } from "../test-support/page-processing-bench";
import { PACKET_MS } from "./page-rules";

const bench = await pageProcessingBench();
const {
  expected,
  kit,
  SOURCE,
  spanEnd,
  setup,
  store,
  source,
  pieces,
  timeline,
  kitPieces,
  quiet,
  expectKitFragment,
  watching,
} = bench;
test("an Omi source's pages are labeled as Kit labels them, and cut into Kit's fragment", async () => {
  const { audio, pages } = setup();
  expect(await store(audio)).toMatchObject({ labeledUntil: null });
  await pages.run();
  expect(pieces()).toEqual(kitPieces());
  expect(timeline()).toEqual(expected.timeline);
  expect(ingestState(bench.env.db, SOURCE).labeledUntil).toBe(
    new Date(spanEnd(1)).toISOString()
  );
  // Kit's quiet range came after the labels: the cut leaves it out.
  quiet(expected.quiet[0]);
  bench.env.db.delete(speechFragments).run();
  bench.env.db.update(sources).set({ pagesCutFrom: 0 }).run();
  await pages.run();
  await expectKitFragment(audio);
  // Heard through the labeled audio less 3 s; the speech after the fragment waits.
  expect(source()?.heardThrough?.getTime()).toBe(expected.heardThrough);
  expect(source()?.sentThrough?.getTime()).toBe(expected.kept.at(-1)[0]);
  expect(source()?.pagesCutFrom).toBe(kit.last + 1);
});

test("batches of 100 pages label as one: a piece goes on across a batch's end", async () => {
  const { audio, pages } = setup(100);
  await store(audio);
  await pages.run();
  expect(pieces()).toEqual(kitPieces());
  expect(timeline()).toEqual(expected.timeline);
});

test("dictation is never decoded: a quiet range known before labeling is silence to Silero", async () => {
  const { audio, pages } = setup();
  await store(audio);
  // Inside the second span's first sentence, which Kit hears as speech.
  const range: [number, number] = [
    expected.pieces[1].start + 2000,
    expected.pieces[1].start + 5000,
  ];
  quiet(range);
  await pages.run();
  const speech = pieces().flatMap((p) => p.speech);
  expect(
    speech.some(([s, e]) => s < range[1] - 1000 && e > range[0] + 1000)
  ).toBe(false);
});

test("only audio the Mac vouched for is labeled", async () => {
  const { at, audio, pages } = setup();
  await store(audio);
  at.vouched = spanEnd(0) + 1000;
  await pages.run();
  expect(ingestState(bench.env.db, SOURCE).labeledUntil).toBe(
    new Date(spanEnd(0)).toISOString()
  );
  at.vouched = Number.POSITIVE_INFINITY;
  await pages.run();
  expect(pieces()).toEqual(kitPieces());
});

test("a quiet range the Mac reports while a piece waits for Silero: none of its audio goes", async () => {
  const { audio, pages } = setup();
  await store(audio);
  const range: [number, number] = [
    expected.pieces[1].start + 2000,
    expected.pieces[1].start + 5000,
  ];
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
