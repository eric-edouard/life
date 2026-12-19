import { expect, test } from "bun:test";

import { sources, speechFragments } from "@voice/db/schema";

import { ingestState } from "../store/pages";
import { pageProcessingBench } from "../test-support/page-processing-bench";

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
} = bench;
test("an Omi source's pages are labeled as Kit labels them, and cut into Kit's fragment", async () => {
  const { audio, pages } = setup();
  expect(await store(audio)).toMatchObject({ labeledUntil: null });
  await pages.run();
  expect(pieces()).toEqual(kitPieces());
  expect(timeline()).toEqual(expected.timeline);
  expect(ingestState(bench.db, SOURCE).labeledUntil).toBe(
    new Date(spanEnd(1)).toISOString()
  );
  // Kit's quiet range came after the labels: the cut leaves it out.
  quiet(expected.quiet[0]);
  bench.db.delete(speechFragments).run();
  bench.db.update(sources).set({ pagesCutFrom: 0 }).run();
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

test("only audio the Mac vouched for is labeled", async () => {
  const { at, audio, pages } = setup();
  await store(audio);
  at.vouched = spanEnd(0) + 1000;
  await pages.run();
  expect(ingestState(bench.db, SOURCE).labeledUntil).toBe(
    new Date(spanEnd(0)).toISOString()
  );
  at.vouched = Number.POSITIVE_INFINITY;
  await pages.run();
  expect(pieces()).toEqual(kitPieces());
});
