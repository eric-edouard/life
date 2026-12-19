import { expect, test } from "bun:test";

import type { TurnWord } from "@voice/db/schema";

import type { LoadedTurn } from "../transcribe/index";
import { clipOf } from "./naming-clips";

const T0 = Date.parse("2029-03-01T10:00:00Z");
const word = (start: number, end: number, text: string): TurnWord => ({
  end: T0 + end * 1000,
  spacing: " ",
  start: T0 + start * 1000,
  text,
});
const turnOf = (words: TurnWord[]): LoadedTurn => ({
  endSeconds: (T0 + 16_000) / 1000,
  endedAt: null,
  languageCode: "eng",
  person: null,
  ref: { capturedAt: new Date(T0).toISOString(), jobId: "job", turnIndex: 0 },
  speaker: "Speaker 1",
  speakerLabel: "speaker_0",
  startSeconds: T0 / 1000,
  text: words.map((w) => w.text).join(" "),
  words,
});

test("a turn with a stretched word plays its longest clean run, never the speech the word hid", () => {
  const clip = clipOf(
    "conv",
    turnOf([
      word(0, 1, "short"),
      word(1, 5, "stretched"),
      word(5, 7, "clean"),
      word(7, 9, "run"),
    ]),
    null
  );
  expect(clip.text).toBe("clean run");
  expect(clip.at).toBe(new Date(T0 + 5000).toISOString());
  expect(clip.words[0]?.[0]).toBe(0);
  expect(clip.until).toBe(new Date(T0 + 9_000).toISOString());
});

test("a clean turn plays from its start", () => {
  const clip = clipOf(
    "conv",
    turnOf([word(0.5, 2, "all"), word(2, 3, "clean")]),
    null
  );
  expect(clip.text).toBe("all clean");
  expect(clip.words[0]?.[0]).toBe(500);
});
