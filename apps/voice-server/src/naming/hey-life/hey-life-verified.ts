// A "Hey Life" ask's words verified as his, for his phone to send by itself at his speech end
// (`POST /dictation/hey-life/verified`). Owner ruling (25 Dec 2026, revising 21 Dec 2026): by default
// (`voice.heyLifeCheck` = `wake`), the request starts at the first "Hey Life" whose voice is confirmed his by
// `ownerTurnOf` (longest clean >=1.5 s stretch of its turn via `cleanClipRange`, or a later turn of the same speaker
// label; never an earlier turn). After it, clearly non-owner speakers (`isClearlyNotOwner`, one sample per speaker)
// are cut, while unsure, short or unplaced words stay in and mark `isPartlyUnconfirmed` so code holds outgoing
// messages for his own Send. Under `everything` (and always for follow-ups, which have no greeting of their own),
// every kept word must belong to a clean >=1.5 s turn confirmed his, and an unsure or short post-wake turn refuses.
// A bystander alone can never trigger Life.
import { anchoredWakeOf } from "@life/server/src/core/wake-words";
import type { Db } from "@voice/db";

import type { ProfilesByModel } from "../../speakers/index";
import { readProfiles, RECOGNITION, sampleRange } from "../../speakers/index";
import type { Switches } from "../../store/index";
import {
  keepsOnlySomeVoices,
  quietIn,
  record,
  switches,
} from "../../store/index";
import type {
  Embedding,
  Heard,
  IdentityConfig,
  TranscriptionConfig,
  Unanswered,
} from "../../transcribe/index";
import {
  effectiveTranscriber,
  embedRanges,
  transcribeBlock,
} from "../../transcribe/index";
import {
  cleanRangesOf,
  expandedSampleRange,
  isForeign,
  isLanguageUnheard,
  joinedOf,
  LETTER_OR_DIGIT,
  outsideStatsOf,
  placedWordsOf,
  turnsOnlyOf,
} from "../spoken-ask/clip-words";
import type { CandidateSample } from "../spoken-ask/turn-voices";
import {
  isVoiceCheckLocal,
  MIN_CLEAN_SAMPLES,
  QUIET_SLACK_MS,
  turnVoicesOf,
  WAKE_MIN_CLEAN_SAMPLES,
} from "../spoken-ask/turn-voices";
import {
  anchoredWordsOf,
  greetingSampleTurnOf,
  judgedFrom,
  wakeMatchesOf,
} from "./greeting";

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

/** Matches `apps/voice-identity/app.py` `MAX_SECONDS`: `clips_of` caps any embedded clip here. */
const MAX_EMBED_SECONDS = 30;
/**
 * Interactive wake-mode cap per embedded turn: 5 s keeps full owner accuracy and 0% false accepts while cutting
 * cold CPU MECT-B2 embed latency by 40–60% and matching early `prepareVerifiedHeyLife` slices for `embed_once` cache hits.
 */
const WAKE_MAX_EMBED_SECONDS = 5;

const cappedWakeRangeOf = (
  range: [number, number],
  wakeWordStart?: number
): [number, number] => {
  const [start, end] = range;
  if (end - start <= WAKE_MAX_EMBED_SECONDS) {
    return range;
  }
  const anchor =
    wakeWordStart !== undefined &&
    wakeWordStart >= start + WAKE_MAX_EMBED_SECONDS - 1
      ? Math.max(start, Math.min(wakeWordStart, end - WAKE_MAX_EMBED_SECONDS))
      : start;
  return [anchor, Math.min(end, anchor + WAKE_MAX_EMBED_SECONDS)];
};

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

/**
 * Places each word on its speaker turn (`placedWordsOf`), computes clean ECAPA sample ranges (extended to include any `BOUNDARY_SLACK`
 * words without crossing neighbouring turns), and checks that the candidate turns contain a valid wake before calling ECAPA.
 */
export function heyLifeCandidatesOf(
  heard: Pick<Heard, "turns" | "words">,
  {
    check = "everything",
    continuation = false,
    greetingMinSamples = WAKE_MIN_CLEAN_SAMPLES,
  }: {
    check?: Switches["heyLifeCheck"];
    continuation?: boolean;
    greetingMinSamples?: number;
  } = {}
): HeyLifeCandidates | { why: NotVerified } {
  const { owners, touching, words, wordTurns } = placedWordsOf(heard);
  if (words.length === 0) {
    return { why: "no_speech" };
  }
  const wordedTurns = [...new Set(wordTurns.flat())];
  if (wordedTurns.length === 0) {
    return { why: "words_outside_turns" };
  }
  const parsed = turnsOnlyOf(heard);

  if (check === "wake" && !continuation) {
    const matches = wakeMatchesOf(words, wordTurns, heard.turns);
    if (matches.length === 0) {
      return { why: "no_wake" };
    }
    const greetingTurns = new Set(matches.map((m) => m.turnIndex));
    const rangesByTurn = cleanRangesOf(heard, words, owners, (i) =>
      greetingTurns.has(i) ? greetingMinSamples : MIN_CLEAN_SAMPLES
    );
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
    const wakeStartByTurn = new Map<number, number>();
    for (const m of validMatches) {
      const start = words[m.firstWord]?.start;
      if (start === undefined) continue;
      const prev = wakeStartByTurn.get(m.turnIndex);
      if (prev === undefined || start < prev) {
        wakeStartByTurn.set(m.turnIndex, start);
      }
    }
    const candidates: CandidateSample[] = [...chosenTurns]
      .toSorted((a, b) => a - b)
      .flatMap((turnIndex) => {
        const range = rangesByTurn.get(turnIndex);
        return range
          ? [
              {
                range: cappedWakeRangeOf(range, wakeStartByTurn.get(turnIndex)),
                turnIndex,
              },
            ]
          : [];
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
  const voices = turnVoicesOf(sampled.candidates, embeddings, profiles);
  if ("why" in voices) {
    return voices;
  }
  const { embeddedTurns, othersTurns, ownerTurns } = voices;
  const rangesByTurn = new Map(
    sampled.candidates.map((c) => [c.turnIndex, c.range] as const)
  );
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

/** Least audio worth comparing early, and least new audio before the same ask is heard again (seconds). */
const EARLY_S = 6;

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
      check: switches().heyLifeCheck,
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
    if (turns > 0) {
      earlyHeard.delete(from);
      earlyHeard.set(from, seconds);
      for (const ask of [...earlyHeard.keys()].slice(0, -EARLY_ASKS_KEPT)) {
        earlyHeard.delete(ask);
      }
    }
    told();
  } finally {
    early = null;
  }
}

/** The checks of each ask in order of arrival, by its `from`: the first is under way, the others wait for it. */
const inLine = new Map<
  number,
  { done: Promise<void>; isReplaced: boolean; to: number }[]
>();

/**
 * His words from the pendant's `from`..`to` (epoch ms), heard and checked on this computer alone, at interactive
 * priority; never MAI. `{ text }` only when verified as his. Quiet ranges are checked again before any voice
 * leaves for the identity service (`quietIn`). Logs carry counts, a reason and times, never words.
 *
 * One check of an ask at a time. The phone checks at each short pause and waits for its newest alone, but its hang-up
 * doesn't cross the Mac link once the audio is sent: so a check still waiting gives way to one of more of the ask. The
 * one under way ends: the speech service keeps the voices it compared for the next.
 */
export async function hearVerifiedHeyLife(
  ...check: Parameters<typeof checkVerifiedHeyLife>
): ReturnType<typeof checkVerifiedHeyLife> {
  const [{ db }, , [from, to], signal] = check;
  const start = performance.now();
  const line = inLine.get(from) ?? [];
  inLine.set(from, line);
  for (const waiting of line.slice(1)) {
    waiting.isReplaced ||= waiting.to < to;
  }
  const { promise: done, resolve: end } = Promise.withResolvers<void>();
  const mine = { done, isReplaced: false, to };
  const before = line.at(-1);
  line.push(mine);
  finalChecks += 1;
  // Whatever is still being compared early is left: this check compares what it needs itself.
  early?.abort();
  try {
    await before?.done;
    if (mine.isReplaced || signal?.aborted === true) {
      record(db, "hey_life.verified", {
        dropped: true,
        from,
        ms: Math.round(performance.now() - start),
        to,
        verified: false,
      });
      return {
        error: "identity_unavailable",
        message: "The caller left, or asked again with more",
      };
    }
    return await checkVerifiedHeyLife(...check);
  } finally {
    finalChecks -= 1;
    line.shift();
    if (line.length === 0) {
      inLine.delete(from);
    }
    end();
  }
}

/** The phone's audio opens 1.5 s before the mark (`wakePreRollSeconds`), which can land 0.5 s before a greeting. */
const GREETING_BY_S = 2;
// Only the phone's final wake check has both an acoustic trigger and an owner check.
// English /laɪ/ with a nearby ending (including voiced "live", which ASR often emits for "Life"). Leave passive hearing and previews exact.
const CLOSE_NAME = /^(?:like|light|lice|live)(?=[,.!?]*$)/i;
const STUTTER_GREETING = /^(?:hey|hej|hei|hé|hay|ey)[,.!?]*$/i;
function recoveredGreetingOf(
  heard: Heard,
  check: Switches["heyLifeCheck"]
): HeyLifeCandidates | undefined {
  // Allow one stuttered greeting ("Hey Hey live, ...") at the start of the clip, never an unrelated lead-in word.
  const offset =
    heard.words.length >= 3 &&
    STUTTER_GREETING.test(heard.words[0]?.text.trim() ?? "") &&
    STUTTER_GREETING.test(heard.words[1]?.text.trim() ?? "")
      ? 1
      : 0;
  const greeting = heard.words[offset];
  const name = heard.words[offset + 1];
  const rest = heard.words.slice(offset + 2);
  if (
    !greeting ||
    !name ||
    greeting.start > GREETING_BY_S ||
    !CLOSE_NAME.test(name.text.trim()) ||
    anchoredWakeOf(joinedOf(heard.words).text) !== undefined
  ) {
    return undefined;
  }
  const words = [
    greeting,
    { ...name, text: name.text.trim().replace(CLOSE_NAME, "Life") },
    ...rest,
  ];
  if (anchoredWakeOf(joinedOf(words).text)?.start !== 0) return undefined;
  const sampled = heyLifeCandidatesOf(
    { turns: heard.turns, words },
    { check, greetingMinSamples: MIN_CLEAN_SAMPLES }
  );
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
    check = switches().heyLifeCheck,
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
