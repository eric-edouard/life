// A clip of live audio, heard on this computer: which turn each word is in, what stretch of each turn to compare, and
// what may have gone unheard. Shared by every ask spoken near the pendant; what starts one is its trigger's own folder.
import { LOCAL_SPEECH_LANGUAGES } from "@life/server/src/core/local-speech-languages";
import type { ParsedTranscript } from "@voice/db/schema";

import { cleanClipRange, RECOGNITION } from "../../speakers/index";
import { routeIn } from "../../transcribe/index";
import type { Heard } from "../../transcribe/index";
import { MIN_CLEAN_SAMPLES } from "./turn-voices";

/**
 * Maximum gap (seconds) between a word's span and the nearest turn, or two turns of one speaker, to absorb ASR
 * (Parakeet) vs. diarization (Sortformer) onset/offset jitter (~180 ms observed live). Any word matched this way expands that
 * turn's ECAPA sample range (without crossing another turn) so its audio enters voice verification.
 */
const BOUNDARY_SLACK = 0.35;
export const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
/** Nothing but sentence marks. Never "%", "€" or "+": those are said, and leaving one out changes his request. */
const SENTENCE_MARKS = /^[.,?!;:…。，、？！]+$/u;

/** `words` as one text, joined by single spaces, and where each one is in it. */
export function joinedOf(words: readonly { text: string }[]) {
  const spans: { end: number; start: number }[] = [];
  const parts: string[] = [];
  let cursor = 0;
  for (const w of words) {
    const token = w.text.trim();
    spans.push({ end: cursor + token.length, start: cursor });
    parts.push(token);
    cursor += token.length + 1;
  }
  return { spans, text: parts.join(" ") };
}

/** Expands untrimmed edges of `base` to cover boundary-slack words owned by turn `i`, without crossing other speakers. */
export function expandedSampleRange(
  heard: Pick<Heard, "turns">,
  words: readonly { end: number; start: number }[],
  owners: readonly (number | null)[],
  i: number,
  base: [number, number]
): [number, number] | null {
  const self = heard.turns[i];
  let [start, end] = base;
  const canExpandStart = self !== undefined && start <= self.start;
  const canExpandEnd = self !== undefined && end >= self.end;
  for (const [wIdx, owner] of owners.entries()) {
    if (owner !== i) continue;
    const w = words[wIdx];
    if (!w) continue;
    if (canExpandStart && w.start < start) start = w.start;
    if (canExpandEnd && w.end > end) end = w.end;
  }
  if (self) {
    for (const [j, other] of heard.turns.entries()) {
      if (j === i || other.speaker === self.speaker) continue;
      if (other.end <= self.start && other.end > start) start = other.end;
      if (other.start >= self.end && other.start < end) end = other.start;
    }
  }
  return end > start ? [start, end] : null;
}

type HeardTurn = Heard["turns"][number];

const isHeardLanguage = (language: string | null): boolean =>
  LOCAL_SPEECH_LANGUAGES.some(([code]) => code === language);

/**
 * Thai by guess or by score: the local model writes other words for it, so it is never taken as a wrong guess. The
 * scores say nothing beside a heard language: for a sure German turn all three are tiny leftovers.
 */
const isThai = ({ language, scores }: HeardTurn): boolean =>
  language === "th" ||
  (!isHeardLanguage(language) &&
    scores !== null &&
    scores.th > Math.max(scores.en, scores.fr));

/** Whether a turn may be in a language the local model does not hear: what the spoken path sends to MAI, or Thai. */
export const isForeign = (turn: HeardTurn): boolean => {
  const route = routeIn("hybrid", { turns: [turn] });
  return isThai(turn) || route.kind === "whole" || route.routed.length > 0;
};

/**
 * Whether his request may hold words the local model did not hear. Judged on `his` turns in it alone: Thai refuses;
 * another guess on a turn under `shortTurnSeconds` is taken as wrong beside another of them in a heard language.
 */
export const isLanguageUnheard = (his: HeardTurn[]): boolean =>
  his.some(
    (t) =>
      isThai(t) ||
      (isForeign(t) &&
        !(
          t.end - t.start < RECOGNITION.shortTurnSeconds &&
          his.some((other) => isHeardLanguage(other.language))
        ))
  );

/** Numeric diagnostics for `words_outside_turns` (counts and milliseconds only, never words). */
export function outsideStatsOf(heard: Pick<Heard, "turns" | "words">): {
  maxGapMs: number;
  outsideCount: number;
} {
  let outsideCount = 0;
  let maxGapS = 0;
  for (const w of heard.words) {
    const text = w.text.trim();
    if (text === "" || SENTENCE_MARKS.test(text)) continue;
    let overlaps = 0;
    let nearest = Number.POSITIVE_INFINITY;
    for (const t of heard.turns) {
      if (w.end > t.start && w.start < t.end) {
        overlaps += 1;
        nearest = 0;
      } else {
        const gap = w.end <= t.start ? t.start - w.end : w.start - t.end;
        if (gap < nearest) nearest = gap;
      }
    }
    if (overlaps !== 1 && nearest > BOUNDARY_SLACK) {
      outsideCount += 1;
      if (Number.isFinite(nearest) && nearest > maxGapS) maxGapS = nearest;
    }
  }
  return { maxGapMs: Math.round(maxGapS * 1000), outsideCount };
}

/** Each word on its speaker turn. */
export interface PlacedWords {
  owners: (number | null)[];
  /** Every turn each word touches or sits beside (single-speaker only). */
  touching: number[][];
  /** Every turn each word overlaps or sits within `BOUNDARY_SLACK` of, regardless of speaker. */
  wordTurns: number[][];
  words: Heard["words"];
}

/**
 * Assigns each non-empty word to its speaker turn: strict overlap, else the turns within `BOUNDARY_SLACK`; between two
 * turns of one speaker, the later one.
 */
export function placedWordsOf(
  heard: Pick<Heard, "turns" | "words">
): PlacedWords {
  const nearTurnsOf = (w: { end: number; start: number }): number[] => {
    const within = (slack: number) =>
      heard.turns.flatMap((t, i) =>
        w.end > t.start - slack && w.start < t.end + slack ? [i] : []
      );
    const overlapped = within(0);
    // Absorb Parakeet-vs-Sortformer onset/offset jitter.
    return overlapped.length > 0 ? overlapped : within(BOUNDARY_SLACK);
  };
  const turnsOf = (w: { end: number; start: number }): number[] => {
    const near = nearTurnsOf(w);
    const speakers = new Set(near.map((i) => heard.turns[i]?.speaker));
    return speakers.size === 1 ? near : [];
  };
  // A sentence mark alone that no turn holds is not a word anyone said: the local model can end quiet audio with a "."
  // or "?" of no length, which refused his whole request (23 Dec 2026).
  const words = heard.words.filter(
    (w) =>
      w.text.trim() !== "" &&
      (!SENTENCE_MARKS.test(w.text.trim()) || nearTurnsOf(w).length > 0)
  );
  const touching = words.map((w) => turnsOf(w));
  return {
    owners: touching.map((t) => t.at(-1) ?? null),
    touching,
    wordTurns: words.map((w) => nearTurnsOf(w)),
    words,
  };
}

/** `heard` as the transcript the clean-range readers take: its turns and word times, no text by turn. */
export const turnsOnlyOf = (
  heard: Pick<Heard, "turns" | "words">
): ParsedTranscript => ({
  languageCode: "",
  languageProbability: 0,
  turns: heard.turns.map((t) => ({
    end: t.end,
    speakerId: t.speaker,
    start: t.start,
    text: "",
  })),
  words: heard.words.map((w) => ({
    ...w,
    logprob: null,
    spacing: " ",
    speakerId: null,
  })),
});

/** Clean ECAPA sample range per turn (expanded for boundary-slack words without crossing other speakers). */
export function cleanRangesOf(
  heard: Pick<Heard, "turns" | "words">,
  words: readonly { end: number; start: number }[],
  owners: readonly (number | null)[],
  minSamples: number | ((turnIndex: number) => number) = MIN_CLEAN_SAMPLES
): Map<number, [number, number]> {
  const parsed = turnsOnlyOf(heard);
  const ranges = new Map<number, [number, number]>();
  for (const [i] of heard.turns.entries()) {
    const floor = typeof minSamples === "function" ? minSamples(i) : minSamples;
    const base = cleanClipRange(parsed, i, floor);
    if (base === null) continue;
    const expanded = expandedSampleRange(heard, words, owners, i, base);
    if (expanded !== null) {
      ranges.set(i, expanded);
    }
  }
  return ranges;
}
