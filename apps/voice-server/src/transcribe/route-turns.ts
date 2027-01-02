// Use the same support boundary as setup. Never promote an excerpt to a whole recording.
import { LOCAL_SPEECH_LANGUAGES } from "@life/server/src/core/local-speech-languages";
import type { Word } from "@voice/db/schema";

import type { CutSpan } from "../cut/index";
import { unioned } from "../shared/index";
import type { Switches } from "../store/index";
import type { Heard, Phrase } from "./speech-service";

type HeardTurn = Heard["turns"][number];

const ISO_CODES: Record<(typeof LOCAL_SPEECH_LANGUAGES)[number][0], string> = {
  en: "eng",
  fr: "fra",
  de: "deu",
  es: "spa",
  it: "ita",
  pt: "por",
};
const OURS = new Map<string, string>(
  LOCAL_SPEECH_LANGUAGES.map(([code]) => [code, ISO_CODES[code]])
);
const MIN_ROUTED_SECONDS = 1;
// Match voice-identity's integer slice bounds, including a turn like 0.4 to 1.4.
const SAMPLES_PER_SECOND = 16_000;
const sampleAt = (at: number): number => Math.trunc(at * SAMPLES_PER_SECOND);

interface Span {
  end: number;
  start: number;
}
const seconds = (turns: HeardTurn[]) =>
  turns.reduce((sum, t) => sum + t.end - t.start, 0);
const isInside = (turn: Span, at: number) => at >= turn.start && at < turn.end;
// The turn a word at `at` belongs to: the one holding it, else the nearest.
const turnAt = <T extends Span>(turns: T[], at: number) => {
  const containing = turns.find((t) => isInside(t, at));
  if (containing !== undefined) {
    return containing;
  }
  const distance = (t: T) =>
    Math.min(Math.abs(t.start - at), Math.abs(t.end - at));
  return turns.reduce<T | undefined>(
    (best, t) => (!best || distance(t) < distance(best) ? t : best),
    undefined
  );
};

type Spoken = { start: number; text: string }[];
// Whether no word with text starts inside the turn.
const isWordless = (turn: Span, words: Spoken) =>
  !words.some((w) => isInside(turn, w.start) && w.text.trim() !== "");

/**
 * How many routed turns MAI's `words` (in block seconds) leave wordless, among those it had to
 * hear: the ones the router judged, and any whose `local` words (the speech service's) the merge
 * drops for MAI's (`transcriptOf`).
 */
export const unheardOf = (routed: HeardTurn[], local: Spoken, words: Spoken) =>
  routed.filter(
    (t) => (isJudged(t) || !isWordless(t, local)) && isWordless(t, words)
  ).length;

export type Route = { kind: "whole" } | { kind: "turns"; routed: HeardTurn[] };

// The helper supplies the top VoxLingua language for turns of at least a second.
const LANGUAGE = /^[a-z]{2,3}$/;
const isJudged = (turn: HeardTurn) =>
  sampleAt(turn.end) - sampleAt(turn.start) >=
    MIN_ROUTED_SECONDS * SAMPLES_PER_SECOND &&
  turn.language !== null &&
  LANGUAGE.test(turn.language) &&
  turn.language !== "und";

export function routeIn(
  mode: Switches["transcriber"],
  heard: Pick<Heard, "turns">
): Route {
  if (mode === "mai") {
    return { kind: "whole" };
  }
  const routed =
    mode === "hybrid"
      ? heard.turns.filter(
          (t) => isJudged(t) && t.language !== null && !OURS.has(t.language)
        )
      : [];
  return { kind: "turns", routed };
}

// VoxLingua107 often gives a short phrase of a local language to a neighbor of it (Occitan, Yiddish), but then leaves
// the local ones a share: on public clips this keeps a third to over half of those here, and sends 99.7% of the others'.
const LEAST_LOCAL_SHARE = 0.05;
const shareOf = (phrase: Phrase, languages: Pick<ReadonlySet<string>, "has">) =>
  Object.entries(phrase.scores).reduce(
    (sum, [language, score]) => (languages.has(language) ? sum + score : sum),
    0
  );
const isPhraseIn = (
  languages: Pick<ReadonlySet<string>, "has">,
  phrase: Phrase
) =>
  languages.has(phrase.language) ||
  (phrase.worded && shareOf(phrase, languages) >= LEAST_LOCAL_SHARE);
/** Whether a dictated phrase is in a local language, or may be and has its words. */
export const isLocalPhrase = (phrase: Phrase) => isPhraseIn(OURS, phrase);

// Every language Parakeet writes in its own letters, more than Life sets a computer up for. Made-up dictations (1 Jan
// 2027) kept 96 to 100% of their letters in 20 of them and 88% in Greek; et, lt, lv and mt are the model's word alone.
// Any other (Thai, Hindi, Japanese, Arabic, Turkish) it writes as Latin sound-alikes.
const WRITTEN = new Set(
  "bg cs da de el en es et fi fr hr hu it lt lv mt nl pl pt ro ru sk sl sv uk".split(
    " "
  )
);
/** Whether Parakeet's words for a dictated phrase are real ones. */
export const isWrittenPhrase = (phrase: Phrase) => isPhraseIn(WRITTEN, phrase);
/** A dictation's phrases for its event, as in "oc 0.60 local 0.05, th 0.90 local 0.00 no words": never what was said. */
export const phrasesField = (phrases: Phrase[]) => ({
  phrases: phrases
    .map(
      (phrase) =>
        `${phrase.language} ${(phrase.scores[phrase.language] ?? 0).toFixed(2)} local ${shareOf(phrase, OURS).toFixed(2)}${phrase.worded ? "" : " no words"}`
    )
    .join(", "),
});

// No padding. A gap between two identified turns may contain local speech.
export function maiRanges(routed: HeardTurn[]): [number, number][] {
  return unioned(routed.map(({ start, end }) => [start, end]));
}

// MAI's words from the cut (cutOggOpus's spans), back in the block's seconds.
export function uncut(words: Word[], spans: CutSpan[]): Word[] {
  return words.flatMap((w) => {
    const span = spans.findLast((s) => s.at <= w.start) ?? spans[0];
    if (!span) {
      return [];
    }
    const shift = span.from - span.at;
    return [{ ...w, end: w.end + shift, start: w.start + shift }];
  });
}

// A word with no letter or digit, like a lone "?".
const MARK_ONLY = /^[^\p{L}\p{N}]+$/u;

// The block's transcript in storage format: the service's words outside the routed turns, MAI's
// (already in block seconds) inside them, each with the speaker of the turn it starts in, or of the
// nearest one; a mark alone ends the sentence before it, so it keeps that word's speaker (in a sliver
// of another voice it would open a turn of its own, and an ask it closes would read as two voices).
// Its language is MAI's when MAI heard most of it, else the longest spoken local language.
export function transcriptOf(
  { durationSeconds, turns, words }: Heard,
  routed: HeardTurn[],
  mai: { languageCode: string; words: Word[] } | null
) {
  // A word starting at or past the recording's last instant (MAI's clock may run past it, and a
  // turn holds only what starts before its end) is the routed turn's that ends there.
  const isRouted = (at: number) =>
    routed.some(
      (t) =>
        isInside(t, at) || (at >= durationSeconds && t.end >= durationSeconds)
    );
  const speakers = [...new Set(turns.map((t) => t.speaker))];
  const placed = [
    ...words
      .filter((w) => !isRouted(w.start))
      .map((w) => ({ ...w, fromMAI: false, logprob: null, spacing: " " })),
    ...(mai?.words ?? [])
      .filter((w) => isRouted(w.start))
      .map((w) => ({ ...w, fromMAI: true })),
  ].sort((a, b) => a.start - b.start);
  const turnOf: ReturnType<typeof turnAt<HeardTurn>>[] = [];
  for (const [i, w] of placed.entries()) {
    turnOf.push(
      i > 0 && MARK_ONLY.test(w.text) ? turnOf[i - 1] : turnAt(turns, w.start)
    );
  }
  const spoken = (language: string) =>
    seconds(
      turns.filter((t) => t.language === language && !routed.includes(t))
    );
  const [mostly = "und"] = [...OURS.keys()]
    .filter((language) => spoken(language) > 0)
    .sort((a, b) => spoken(b) - spoken(a));
  const languageCode =
    mai && seconds(routed) > seconds(turns) - seconds(routed)
      ? mai.languageCode
      : (OURS.get(mostly) ?? "und");
  return {
    language_code: languageCode,
    language_probability: 1,
    words: placed.flatMap((w, i) => {
      const before = placed[i - 1];
      const turn = turnOf[i];
      // MAI's spacing holds within one of its turns (some scripts have none); anywhere else, a space.
      const spacing =
        before?.fromMAI === true && w.fromMAI && turnOf[i - 1] === turn
          ? w.spacing
          : " ";
      return [
        ...(before && spacing ? [{ text: spacing, type: "spacing" }] : []),
        {
          end: w.end,
          logprob: w.logprob,
          speaker_id: turn ? `speaker_${speakers.indexOf(turn.speaker)}` : null,
          start: w.start,
          text: w.text,
          type: "word",
        },
      ];
    }),
  };
}
