import type { ParsedTranscript } from "@voice/db/schema";

import { RECOGNITION } from "./recognition";

export const IDENTITY_SAMPLE_RATE = 16_000;
const IDENTITY_MAX_CLIP_SECONDS = 30;
export const MIN_EVIDENCE_SAMPLES =
  RECOGNITION.minEvidenceSeconds * IDENTITY_SAMPLE_RATE;
const MIN_OFFERED_CLIP_SECONDS = 3.05;
export const MIN_OFFERED_CLIP_SAMPLES = Math.round(
  MIN_OFFERED_CLIP_SECONDS * IDENTITY_SAMPLE_RATE
);
// Once the owner already has a >=3 s voice sample, owner-confirmed clips count from 1.5 s (offered from 1.55 s).
export const MIN_OWNER_CONFIRMED_SAMPLES =
  RECOGNITION.minTurnSeconds * IDENTITY_SAMPLE_RATE;
const MIN_OWNER_CONFIRMED_OFFERED_SECONDS = 1.55;
export const MIN_OWNER_CONFIRMED_OFFERED_SAMPLES = Math.round(
  MIN_OWNER_CONFIRMED_OFFERED_SECONDS * IDENTITY_SAMPLE_RATE
);

/**
 * Exact 16 kHz sample count Python's `clips_of` slices for `[start, end]`
 * (`int(min(end, start + 30) * 16000) - int(start * 16000)`).
 */
export function identitySampleCount(start: number, end: number): number {
  if (
    !(Number.isFinite(start) && Number.isFinite(end)) ||
    start < 0 ||
    end <= start
  ) {
    return 0;
  }
  const startSample = Math.floor(start * IDENTITY_SAMPLE_RATE);
  const endSample = Math.floor(
    Math.min(end, start + IDENTITY_MAX_CLIP_SECONDS) * IDENTITY_SAMPLE_RATE
  );
  return Math.max(0, endSample - startSample);
}

export const identityClipSeconds = (start: number, end: number): number =>
  identitySampleCount(start, end) / IDENTITY_SAMPLE_RATE;

/**
 * The stretch of a turn that may become a voice sample, or null when none may: a turn with a speaker, long enough,
 * overlapping no other speaker. A word the provider stretched past `maxWordSeconds` may hide speech it didn't
 * transcribe (someone else, a TV), so it is left out: the sample is the longest run of the turn's words between
 * stretched ones, from its first word's start to its last word's end, kept only when it is still `minTurnSeconds`
 * long (live audit of 19 Dec 2026: a 16 s ask with one 3.04 s word gave no sample, so its speaker was never named). `within` bounds it to a part of the turn.
 */
export function sampleRange(
  parsed: ParsedTranscript,
  index: number,
  minSeconds: number = RECOGNITION.minTurnSeconds,
  [from, to]: [number, number] = [
    Number.NEGATIVE_INFINITY,
    Number.POSITIVE_INFINITY,
  ]
): [number, number] | null {
  const { turns, words } = parsed;
  const turn = turns[index];
  if (
    turn?.speakerId === undefined ||
    turn.speakerId === null ||
    turn.speakerId === "" ||
    turn.end - turn.start < minSeconds ||
    turns.some(
      (o) =>
        o.speakerId !== turn.speakerId &&
        o.start < turn.end &&
        turn.start < o.end
    )
  ) {
    return null;
  }
  const inTurn = words.filter(
    (w) =>
      w.start >= turn.start &&
      w.start < turn.end &&
      w.end > from &&
      w.start < to
  );
  const run = cleanRunOf(inTurn, RECOGNITION.maxWordSeconds);
  const [first, last] = run === inTurn ? [turn, turn] : [run?.[0], run?.at(-1)];
  const best: [number, number] | null =
    first && last
      ? [Math.max(first.start, from), Math.min(last.end, turn.end, to)]
      : null;
  return best && best[1] - best[0] >= minSeconds ? best : null;
}

function nonOverlappingSpans(
  start: number,
  end: number,
  others: readonly { end: number; start: number }[]
): [number, number][] {
  const spans: [number, number][] = [];
  let cursor = start;
  for (const o of others) {
    if (o.start > cursor) {
      spans.push([cursor, Math.min(o.start, end)]);
    }
    cursor = Math.max(cursor, o.end);
    if (cursor >= end) {
      break;
    }
  }
  if (cursor < end) {
    spans.push([cursor, end]);
  }
  return spans;
}

function cleanSpanRange(
  [spanStart, spanEnd]: [number, number],
  turnRange: [number, number],
  turnWords: { end: number; start: number }[],
  hasOverlap: boolean
): [number, number] | null {
  if (turnWords.length === 0) {
    return [spanStart, spanEnd];
  }
  const inSpan = turnWords.filter(
    (w) => w.start >= spanStart && w.end <= spanEnd
  );
  const run = cleanRunOf(inSpan, RECOGNITION.maxWordSeconds);
  if (!hasOverlap && run === inSpan && inSpan.length === turnWords.length) {
    return turnRange;
  }
  const first = run?.[0];
  const last = run?.at(-1);
  return first && last ? [first.start, Math.min(last.end, spanEnd)] : null;
}

/**
 * The longest clean single-speaker stretch of a turn (at least `minSamples` at 16 kHz), or null when none remains:
 * subtracts intervals overlapped by any other speaker, then takes the longest run of words without a word
 * stretched past `maxWordSeconds` (`cleanRunOf`). Unlike `sampleRange` (which drops overlapping turns for
 * automatic background sampling), this cuts an overlapping turn down to its clean single-speaker portion
 * so the owner can hear and confirm it.
 */
export function cleanClipRange(
  parsed: ParsedTranscript,
  index: number,
  minSamples: number = MIN_EVIDENCE_SAMPLES
): [number, number] | null {
  const { turns, words } = parsed;
  const turn = turns[index];
  if (
    turn?.speakerId === undefined ||
    turn.speakerId === null ||
    turn.speakerId === "" ||
    identitySampleCount(turn.start, turn.end) < minSamples
  ) {
    return null;
  }
  const others = turns
    .filter(
      (o) =>
        o.speakerId !== turn.speakerId &&
        o.start < turn.end &&
        turn.start < o.end
    )
    .toSorted((a, b) => a.start - b.start);
  const spans = nonOverlappingSpans(turn.start, turn.end, others);
  if (spans.length === 0) {
    return null;
  }
  const turnWords = words.filter(
    (w) =>
      w.start >= turn.start &&
      w.start < turn.end &&
      (w.speakerId === null || w.speakerId === turn.speakerId)
  );
  let best: [number, number] | null = null;
  let bestSamples = 0;
  for (const span of spans) {
    const candidate = cleanSpanRange(
      span,
      [turn.start, turn.end],
      turnWords,
      others.length > 0
    );
    const samples = candidate
      ? identitySampleCount(candidate[0], candidate[1])
      : 0;
    if (candidate && samples >= minSamples && samples > bestSamples) {
      best = candidate;
      bestSamples = samples;
    }
  }
  return best;
}

/**
 * The longest run of `words` between ones stretched past `maxLength` (same unit as the words' times), the first on
 * a tie; `words` itself when none is stretched, null when all are.
 */
export function cleanRunOf<W extends { end: number; start: number }>(
  words: W[],
  maxLength: number
): W[] | null {
  const isStretched = (w: W) => w.end - w.start > maxLength;
  if (!words.some(isStretched)) {
    return words;
  }
  const length = (r: W[]) => (r.at(-1)?.end ?? 0) - (r[0]?.start ?? 0);
  let best: W[] | null = null;
  let run: W[] = [];
  for (const w of [...words, null]) {
    if (w && !isStretched(w)) {
      run.push(w);
      continue;
    }
    if (run.length > 0 && (!best || length(run) > length(best))) {
      best = run;
    }
    run = [];
  }
  return best;
}
