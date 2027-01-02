import { describe, expect, test as it } from "bun:test";

import type { Word } from "@voice/db/schema";

import { cutOggOpus, pendantOggOpus } from "../cut/index";
import { parseTranscript, textOf } from "./provider-transcript";
import { maiRanges, routeIn, transcriptOf, uncut } from "./route-turns";
import type { Heard } from "./speech-service";

// VoxLingua's scores for a turn heard in `language`, roughly as it gives them; null when unjudged.
const SCORES: Record<string, { en: number; fr: number; th: number }> = {
  en: { en: 0.95, fr: 0.02, th: 0.001 },
  fr: { en: 0.02, fr: 0.95, th: 0.001 },
  th: { en: 0.02, fr: 0.01, th: 0.9 },
};
const turn = (
  start: number,
  end: number,
  speaker: string,
  language: string | null
) => ({
  end,
  language,
  scores:
    language !== null && language !== "" ? (SCORES[language] ?? null) : null,
  speaker,
  start,
});
const word = (start: number, text: string) => ({
  end: start + 0.3,
  start,
  text,
});
const heard = (turns: Heard["turns"], words: Heard["words"]): Heard => ({
  durationSeconds: 60,
  models: {},
  turns,
  words,
});
it("only explicit whole-recording consent routes a full block", () => {
  const block = heard([turn(0, 5, "0", "ja")], []);
  expect(routeIn("local", block)).toEqual({ kind: "turns", routed: [] });
  expect(routeIn("mai", block)).toEqual({ kind: "whole" });
  expect(routeIn("hybrid", block)).toEqual({
    kind: "turns",
    routed: block.turns,
  });
});

it("six languages stay local, other identified languages route from one second", () => {
  const local = ["en", "fr", "de", "es", "it", "pt", null, "und", ""].map(
    (code, i) => turn(i, i + 1, "0", code)
  );
  const foreign = ["th", "ja", "ar", "nl"].map((code, i) =>
    turn(10 + i, 11 + i, "0", code)
  );
  const block = heard([...local, turn(9, 9.99, "1", "ja"), ...foreign], []);
  expect(routeIn("hybrid", block)).toEqual({ kind: "turns", routed: foreign });
  expect(routeIn("hybrid", heard([], [word(1, "hi")]))).toEqual({
    kind: "turns",
    routed: [],
  });
});

describe("mai-sample-threshold", () => {
  it("routes exactly 16000 samples at a fractional start, but keeps a shorter turn local", () => {
    const start = 0.4;
    const end = 1.4;
    const rate = 16_000;
    const second = turn(start, end, "0", "ja");
    const shorter = turn(start, end - 1 / rate, "0", "ja");
    expect(routeIn("hybrid", heard([second], []))).toStrictEqual({
      kind: "turns",
      routed: [second],
    });
    expect(routeIn("hybrid", heard([shorter], []))).toStrictEqual({
      kind: "turns",
      routed: [],
    });
  });
});

it("even a majority of routed speech cannot export a local turn or an unjudged gap", () => {
  const first = turn(0, 20, "0", "ko");
  const last = turn(21, 40, "1", "th");
  const block = heard(
    [first, turn(20, 21, "1", "fr"), last],
    [word(20, "oui")]
  );
  expect(routeIn("hybrid", block)).toEqual({
    kind: "turns",
    routed: [first, last],
  });
  expect(maiRanges([first, last, turn(40, 41, "1", "ko")])).toEqual([
    [0, 20],
    [21, 41],
  ]);
});

const maiWord = (start: number, text: string, spacing = ""): Word => ({
  end: start + 0.2,
  logprob: -0.1,
  spacing,
  speakerId: "speaker_0",
  start,
  text,
});

describe("adjacent speakers", (): void => {
  const boundary = 3.2;
  const duration = 6.4;
  const packetCount = 320;
  const durationMs = 6400;
  const secondWord = 0.4;
  const opusFrame = 8;
  it("mai-speaker-boundary: the first word of the next turn keeps its speaker and spacing", (): void => {
    const ja = turn(boundary, duration, "B", "ja");
    const block = heard([turn(0, boundary, "A", "en"), ja], [word(1, "Hello")]);
    const packets = Array.from(
      { length: packetCount },
      () => new Uint8Array([opusFrame, 0])
    );
    const cut = cutOggOpus(
      pendantOggOpus(packets, durationMs),
      maiRanges([ja])
    );
    const words = uncut(
      [maiWord(0, "東京"), maiWord(secondWord, "です")],
      cut?.spans ?? []
    );
    const { transcript } = parseTranscript(
      transcriptOf(block, [ja], { languageCode: "jpn", words })
    );
    expect(transcript.words.map((w) => w.speakerId)).toStrictEqual([
      "speaker_0",
      "speaker_1",
      "speaker_1",
    ]);
    expect(textOf(transcript.words)).toBe("Hello 東京です");
  });
});

it("MAI's words come back to the block's seconds by the span they fall in", () => {
  const spans = [
    { at: -0.0065, from: 9.75 },
    { at: 10.5, from: 29.75 },
  ];
  expect(
    uncut([maiWord(1, "a"), maiWord(11, "b")], spans).map((w) => w.start)
  ).toEqual([1 + 9.75 + 0.0065, 11 + 29.75 - 10.5]);
});

it("the transcript: the service's words outside routed turns, MAI's inside, each with its turn's speaker", () => {
  const thai = turn(10, 20, "7", "th");
  const block = heard(
    [turn(0, 10, "3", "en"), thai, turn(20, 30, "3", "en")],
    [
      word(1, "Hello"),
      word(2, "there."),
      word(12, "noise"),
      word(21, "Bye."),
      word(35, "late"),
    ]
  );
  const raw = transcriptOf(block, [thai], {
    languageCode: "tha",
    words: [maiWord(11, "สวัส"), maiWord(11.3, "ดี"), maiWord(25, "outside")],
  });
  const { transcript } = parseTranscript(raw);
  expect(textOf(transcript.words)).toBe("Hello there. สวัสดี Bye. late");
  expect(transcript.words.map((w) => w.speakerId)).toEqual([
    "speaker_0",
    "speaker_0",
    "speaker_1",
    "speaker_1",
    "speaker_0",
    "speaker_0",
  ]);
  expect(transcript.turns.map((t) => t.text)).toEqual([
    "Hello there.",
    "สวัสดี",
    "Bye.",
    "late",
  ]);
  expect(transcript.languageCode).toBe("eng");
  expect(transcriptOf(block, [thai], null).language_code).toBe("eng");
  expect(
    transcriptOf(heard([turn(0, 5, "0", null)], []), [], null).language_code
  ).toBe("und");
});

it("a mark alone keeps the speaker of the word before it", () => {
  // The question's "?" starts in a sliver the service gave another voice.
  const block = heard(
    [turn(0, 5.3, "3", "en"), turn(5.4, 5.7, "9", null)],
    [word(4, "Is"), word(4.4, "it"), word(5, "raining"), word(5.4, "?")]
  );
  const { transcript } = parseTranscript(transcriptOf(block, [], null));
  expect(transcript.turns.map((t) => [t.speakerId, t.text])).toEqual([
    ["speaker_0", "Is it raining ?"],
  ]);
  // Words in that sliver still open the other voice's turn.
  const two = heard(block.turns, [word(5, "raining"), word(5.4, "Yes")]);
  expect(
    parseTranscript(transcriptOf(two, [], null)).transcript.turns.map(
      (t) => t.speakerId
    )
  ).toEqual(["speaker_0", "speaker_1"]);
});

it("MAI's words at or past the recording's last instant stay with the turn that ends there, the whole recording's stand-in included", () => {
  // No speech service: the whole 5 s recording is the one turn MAI hears (`hearFirst`'s stand-in).
  const whole = turn(0, 5, "mai", null);
  const recording: Heard = {
    durationSeconds: 5,
    models: {},
    turns: [whole],
    words: [],
  };
  const raw = transcriptOf(recording, [whole], {
    languageCode: "tha",
    words: [maiWord(4.6, "สวัส"), maiWord(5, "ดี"), maiWord(5.1, "ครับ")],
  });
  expect(textOf(parseTranscript(raw).transcript.words)).toBe("สวัสดีครับ");
  // A routed turn that ends before the recording does keeps only what starts inside it.
  const early = turn(0, 4, "7", "th");
  const longer = { ...recording, turns: [early, turn(4, 5, "3", "en")] };
  const cut = transcriptOf(longer, [early], {
    languageCode: "tha",
    words: [maiWord(1, "สวัส"), maiWord(5, "late")],
  });
  expect(textOf(parseTranscript(cut).transcript.words)).toBe("สวัส");
});
