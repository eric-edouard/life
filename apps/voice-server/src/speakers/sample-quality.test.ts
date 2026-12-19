import { expect, test } from "bun:test";
import type { ParsedTranscript } from "@voice/db/schema";
import { sampleRange } from "./sample-quality";

const word = (start: number, end: number) => ({
  end,
  logprob: null,
  spacing: " ",
  speakerId: "speaker_0",
  start,
  text: "w",
});
const parsed = (
  turns: ParsedTranscript["turns"],
  words: ReturnType<typeof word>[]
): ParsedTranscript =>
  ({ languageCode: "eng", turns, words }) as unknown as ParsedTranscript;
const turn = (start: number, end: number, speakerId = "speaker_0") => ({
  end,
  speakerId,
  start,
  text: "…",
});

test("a clean turn is sampled whole", () => {
  expect(
    sampleRange(parsed([turn(0, 5)], [word(0, 2), word(2, 5)]), 0)
  ).toEqual([0, 5]);
});

// live-unattributed-wake (19 Dec 2026): a 16 s ask holding one 3.04 s word gave no sample, so its speaker was
// never named and the ask was refused as unsure.
test("a stretched word is left out: the longest run of words around it is sampled", () => {
  const words = [
    word(0, 1),
    word(1, 4),
    word(4.2, 7.24),
    word(7.3, 9),
    word(9, 16),
  ].map((w, i) => (i === 4 ? { ...w, end: 12 } : w));
  // Runs: 0..4 (4 s) and 7.3..12 (4.7 s); the 3.04 s word between is out.
  expect(sampleRange(parsed([turn(0, 16)], words), 0)).toEqual([7.3, 12]);
});

test("no sample when the run left is shorter than a clean turn", () => {
  expect(
    sampleRange(parsed([turn(0, 8)], [word(0, 1), word(1.5, 8)]), 0)
  ).toBeNull();
});

test("no sample without a speaker, too short, or overlapping another speaker", () => {
  expect(
    sampleRange(parsed([{ ...turn(0, 5), speakerId: null } as never], []), 0)
  ).toBeNull();
  expect(sampleRange(parsed([turn(0, 1)], []), 0)).toBeNull();
  expect(
    sampleRange(parsed([turn(0, 5), turn(4, 9, "speaker_1")], []), 0)
  ).toBeNull();
});
