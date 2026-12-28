import { expect, test } from "bun:test";

import type { ParsedTranscript, Turn, Word } from "@voice/db/schema";

import {
  cleanClipRange,
  cleanRunOf,
  identitySampleCount,
  MIN_EVIDENCE_SAMPLES,
  MIN_OFFERED_CLIP_SAMPLES,
  sampleRange,
} from "./sample-quality";

const word = (start: number, end: number): Word => ({
  end,
  logprob: null,
  spacing: " ",
  speakerId: "speaker_0",
  start,
  text: "w",
});
const parsed = (turns: Turn[], words: Word[]): ParsedTranscript => ({
  languageCode: "eng",
  languageProbability: 1,
  turns,
  words,
});
const turn = (
  start: number,
  end: number,
  speakerId: string | null = "speaker_0"
): Turn => ({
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
    word(9, 12),
  ];
  // Runs: 0..4 (4 s) and 7.3..12 (4.7 s); the 3.04 s word between is out.
  expect(sampleRange(parsed([turn(0, 16)], words), 0)).toEqual([7.3, 12]);
});

test("no sample when the run left is shorter than a clean turn", () => {
  expect(
    sampleRange(parsed([turn(0, 8)], [word(0, 1), word(1.5, 8)]), 0)
  ).toBeNull();
});

test("no sample without a speaker, too short, or overlapping another speaker", () => {
  expect(sampleRange(parsed([turn(0, 5, null)], []), 0)).toBeNull();
  expect(sampleRange(parsed([turn(0, 1)], []), 0)).toBeNull();
  expect(sampleRange(parsed([turn(0, 1.28)], []), 0)).toBeNull();
  expect(sampleRange(parsed([turn(0, 1.28)], []), 0, 1)).toEqual([0, 1.28]);
  expect(
    sampleRange(parsed([turn(0, 5), turn(4, 9, "speaker_1")], []), 0)
  ).toBeNull();
  expect(
    sampleRange(parsed([turn(0, 1.28), turn(1, 2.5, "speaker_1")], []), 0, 1)
  ).toBeNull();
});

test("two stretched words: the run between them; none when all are stretched", () => {
  const words = [word(0, 4), word(4, 5.5), word(5.5, 9.5), word(9.5, 10)];
  expect(sampleRange(parsed([turn(0, 10)], words), 0)).toEqual([4, 5.5]);
  expect(cleanRunOf([word(0, 4), word(4, 8)], 3)).toBeNull();
  const clean = [word(0, 1)];
  expect(cleanRunOf(clean, 3)).toBe(clean);
});

test("cleanClipRange cuts overlapping turns to their longest clean single-speaker run of at least 3 s", () => {
  // Trailing overlap cut off (no words): 0..10 overlapped at 7..12 -> 0..7.
  expect(
    cleanClipRange(parsed([turn(0, 10), turn(7, 12, "speaker_1")], []), 0)
  ).toEqual([0, 7]);
  // Middle overlap splits into 0..2 and 4..12 -> picks longest 4..12.
  expect(
    cleanClipRange(parsed([turn(0, 12), turn(2, 4, "speaker_1")], []), 0)
  ).toEqual([4, 12]);
  // With timed words, drops words crossing into the overlap and keeps clean word bounds.
  const words = [word(0.2, 2), word(2.1, 4), word(4.1, 6.8), word(6.9, 9.5)];
  expect(
    cleanClipRange(parsed([turn(0, 10), turn(7, 12, "speaker_1")], words), 0)
  ).toEqual([0.2, 6.8]);
  // Clean run under 3 s returns null.
  expect(
    cleanClipRange(parsed([turn(0, 5), turn(2.5, 8, "speaker_1")], []), 0)
  ).toBeNull();
  // Fully overlapped turn returns null.
  expect(
    cleanClipRange(parsed([turn(2, 6), turn(0, 8, "speaker_1")], []), 0)
  ).toBeNull();
});

test("identitySampleCount and cleanClipRange match Python 16 kHz truncation and offered margin", () => {
  // [1.031, 4.031] truncates to 64495 - 16496 = 47,999 samples (< 48,000) in Python clips_of.
  expect(identitySampleCount(1.031, 4.031)).toBe(47_999);
  expect(
    cleanClipRange(parsed([turn(1.031, 4.031)], []), 0, MIN_EVIDENCE_SAMPLES)
  ).toBeNull();
  // 3.03 s clears confirm's 48,000-sample floor, but stays below the 3.05 s offered margin.
  expect(
    cleanClipRange(parsed([turn(1.031, 4.061)], []), 0, MIN_EVIDENCE_SAMPLES)
  ).toEqual([1.031, 4.061]);
  expect(
    cleanClipRange(
      parsed([turn(1.031, 4.061)], []),
      0,
      MIN_OFFERED_CLIP_SAMPLES
    )
  ).toBeNull();
  // 3.05 s (48,800 samples) clears the offered margin.
  expect(
    cleanClipRange(
      parsed([turn(1.031, 4.081)], []),
      0,
      MIN_OFFERED_CLIP_SAMPLES
    )
  ).toEqual([1.031, 4.081]);
});

test("a word with no length at the very start still counts, and a part of the turn bounds the sample", () => {
  const heard = parsed(
    [turn(0, 5)],
    [word(0, 0), word(0.5, 1.6), word(1.6, 5)]
  );
  expect(sampleRange(heard, 0)).toEqual([0, 1.6]);
  expect(sampleRange(parsed([turn(0, 20)], []), 0, undefined, [9, 12])).toEqual(
    [9, 12]
  );
});
