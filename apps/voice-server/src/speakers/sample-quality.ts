import type { ParsedTranscript } from "@voice/db/schema";

import { RECOGNITION } from "./recognition";

/**
 * The stretch of a turn that may become a voice sample, or null when none may: a turn with a speaker, long enough,
 * overlapping no other speaker. A word the provider stretched past `maxWordSeconds` may hide speech it didn't
 * transcribe (someone else, a TV), so it is left out: the sample is the longest run of the turn's words between
 * stretched ones, from its first word's start to its last word's end, kept only when it is still `minTurnSeconds`
 * long (live audit of 19 Dec 2026: a 16 s ask with one 3.04 s word gave no sample, so its speaker was never named).
 */
export function sampleRange(
  parsed: ParsedTranscript,
  index: number
): [number, number] | null {
  const { turns, words = [] } = parsed;
  const turn = turns[index];
  if (
    !turn?.speakerId ||
    turn.end - turn.start < RECOGNITION.minTurnSeconds ||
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
    (w) => w.start >= turn.start && w.start < turn.end
  );
  const run = cleanRunOf(inTurn, RECOGNITION.maxWordSeconds);
  if (run === inTurn) {
    return [turn.start, turn.end];
  }
  const first = run?.[0];
  const last = run?.at(-1);
  const best: [number, number] | null =
    first && last ? [first.start, Math.min(last.end, turn.end)] : null;
  return best && best[1] - best[0] >= RECOGNITION.minTurnSeconds ? best : null;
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
