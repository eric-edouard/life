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
  const isStretched = (w: { end: number; start: number }) =>
    w.end - w.start > RECOGNITION.maxWordSeconds;
  if (!inTurn.some(isStretched)) {
    return [turn.start, turn.end];
  }
  let best: [number, number] | null = null;
  let run: [number, number] | null = null;
  for (const w of [...inTurn, null]) {
    if (w && !isStretched(w)) {
      run = run
        ? [run[0], Math.min(w.end, turn.end)]
        : [w.start, Math.min(w.end, turn.end)];
      continue;
    }
    if (run && (!best || run[1] - run[0] > best[1] - best[0])) {
      best = run;
    }
    run = null;
  }
  return best && best[1] - best[0] >= RECOGNITION.minTurnSeconds ? best : null;
}
