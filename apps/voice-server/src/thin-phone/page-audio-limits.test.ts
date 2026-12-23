import { expect, mock, test } from "bun:test";

import { addQuietRange, quietRangeInput } from "../store/quiet-ranges";
import { pageProcessingBench } from "../test-support/page-processing-bench";
import { PACKET_MS } from "./page-rules";

const {
  db,
  expected,
  fragments,
  setup,
  store,
  pieces,
  watching,
  quiet,
  reset,
} = await pageProcessingBench();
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

test("a quiet range that comes while a piece waits for Silero: none of its audio goes", async () => {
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

test("what he dictates to the Android app is cut from its raw pages; the iPhone's own source is not, as it cut them itself", async () => {
  const [from, to] = dictation();
  const heardIn = async (source: string) => {
    const { at, audio, pages } = setup();
    addQuietRange(
      db,
      quietRangeInput.parse({
        endedAt: new Date(to).toISOString(),
        id: crypto.randomUUID(),
        source,
        startedAt: new Date(from).toISOString(),
      })
    );
    await store(audio);
    const given = watching(() => undefined);
    await pages.run();
    // Nothing more comes: all of it is cut.
    at.clock += 11 * 60_000;
    await pages.run();
    const touches = ([s, e]: [number, number]) => s < to && e > from;
    const sent = fragments().flatMap((f) => f.map.segments);
    expect(sent.length).toBeGreaterThan(0);
    return {
      given: given.some((t) => touches([t, t + PACKET_MS])),
      sent: sent.some(([s, e]) => touches([s, e])),
      speech: pieces().some((p) =>
        p.speech.some(([s, e]) => s < to - 1000 && e > from + 1000)
      ),
    };
  };
  expect(await heardIn("android-dictation")).toEqual({
    given: false,
    sent: false,
    speech: false,
  });
  mock.restore();
  reset();
  expect(await heardIn("dictation")).toEqual({
    given: true,
    sent: true,
    speech: true,
  });
});
