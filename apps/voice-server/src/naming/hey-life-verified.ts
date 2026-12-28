// A "Hey Life" ask's words verified as his, for his phone to send by itself at his speech end
// (`POST /dictation/hey-life/verified`). Owner ruling (25 Dec 2026, revising 21 Dec 2026): by default
// (`voice.heyLifeCheck` = `wake`), the request starts at the first "Hey Life" whose voice is confirmed his by
// `ownerTurnOf` (longest clean >=1.5 s stretch of its turn via `cleanClipRange`, or a later turn of the same speaker
// label; never an earlier turn). After it, clearly non-owner speakers (`isClearlyNotOwner`, one sample per speaker)
// are cut, while unsure, short or unplaced words stay in and mark `isPartlyUnconfirmed` so code holds outgoing
// messages for his own Send. Under `everything` (and always for follow-ups, which have no greeting of their own),
// every kept word must belong to a clean >=1.5 s turn confirmed his, and an unsure or short post-wake turn refuses.
// A bystander alone can never trigger Life.
import { LOCAL_SPEECH_LANGUAGES } from "@life/server/src/core/local-speech-languages";
import {
  anchoredWakeOf,
  anchoredWakesOf,
  wakes,
} from "@life/server/src/core/wake-words";
import type { Db } from "@voice/db";
import type { ParsedTranscript } from "@voice/db/schema";

import type { ProfilesByModel } from "../speakers/index";
import {
  cleanClipRange,
  IDENTITY_SAMPLE_RATE,
  isClearlyNotOwner,
  ownerTurnOf,
  readProfiles,
  RECOGNITION,
  sampleRange,
} from "../speakers/index";
import type { Switches } from "../store/index";
import {
  keepsOnlyAgreed,
  keepsOnlySomeVoices,
  modelKey,
  quietIn,
  record,
  switches,
} from "../store/index";
import type {
  Embedding,
  Heard,
  IdentityConfig,
  TranscriptionConfig,
  Unanswered,
} from "../transcribe/index";
import {
  effectiveTranscriber,
  embedRanges,
  routeIn,
  isSpeechServiceTranscribing,
  transcribeBlock,
  warmSpeechService,
} from "../transcribe/index";

/** Why the words are not verified as his. Never his words: a reason, for his phone's event and the server's. */
export const NOT_VERIFIED = [
  "no_speech_service",
  "no_speech",
  "no_wake",
  "short_greeting",
  "words_outside_turns",
  "no_clean_sample",
  "language",
  "no_profile",
  "not_his",
  "unsure_voice",
  "held",
] as const;
export type NotVerified = (typeof NOT_VERIFIED)[number];

/** Maximum pause (seconds) between adjacent words of one anchored wake phrase ("Hey" ... "Life"). */
const WAKE_WORD_GAP_S = 1;
/**
 * Maximum gap (seconds) between a word's span and the nearest turn, or two turns of one speaker, to absorb ASR
 * (Parakeet) vs. diarization (Sortformer) onset/offset jitter (~180 ms observed live). Any word matched this way expands that
 * turn's ECAPA sample range (without crossing another turn) so its audio enters voice verification.
 */
const BOUNDARY_SLACK = 0.35;
/**
 * How far into a first send's audio a word is only a lead-in to the greeting. The phone's audio opens 2 s before the end
 * of the page its detector fired on (`HeyLifeWakeGate`, `wakePreRollSeconds`): a word after this, before the greeting,
 * was said to a wake this transcript wrote some other way ("Hi Life, don't call yet. Hey Life, call").
 */
const LEAD_IN_S = 1;
/** How far before `from` a quiet range still holds the audio: the preview's own slack (`SPAN_SLACK_MS`). */
const QUIET_SLACK_MS = 1000;

/** Matches `apps/voice-identity/app.py` `MAX_SECONDS`: `clips_of` caps any embedded clip here. */
const MAX_EMBED_SECONDS = 30;

/** Minimum 16 kHz samples for `cleanClipRange` in `wake` mode (1.5 s, `RECOGNITION.minTurnSeconds`). */
const MIN_WAKE_SAMPLES = Math.round(
  RECOGNITION.minTurnSeconds * IDENTITY_SAMPLE_RATE
);

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
/** Nothing but sentence marks. Never "%", "€" or "+": those are said, and leaving one out changes his request. */
const SENTENCE_MARKS = /^[.,?!;:…。，、？！]+$/u;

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

/** `words` as one text, joined by single spaces, and where each one is in it. */
function joinedOf(words: readonly { text: string }[]) {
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

/**
 * The index in `words` (all heard, whoever said them) from which each must be judged: the first greeting, misheard ones
 * included, or the first word past `LEAD_IN_S`, never later than his greeting (`anchor`).
 */
function judgedFrom(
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
function anchoredWordsOf(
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

export interface CandidateSample {
  range: [number, number];
  turnIndex: number;
}

export interface HeyLifeCandidates {
  candidates: CandidateSample[];
  owners: (number | null)[];
  /** Every turn each word touches or sits beside (single-speaker only): more than one must all be his. */
  touching: number[][];
  /** Every turn each word overlaps or sits within `BOUNDARY_SLACK` of, regardless of speaker (for wake matching). */
  wordTurns?: number[][];
  words: { end: number; start: number; text: string }[];
}

export interface VerifiedHeyLifeText {
  /** True for a recovered greeting or when any kept word is not in a turn confirmed by `ownerTurnOf` itself. */
  isPartlyUnconfirmed?: true;
  text: string;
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
function wakeMatchesOf(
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
function greetingSampleTurnOf(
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

/** Expands untrimmed edges of `base` to cover boundary-slack words owned by turn `i`, without crossing other speakers. */
function expandedSampleRange(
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
const isForeign = (turn: HeardTurn): boolean => {
  const route = routeIn("hybrid", { turns: [turn] });
  return isThai(turn) || route.kind === "whole" || route.routed.length > 0;
};

/**
 * Assigns each non-empty word to its speaker turn (strict overlap, else the turns within `BOUNDARY_SLACK`; between two
 * turns of one speaker, the later one), computes clean ECAPA sample ranges (extended to include any `BOUNDARY_SLACK`
 * words without crossing neighbouring turns), and checks that the candidate turns contain a valid wake before calling ECAPA.
 */
export function heyLifeCandidatesOf(
  heard: Pick<Heard, "turns" | "words">,
  {
    check = "everything",
    continuation = false,
  }: { check?: Switches["heyLifeCheck"]; continuation?: boolean } = {}
): HeyLifeCandidates | { why: NotVerified } {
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
  if (words.length === 0) {
    return { why: "no_speech" };
  }

  const wordTurns = words.map((w) => nearTurnsOf(w));
  const touching = words.map((w) => turnsOf(w));
  const owners = touching.map((t) => t.at(-1) ?? null);
  const wordedTurns = [...new Set(wordTurns.flat())];
  if (wordedTurns.length === 0) {
    return { why: "words_outside_turns" };
  }

  const parsed: ParsedTranscript = {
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
  };

  if (check === "wake" && !continuation) {
    const matches = wakeMatchesOf(words, wordTurns, heard.turns);
    if (matches.length === 0) {
      return { why: "no_wake" };
    }
    const rangesByTurn = new Map<number, [number, number]>();
    for (const [i] of heard.turns.entries()) {
      const base = cleanClipRange(parsed, i, MIN_WAKE_SAMPLES);
      if (base === null) continue;
      const expanded = expandedSampleRange(heard, words, owners, i, base);
      if (expanded !== null) {
        rangesByTurn.set(i, expanded);
      }
    }
    const validMatches = matches.filter(
      (m) => greetingSampleTurnOf(m, heard.turns, rangesByTurn) !== undefined
    );
    if (validMatches.length === 0) {
      return { why: "short_greeting" };
    }
    const greetingSpeakers = new Set(validMatches.map((m) => m.speaker));
    const earliestWakeTurn = Math.min(...validMatches.map((m) => m.turnIndex));
    const earliestWakeStart =
      words[Math.min(...validMatches.map((m) => m.firstWord))]?.start ?? 0;

    // Every clean turn under a candidate greeting's speaker label from its greeting onward is compared so his own
    // request counts as confirmed; every other speaker costs one comparison (their longest clean stretch).
    const chosenTurns = new Set<number>();
    const bestOtherBySpeaker = new Map<
      string,
      { len: number; turnIndex: number }
    >();
    for (const [i, turn] of heard.turns.entries()) {
      const range = rangesByTurn.get(i);
      if (!range) continue;
      if (greetingSpeakers.has(turn.speaker)) {
        const earliestForSpeaker = Math.min(
          ...validMatches
            .filter((m) => m.speaker === turn.speaker)
            .map((m) => m.turnIndex)
        );
        if (i >= earliestForSpeaker) {
          chosenTurns.add(i);
        }
      } else if (i >= earliestWakeTurn || turn.end > earliestWakeStart) {
        const len = range[1] - range[0];
        const prev = bestOtherBySpeaker.get(turn.speaker);
        if (!prev || len > prev.len) {
          bestOtherBySpeaker.set(turn.speaker, { len, turnIndex: i });
        }
      }
    }
    for (const { turnIndex } of bestOtherBySpeaker.values()) {
      chosenTurns.add(turnIndex);
    }
    const candidates: CandidateSample[] = [...chosenTurns]
      .toSorted((a, b) => a - b)
      .flatMap((turnIndex) => {
        const range = rangesByTurn.get(turnIndex);
        return range ? [{ range, turnIndex }] : [];
      });
    if (candidates.length === 0) {
      return { why: "short_greeting" };
    }
    return { candidates, owners, touching, wordTurns, words };
  }

  const candidates: CandidateSample[] = [];
  // A turn in another language that gave no words is checked too: his words may be missing from it.
  const sampledTurns = heard.turns.flatMap((t, i) =>
    wordedTurns.includes(i) || isForeign(t) ? [i] : []
  );
  for (const i of sampledTurns) {
    const base = sampleRange(parsed, i);
    if (base === null) continue;
    const expanded = expandedSampleRange(heard, words, owners, i, base);
    if (expanded !== null) {
      const [start, end] = expanded;
      const self = heard.turns[i];
      candidates.push({ range: [start, end], turnIndex: i });
      // Drop any boundary-slack word whose edge couldn't expand into the verified sample range.
      for (const [wIdx, owner] of owners.entries()) {
        if (owner !== i) continue;
        const w = words[wIdx];
        if (!w || !self) continue;
        const isBoundary =
          w.end <= self.start ||
          w.start >= self.end ||
          (touching[wIdx]?.length ?? 0) > 1;
        if (isBoundary && (w.start < start || w.end > end)) {
          owners[wIdx] = null;
        }
      }
    }
  }
  if (candidates.length === 0) {
    return { why: "no_clean_sample" };
  }

  // Pre-check: skip ECAPA if the candidate turns don't even contain a valid wake phrase, or if unowned words appear
  // from the wake onward (would risk silently truncating the request).
  const candidateSet = new Set(candidates.map((c) => c.turnIndex));
  const keptWords: { end: number; start: number; text: string }[] = [];
  const keptOwners: number[] = [];
  const keptOriginalIdx: number[] = [];
  for (const [idx, owner] of owners.entries()) {
    const w = words[idx];
    if (owner !== null && candidateSet.has(owner) && w) {
      keptWords.push(w);
      keptOwners.push(owner);
      keptOriginalIdx.push(idx);
    }
  }
  if (continuation) {
    const joined = keptWords.map((w) => w.text.trim()).join(" ");
    if (!LETTER_OR_DIGIT.test(joined)) {
      return { why: "no_speech" };
    }
    // Validate every word from index 0 so an unowned or unsampled leading negation ("Don't ...") never disappears.
    for (const owner of owners) {
      if (owner === null) {
        return { why: "words_outside_turns" };
      }
      if (!candidateSet.has(owner)) {
        return { why: "no_clean_sample" };
      }
    }
    return { candidates, owners, touching, words };
  }

  const preWake = anchoredWordsOf(keptWords, keptOwners, heard.turns);
  if (preWake === null) {
    // Joining a greeting too short to check to his next turn would let anyone's "Hey Life" ride on his voice.
    const unchecked = anchoredWordsOf(
      words,
      owners.map((o) => o ?? -1),
      heard.turns
    );
    const greeting = heard.turns[owners[unchecked?.firstWord ?? -1] ?? -1];
    return {
      why:
        greeting && greeting.end - greeting.start < RECOGNITION.minTurnSeconds
          ? "short_greeting"
          : "no_wake",
    };
  }
  const preWakeOrig = keptOriginalIdx[preWake.firstWord] ?? 0;
  for (const owner of owners.slice(judgedFrom(words, preWakeOrig))) {
    if (owner === null) {
      return { why: "words_outside_turns" };
    }
    if (!candidateSet.has(owner)) {
      return { why: "no_clean_sample" };
    }
  }

  return { candidates, owners, touching, words };
}

/**
 * Whether his request may hold words the local model did not hear. Judged on `his` turns in it alone: Thai refuses;
 * another guess on a turn under `shortTurnSeconds` is taken as wrong beside another of them in a heard language.
 */
const isLanguageUnheard = (his: HeardTurn[]): boolean =>
  his.some(
    (t) =>
      isThai(t) ||
      (isForeign(t) &&
        !(
          t.end - t.start < RECOGNITION.shortTurnSeconds &&
          his.some((other) => isHeardLanguage(other.language))
        ))
  );

/**
 * Keeps only words belonging to candidate turns that ECAPA verified as his (`ownerTurnOf`) and extracts the
 * anchored "Hey Life" request from them alone. From the first greeting anyone said or `LEAD_IN_S` (a continuation: from
 * its first word), a turn that is clearly someone else's is cut out; an unsure one, or his own words before his greeting,
 * refuses it all. Pure.
 */
export function heyLifeOwnerTextOf(
  turns: Pick<Heard, "turns">["turns"],
  sampled: HeyLifeCandidates,
  embeddings: (Embedding | null)[],
  profiles: ProfilesByModel,
  {
    check = "everything",
    continuation = false,
    mode = "hybrid",
  }: {
    check?: Switches["heyLifeCheck"];
    continuation?: boolean;
    mode?: Switches["transcriber"];
  } = {}
): VerifiedHeyLifeText | { why: NotVerified } {
  if (embeddings.length !== sampled.candidates.length) {
    return { why: "no_clean_sample" };
  }
  const present = embeddings.filter((e): e is Embedding => e !== null);
  if (present.length === 0) {
    return { why: "no_clean_sample" };
  }
  const models = new Set(present.map(modelKey));
  const [model] = models;
  const voices = model === undefined ? undefined : profiles.get(model);
  if (models.size !== 1 || voices?.people.some((p) => p.isOwner) !== true) {
    return { why: "no_profile" };
  }
  const embeddedTurns = new Set<number>();
  const ownerTurns = new Set<number>();
  const othersTurns = new Set<number>();
  const rangesByTurn = new Map(
    sampled.candidates.map((c) => [c.turnIndex, c.range] as const)
  );
  for (const [i, candidate] of sampled.candidates.entries()) {
    const e = embeddings[i];
    if (e !== null && e !== undefined) {
      embeddedTurns.add(candidate.turnIndex);
      if (ownerTurnOf(e.embedding, e.durationSeconds, voices) !== null) {
        ownerTurns.add(candidate.turnIndex);
      } else if (isClearlyNotOwner(e.embedding, voices)) {
        othersTurns.add(candidate.turnIndex);
      }
    }
  }
  if (ownerTurns.size === 0) {
    return { why: "not_his" };
  }

  if (check === "wake" && !continuation) {
    const wordTurns =
      sampled.wordTurns ?? sampled.owners.map((o) => (o === null ? [] : [o]));
    const matches = wakeMatchesOf(sampled.words, wordTurns, turns);
    const winning = matches.find((m) => {
      const sampleTurn = greetingSampleTurnOf(m, turns, rangesByTurn);
      return sampleTurn !== undefined && ownerTurns.has(sampleTurn);
    });
    if (!winning) {
      return { why: "no_wake" };
    }
    const othersSpeakers = new Set<string>();
    for (const turnIndex of othersTurns) {
      const sp = turns[turnIndex]?.speaker;
      if (sp !== undefined && sp !== winning.speaker) {
        othersSpeakers.add(sp);
      }
    }
    const isCutTurn = (turnIndex: number) =>
      othersTurns.has(turnIndex) ||
      (turns[turnIndex]?.speaker !== winning.speaker &&
        othersSpeakers.has(turns[turnIndex]?.speaker ?? ""));
    const keptParts: string[] = [];
    const keptTurns = new Set<number>();
    let isPartlyUnconfirmed = false;
    for (let i = winning.firstWord; i < sampled.words.length; i += 1) {
      const w = sampled.words[i];
      if (!w) continue;
      const owner = sampled.owners[i] ?? null;
      if (owner !== null && isCutTurn(owner)) {
        continue;
      }
      const token = w.text.trim();
      keptParts.push(
        i === winning.firstWord ? token.slice(winning.offsetInFirstWord) : token
      );
      const touching = sampled.touching[i] ?? [];
      if (owner !== null) {
        keptTurns.add(owner);
      }
      const isConfirmed =
        owner !== null &&
        ownerTurns.has(owner) &&
        (touching.length <= 1 || touching.every((t) => ownerTurns.has(t)));
      if (!isConfirmed) {
        isPartlyUnconfirmed = true;
      }
    }
    const text = keptParts.join(" ").trim();
    if (!LETTER_OR_DIGIT.test(text) || anchoredWakeOf(text) === undefined) {
      return { why: "no_wake" };
    }
    if (mode === "hybrid") {
      const startsAt = sampled.words[winning.firstWord]?.start ?? 0;
      const isSilentForeign = turns.some(
        (t, i) =>
          t.end > startsAt &&
          !sampled.owners.includes(i) &&
          !isCutTurn(i) &&
          isForeign(t)
      );
      if (
        isSilentForeign ||
        isLanguageUnheard([...keptTurns].flatMap((i) => turns[i] ?? []))
      ) {
        return { why: "language" };
      }
    }
    return isPartlyUnconfirmed ? { isPartlyUnconfirmed: true, text } : { text };
  }
  const owners = sampled.owners.map((owner, i) => {
    const touching = sampled.touching[i] ?? [];
    return touching.length > 1 && !touching.every((t) => ownerTurns.has(t))
      ? null
      : owner;
  });
  const ownerWords: { end: number; start: number; text: string }[] = [];
  const ownerIndices: number[] = [];
  const ownerOriginalIdx: number[] = [];
  for (const [idx, owner] of owners.entries()) {
    const w = sampled.words[idx];
    if (owner !== null && ownerTurns.has(owner) && w) {
      ownerWords.push(w);
      ownerIndices.push(owner);
      ownerOriginalIdx.push(idx);
    }
  }
  // A continuation counts from index 0, so an unchecked leading turn ("Don't ...") never disappears.
  const request = continuation
    ? { firstWord: 0, text: ownerWords.map((w) => w.text.trim()).join(" ") }
    : anchoredWordsOf(ownerWords, ownerIndices, turns);
  if (request === null) {
    return { why: "no_wake" };
  }
  if (!LETTER_OR_DIGIT.test(request.text)) {
    return { why: "no_speech" };
  }
  const anchor = continuation ? 0 : (ownerOriginalIdx[request.firstWord] ?? 0);
  const from = judgedFrom(sampled.words, anchor);
  const his = new Set<number>();
  for (const [i, owner] of owners.entries()) {
    if (i < from) {
      continue;
    }
    if (owner === null) {
      return { why: "words_outside_turns" };
    }
    if (!embeddedTurns.has(owner)) {
      return { why: "no_clean_sample" };
    }
    if (ownerTurns.has(owner)) {
      // His own words before his greeting may change the request ("don't call yet").
      if (i < anchor) {
        return { why: "no_wake" };
      }
      his.add(owner);
    } else if (!othersTurns.has(owner)) {
      return { why: "unsure_voice" };
    }
  }
  if (mode === "hybrid") {
    const startsAt = sampled.words[from]?.start ?? 0;
    const isSilentForeign = turns.some(
      (t, i) =>
        (continuation || t.end > startsAt) &&
        !sampled.owners.includes(i) &&
        !othersTurns.has(i) &&
        isForeign(t)
    );
    if (
      isSilentForeign ||
      isLanguageUnheard([...his].flatMap((i) => turns[i] ?? []))
    ) {
      return { why: "language" };
    }
  }
  return { text: request.text };
}

/** Numeric diagnostics for `words_outside_turns` (counts and milliseconds only, never words). */
function outsideStatsOf(heard: Pick<Heard, "turns" | "words">): {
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

/** Whether this computer can check whose words they are: its own speech service hears words, and he chose it over MAI. */
const isVoiceCheckLocal = (
  config: IdentityConfig & TranscriptionConfig
): boolean =>
  effectiveTranscriber(config) !== "mai" && isSpeechServiceTranscribing(config);

/**
 * At his wake: loads the models `hearVerifiedHeyLife` uses while he still talks. Unloaded after 5 idle minutes, they would
 * else load once he stops, inside the few seconds his phone waits for the verdict. Logs how long it took.
 */
export async function warmVerifiedHeyLife({
  config,
  db,
}: {
  config: IdentityConfig & TranscriptionConfig;
  db: Db;
}): Promise<void> {
  if (!isVoiceCheckLocal(config)) {
    return;
  }
  const start = performance.now();
  const said = await warmSpeechService(config);
  record(db, "hey_life.warmed", {
    ...("error" in said && { error: said.error }),
    ms: Math.round(performance.now() - start),
  });
}

/** Least audio worth comparing early, and least new audio before the same ask is heard again (seconds). */
const EARLY_S = 10;

let early: AbortController | null = null;
/** Checks at a speech end under way: nothing early starts beside one. */
let finalChecks = 0;
/** How much of each of the last few asks was heard early, by its `from`. */
const earlyHeard = new Map<number, number>();
const EARLY_ASKS_KEPT = 4;

/**
 * While he still talks: hears the ask so far and compares the voices of its finished turns, which the speech service
 * remembers by their exact audio, so the check at his speech end has only what is new left to compare. It decides
 * nothing: that check hears everything again. One at a time; skipped, dropped or failing, the check is as before.
 */
export async function prepareVerifiedHeyLife(
  { config, db }: { config: IdentityConfig & TranscriptionConfig; db: Db },
  bytes: Uint8Array,
  [from, to]: [number, number],
  seconds: number,
  { continuation = false }: { continuation?: boolean } = {}
): Promise<void> {
  const isHeld = () => quietIn(db, [from - QUIET_SLACK_MS, to]).length > 0;
  if (
    early ||
    finalChecks > 0 ||
    !isVoiceCheckLocal(config) ||
    seconds < (earlyHeard.get(from) ?? 0) + EARLY_S ||
    isHeld()
  ) {
    return;
  }
  const running = new AbortController();
  early = running;
  earlyHeard.delete(from);
  earlyHeard.set(from, seconds);
  for (const ask of [...earlyHeard.keys()].slice(0, -EARLY_ASKS_KEPT)) {
    earlyHeard.delete(ask);
  }
  const start = performance.now();
  let turns = 0;
  // Counts and an error code only. A check that dropped it says so as `dropped`.
  const told = (error?: string) =>
    record(db, "hey_life.prepared", {
      ...(error !== undefined && {
        error: running.signal.aborted ? "dropped" : error,
      }),
      ms: Math.round(performance.now() - start),
      turns,
    });
  try {
    const { signal } = running;
    const said = await transcribeBlock(config, bytes, signal, "early", {
      localOnly: keepsOnlySomeVoices({ end: to, start: from }),
    });
    if ("error" in said) {
      told(said.error);
      return;
    }
    const sampled = heyLifeCandidatesOf(said.heard, {
      check: checkOf([from, to]),
      continuation,
    });
    for (const { range, turnIndex } of "why" in sampled
      ? []
      : sampled.candidates) {
      // A turn he is still in gets longer, so its sample changes until it reaches the embedder's 30 s cap.
      const turn = said.heard.turns[turnIndex];
      if (
        !turn ||
        Math.min(range[1], range[0] + MAX_EMBED_SECONDS) > seconds - 1
      ) {
        continue;
      }
      // One sample a call: the check at his speech end waits for one at most.
      const embedded = await embedRanges(
        config,
        bytes,
        [range],
        isHeld,
        "early",
        { signal }
      );
      if (embedded === null || "error" in embedded) {
        told(embedded?.error ?? "held");
        return;
      }
      turns += 1;
    }
    told();
  } finally {
    early = null;
  }
}

/**
 * His words from the pendant's `from`..`to` (epoch ms), heard and checked on this computer alone, at interactive
 * priority; never MAI. `{ text }` only when verified as his. Quiet ranges are checked again before any voice
 * leaves for the identity service (`quietIn`). Logs carry counts, a reason and times, never words.
 */
export async function hearVerifiedHeyLife(
  ...check: Parameters<typeof checkVerifiedHeyLife>
): ReturnType<typeof checkVerifiedHeyLife> {
  finalChecks += 1;
  // Whatever is still being compared early is left: this check compares what it needs itself.
  early?.abort();
  try {
    return await checkVerifiedHeyLife(...check);
  } finally {
    finalChecks -= 1;
  }
}

const checkOf = ([start, end]: [number, number]) =>
  keepsOnlyAgreed({ end, start }) ? "everything" : switches().heyLifeCheck;

// Only the phone's final wake check has both an acoustic trigger and an owner check.
// English /laɪ/ with a nearby voiceless ending. Leave passive hearing and previews exact.
const CLOSE_NAME = /^(?:like|light|lice)(?=[,.!?]*$)/i;
function recoveredGreetingOf(
  heard: Heard,
  check: Switches["heyLifeCheck"]
): HeyLifeCandidates | undefined {
  const [greeting, name, ...rest] = heard.words;
  if (
    !greeting ||
    !name ||
    greeting.start > LEAD_IN_S ||
    !CLOSE_NAME.test(name.text.trim()) ||
    wakes().wake.test(joinedOf(heard.words).text)
  ) {
    return undefined;
  }
  const words = [
    greeting,
    { ...name, text: name.text.trim().replace(CLOSE_NAME, "Life") },
    ...rest,
  ];
  if (anchoredWakeOf(joinedOf(words).text)?.start !== 0) return undefined;
  const sampled = heyLifeCandidatesOf({ turns: heard.turns, words }, { check });
  if ("why" in sampled) return undefined;
  // Never borrow a later sample, even from the same speaker label.
  const turn = sampled.owners[0];
  if (
    turn === undefined ||
    turn === null ||
    sampled.owners[1] !== turn ||
    sampled.touching[0]?.length !== 1 ||
    sampled.touching[1]?.length !== 1 ||
    !sampled.candidates.some((c) => c.turnIndex === turn)
  ) {
    return undefined;
  }
  return sampled;
}

async function checkVerifiedHeyLife(
  { config, db }: { config: IdentityConfig & TranscriptionConfig; db: Db },
  bytes: Uint8Array,
  [from, to]: [number, number],
  signal?: AbortSignal,
  profilesOf: (db: Db) => ProfilesByModel = readProfiles,
  {
    check = checkOf([from, to]),
    continuation = false,
  }: { check?: Switches["heyLifeCheck"]; continuation?: boolean } = {}
): Promise<VerifiedHeyLifeText | { why: NotVerified } | Unanswered> {
  const start = performance.now();
  const told = (
    answer: VerifiedHeyLifeText | { why: NotVerified } | Unanswered,
    turns: number,
    extra: Record<string, number> = {}
  ) => {
    record(db, "hey_life.verified", {
      ...("text" in answer
        ? {
            ...(answer.isPartlyUnconfirmed && { isPartlyUnconfirmed: true }),
            verified: true,
          }
        : "why" in answer
          ? { verified: false, why: answer.why }
          : { error: answer.error, verified: false }),
      ...extra,
      // The stretch checked, to set beside his wake and speech end: a clipped greeting or a long tail shows here.
      from,
      ms: Math.round(performance.now() - start),
      to,
      turns,
    });
    return answer;
  };
  const mode = effectiveTranscriber(config);
  if (!isVoiceCheckLocal(config)) {
    return told({ why: "no_speech_service" }, 0);
  }
  const said = await transcribeBlock(config, bytes, signal, "interactive", {
    languages: mode === "hybrid",
    localOnly: keepsOnlySomeVoices({ end: to, start: from }),
  });
  const hearingMs = Math.round(performance.now() - start);
  if ("error" in said) {
    return told(said, 0);
  }
  const turns = said.heard.turns.length;
  const initial = heyLifeCandidatesOf(said.heard, { check, continuation });
  const recovered =
    !continuation && "why" in initial && initial.why === "no_wake"
      ? recoveredGreetingOf(said.heard, check)
      : undefined;
  const sampled = recovered ?? initial;
  if ("why" in sampled) {
    return told(
      sampled,
      turns,
      sampled.why === "words_outside_turns" ? outsideStatsOf(said.heard) : {}
    );
  }
  const embeddingFrom = performance.now();
  const embedded = await embedRanges(
    config,
    bytes,
    sampled.candidates.map((c) => c.range),
    () => quietIn(db, [from - QUIET_SLACK_MS, to]).length > 0,
    "interactive",
    { signal }
  );
  const parts = {
    embedMs: Math.round(performance.now() - embeddingFrom),
    hearingMs,
  };
  if (embedded === null) {
    return told({ why: "held" }, turns, parts);
  }
  if ("error" in embedded) {
    return told(embedded, turns, parts);
  }
  const answer = heyLifeOwnerTextOf(
    said.heard.turns,
    sampled,
    embedded.embeddings,
    profilesOf(db),
    { check, continuation, mode }
  );
  // Even a fully owner-attributed request needs his tap for any outgoing message.
  return told(
    recovered && "text" in answer
      ? { ...answer, isPartlyUnconfirmed: true }
      : answer,
    turns,
    parts
  );
}
