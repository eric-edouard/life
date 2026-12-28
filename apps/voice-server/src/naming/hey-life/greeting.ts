// Where "Hey Life" is in the words of a clip, and which turn's voice judges it.
import {
  anchoredWakeOf,
  anchoredWakesOf,
  wakes,
} from "@life/server/src/core/wake-words";

import { joinedOf } from "../spoken-ask/clip-words";

/** Maximum pause (seconds) between adjacent words of one anchored wake phrase ("Hey" ... "Life"). */
const WAKE_WORD_GAP_S = 1;
/**
 * How far into a first send's audio a word is only a lead-in to the greeting. The phone's audio opens 2 s before the end
 * of the page its detector fired on (`HeyLifeWakeGate`, `wakePreRollSeconds`): a word after this, before the greeting,
 * was said to a wake this transcript wrote some other way ("Hi Life, don't call yet. Hey Life, call").
 */
export const LEAD_IN_S = 1;
/** Whether all words spanning `[matchStart, matchEnd)` belong to one speaker with no pause over `WAKE_WORD_GAP_S`. */
function isContiguousWake(
  words: readonly { end: number; start: number }[],
  spans: readonly { end: number; start: number }[],
  owners: readonly number[],
  turns: readonly { speaker: string }[],
  matchStart: number,
  matchEnd: number
): boolean {
  let prevIdx: number | undefined;
  for (const [i, span] of spans.entries()) {
    if (span.end <= matchStart || span.start >= matchEnd) {
      continue;
    }
    if (prevIdx !== undefined) {
      const prev = words[prevIdx];
      const curr = words[i];
      const prevOwner = owners[prevIdx];
      const currOwner = owners[i];
      const prevSpeaker =
        prevOwner === undefined ? undefined : turns[prevOwner]?.speaker;
      const currSpeaker =
        currOwner === undefined ? undefined : turns[currOwner]?.speaker;
      if (
        prev === undefined ||
        curr === undefined ||
        prevSpeaker !== currSpeaker ||
        curr.start - prev.end > WAKE_WORD_GAP_S ||
        prev.start - curr.end > WAKE_WORD_GAP_S
      ) {
        return false;
      }
    }
    prevIdx = i;
  }
  return prevIdx !== undefined;
}

/**
 * The index in `words` (all heard, whoever said them) from which each must be judged: the first greeting, misheard ones
 * included, or the first word past `LEAD_IN_S`, never later than his greeting (`anchor`).
 */
export function judgedFrom(
  words: readonly { start: number; text: string }[],
  anchor: number
): number {
  const { spans, text } = joinedOf(words);
  const greeting = text.search(wakes().wake);
  const first = words.findIndex(
    (w, i) =>
      w.start > LEAD_IN_S ||
      (greeting !== -1 && (spans[i]?.end ?? 0) > greeting)
  );
  return first === -1 ? anchor : Math.min(first, anchor);
}

/**
 * The wake that anchors the request in `words` (joined by single spaces; the shared rule, `anchoredWakeOf`), returning
 * the text from that greeting onward and the index in `words` of the wake's first word, or null when the wake is
 * absent, misheard, bare or split across speakers or a pause.
 */
export function anchoredWordsOf(
  words: readonly { end: number; start: number; text: string }[],
  owners: readonly number[],
  turns: readonly { speaker: string }[]
): { firstWord: number; text: string } | null {
  const { spans, text } = joinedOf(words);
  const wake = anchoredWakeOf(text);
  if (
    wake === undefined ||
    !isContiguousWake(words, spans, owners, turns, wake.start, wake.end)
  ) {
    return null;
  }
  const firstWord = spans.findIndex((s) => s.end > wake.start);
  return firstWord === -1 ? null : { firstWord, text: text.slice(wake.start) };
}

interface ContiguousWake {
  firstWord: number;
  offsetInFirstWord: number;
  speaker: string;
  turnIndex: number;
}

/**
 * Every anchored Life greeting in `words` whose tokens all fall in turns of one speaker (via `wordTurns`) with no
 * pause over `WAKE_WORD_GAP_S`. Returns each candidate wake with its first word index, character offset in that word,
 * turn index, and speaker label.
 */
export function wakeMatchesOf(
  words: readonly { end: number; start: number; text: string }[],
  wordTurns: readonly (readonly number[])[],
  turns: readonly { speaker: string }[]
): ContiguousWake[] {
  const { spans, text } = joinedOf(words);
  const found: ContiguousWake[] = [];
  for (const wake of anchoredWakesOf(text)) {
    const indices: number[] = [];
    for (const [i, span] of spans.entries()) {
      if (span.end > wake.start && span.start < wake.end) {
        indices.push(i);
      }
    }
    if (indices.length === 0) continue;
    let hasGap = false;
    for (let k = 1; k < indices.length; k += 1) {
      const prevIdx = indices[k - 1];
      const currIdx = indices[k];
      const prev = prevIdx === undefined ? undefined : words[prevIdx];
      const curr = currIdx === undefined ? undefined : words[currIdx];
      if (
        !prev ||
        !curr ||
        curr.start - prev.end > WAKE_WORD_GAP_S ||
        prev.start - curr.end > WAKE_WORD_GAP_S
      ) {
        hasGap = true;
        break;
      }
    }
    if (hasGap) continue;
    const firstWord = indices[0];
    const firstSpan = firstWord === undefined ? undefined : spans[firstWord];
    if (firstWord === undefined || firstSpan === undefined) continue;
    const speakerSets = indices.map(
      (i) =>
        new Set(
          (wordTurns[i] ?? []).flatMap((t) => {
            const sp = turns[t]?.speaker;
            return sp === undefined ? [] : [sp];
          })
        )
    );
    const commonSpeakers = [...(speakerSets[0] ?? [])].filter((sp) =>
      speakerSets.every((s) => s.has(sp))
    );
    for (const speaker of commonSpeakers) {
      const turnIndex = (wordTurns[firstWord] ?? []).findLast(
        (t) => turns[t]?.speaker === speaker
      );
      if (turnIndex !== undefined) {
        found.push({
          firstWord,
          offsetInFirstWord: Math.max(0, wake.start - firstSpan.start),
          speaker,
          turnIndex,
        });
      }
    }
  }
  return found;
}

/**
 * The turn whose clean sample judges greeting `wake`: its own turn when that turn has a clean >=1.5 s range, else
 * the longest clean >=1.5 s range among later turns of the same speaker label. Never an earlier turn.
 */
export function greetingSampleTurnOf(
  wake: Pick<ContiguousWake, "speaker" | "turnIndex">,
  turns: readonly { speaker: string }[],
  rangesByTurn: ReadonlyMap<number, [number, number]>
): number | undefined {
  if (rangesByTurn.has(wake.turnIndex)) {
    return wake.turnIndex;
  }
  let bestTurn: number | undefined;
  let bestLen = 0;
  for (let i = wake.turnIndex + 1; i < turns.length; i += 1) {
    if (turns[i]?.speaker !== wake.speaker) continue;
    const range = rangesByTurn.get(i);
    if (!range) continue;
    const len = range[1] - range[0];
    if (len > bestLen) {
      bestLen = len;
      bestTurn = i;
    }
  }
  return bestTurn;
}
