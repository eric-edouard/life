// A "Hey Life" ask's words verified as his, for his phone to send by itself at his speech end
// (`POST /dictation/hey-life/verified`). Owner ruling (21 Dec 2026): when friends or bystanders talk before, during,
// or after his wake on the street, cut out non-owner turns and send his verified owner words immediately (~400 ms)
// rather than falling back to the slow batch upload. Every kept word must belong to a turn verified as his by
// `ownerTurnOf`, and any boundary word matched within `BOUNDARY_SLACK` extends that turn's ECAPA sample range so its
// audio is verified too. A bystander alone can never trigger Life.
import { wakes } from "@life/server/src/core/wake-words";
import type { Db } from "@voice/db";
import type { ParsedTranscript } from "@voice/db/schema";

import type { ProfilesByModel } from "../speakers/index";
import { ownerTurnOf, readProfiles, sampleRange } from "../speakers/index";
import { modelKey, quietIn, record } from "../store/index";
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
  speechServiceSet,
  transcribeBlock,
} from "../transcribe/index";

/** Why the words are not verified as his. Never his words: a reason, for his phone's event and the server's. */
export const NOT_VERIFIED = [
  "no_speech_service",
  "no_speech",
  "no_wake",
  "words_outside_turns",
  "no_clean_sample",
  "language",
  "no_profile",
  "not_his",
  "held",
] as const;
export type NotVerified = (typeof NOT_VERIFIED)[number];

/** Maximum pause (seconds) between adjacent words of one anchored wake phrase ("Hey" ... "Life"). */
const WAKE_WORD_GAP_S = 1;
/**
 * Maximum gap (seconds) between a word's span and a single nearest speaker turn to absorb ASR (Parakeet) vs.
 * diarization (Sortformer) onset/offset jitter (~180 ms observed live). Any word matched this way expands that
 * turn's ECAPA sample range (without crossing another turn) so its audio enters voice verification.
 */
const BOUNDARY_SLACK = 0.35;
/** How far before `from` the Mac's dictation still holds the audio: the preview's own slack (`SPAN_SLACK_MS`). */
const QUIET_SLACK_MS = 1000;

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
/** A clipped greeting missing its opening "h" ("ey Life"): rejected here so the ordinary path handles it. */
const CLIPPED_GREETING = /^ey\b/i;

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
 * The single anchored wake match in `words` (joined by single spaces), returning the text from that greeting onward
 * and the index in `words` of the wake's first word, or null when the wake is absent, clipped, misheard, bare,
 * duplicated or split across speakers or a pause.
 */
function anchoredWakeOf(
  words: readonly { end: number; start: number; text: string }[],
  owners: readonly number[],
  turns: readonly { speaker: string }[]
): { firstWord: number; text: string } | null {
  const spans: { end: number; start: number }[] = [];
  const parts: string[] = [];
  let cursor = 0;
  for (const w of words) {
    const token = w.text.trim();
    spans.push({ end: cursor + token.length, start: cursor });
    parts.push(token);
    cursor += token.length + 1;
  }
  const text = parts.join(" ");
  const matches = [...text.matchAll(new RegExp(wakes().wake.source, "gi"))];
  const wake = matches.length === 1 ? matches[0] : undefined;
  const name = wake?.[1];
  if (
    wake === undefined ||
    name === undefined ||
    !wakes().isName(name) ||
    CLIPPED_GREETING.test(wake[0])
  ) {
    return null;
  }
  const matchStart = wake.index;
  if (
    !isContiguousWake(
      words,
      spans,
      owners,
      turns,
      matchStart,
      matchStart + wake[0].length
    )
  ) {
    return null;
  }
  const anchored = text.slice(matchStart).trim();
  if (!LETTER_OR_DIGIT.test(anchored.slice(wake[0].length))) {
    return null;
  }
  const firstWord = spans.findIndex((s) => s.end > matchStart);
  return firstWord === -1 ? null : { firstWord, text: anchored };
}

export interface CandidateSample {
  range: [number, number];
  turnIndex: number;
}

export interface HeyLifeCandidates {
  candidates: CandidateSample[];
  owners: (number | null)[];
  words: { end: number; start: number; text: string }[];
}

/**
 * Assigns each non-empty word to its speaker turn (unique strict overlap, else unique nearest turn within
 * `BOUNDARY_SLACK`), computes clean ECAPA sample ranges (extended to include any `BOUNDARY_SLACK` words without
 * crossing neighbouring turns), and checks that the candidate turns contain a valid wake before calling ECAPA.
 */
export function heyLifeCandidatesOf(
  heard: Pick<Heard, "turns" | "words">,
  { continuation = false }: { continuation?: boolean } = {}
): HeyLifeCandidates | { why: NotVerified } {
  const words = heard.words.filter((w) => w.text.trim() !== "");
  if (words.length === 0) {
    return { why: "no_speech" };
  }
  const turnOf = (w: { end: number; start: number }): number | null => {
    let overlap: number | null = null;
    for (const [index, turn] of heard.turns.entries()) {
      if (w.end > turn.start && w.start < turn.end) {
        if (overlap !== null) return null;
        overlap = index;
      }
    }
    if (overlap !== null) return overlap;
    // Absorb Parakeet-vs-Sortformer onset/offset jitter when only one turn sits within BOUNDARY_SLACK.
    let near: number | null = null;
    for (const [index, turn] of heard.turns.entries()) {
      const gap = w.end <= turn.start ? turn.start - w.end : w.start - turn.end;
      if (gap <= BOUNDARY_SLACK) {
        if (near !== null) return null;
        near = index;
      }
    }
    return near;
  };

  const owners = words.map((w) => turnOf(w));
  const wordedTurns = [
    ...new Set(owners.filter((o): o is number => o !== null)),
  ].sort((a, b) => a - b);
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

  const candidates: CandidateSample[] = [];
  for (const i of wordedTurns) {
    const base = sampleRange(parsed, i);
    if (base === null) continue;
    const self = heard.turns[i];
    let [start, end] = base;
    // Only expand an untrimmed edge of `sampleRange` so an overlapping speaker's turn is never re-included.
    const canExpandStart = self !== undefined && start <= self.start;
    const canExpandEnd = self !== undefined && end >= self.end;
    for (const [wIdx, owner] of owners.entries()) {
      if (owner !== i) continue;
      const w = words[wIdx];
      if (!w) continue;
      if (canExpandStart && w.start < start) start = w.start;
      if (canExpandEnd && w.end > end) end = w.end;
    }
    // Clamp expanded range so it never crosses into another speaker's turn.
    if (self) {
      for (const [j, other] of heard.turns.entries()) {
        if (j === i || other.speaker === self.speaker) continue;
        if (other.end <= self.start && other.end > start) start = other.end;
        if (other.start >= self.end && other.start < end) end = other.start;
      }
    }
    if (end > start) {
      candidates.push({ range: [start, end], turnIndex: i });
      // Drop any boundary-slack word whose edge couldn't expand into the verified sample range.
      for (const [wIdx, owner] of owners.entries()) {
        if (owner !== i) continue;
        const w = words[wIdx];
        if (!w || !self) continue;
        const outsideTurn = w.end <= self.start || w.start >= self.end;
        if (outsideTurn && (w.start < start || w.end > end)) {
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
    return { candidates, owners, words };
  }

  const preWake = anchoredWakeOf(keptWords, keptOwners, heard.turns);
  if (preWake === null) {
    return { why: "no_wake" };
  }
  const preWakeOrig = keptOriginalIdx[preWake.firstWord] ?? 0;
  for (const owner of owners.slice(preWakeOrig)) {
    if (owner === null) {
      return { why: "words_outside_turns" };
    }
    if (!candidateSet.has(owner)) {
      return { why: "no_clean_sample" };
    }
  }

  return { candidates, owners, words };
}

/**
 * Keeps only words belonging to candidate turns that ECAPA verified as his (`ownerTurnOf`), cutting out friends' and
 * bystanders' turns, then extracts the single anchored "Hey Life" request from his words alone. Pure.
 */
export function heyLifeOwnerTextOf(
  turns: Pick<Heard, "turns">["turns"],
  sampled: HeyLifeCandidates,
  embeddings: (Embedding | null)[],
  profiles: ProfilesByModel,
  { continuation = false }: { continuation?: boolean } = {}
): { text: string } | { why: NotVerified } {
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
  for (const [i, candidate] of sampled.candidates.entries()) {
    const e = embeddings[i];
    if (e !== null && e !== undefined) {
      embeddedTurns.add(candidate.turnIndex);
      if (ownerTurnOf(e.embedding, e.durationSeconds, voices) !== null) {
        ownerTurns.add(candidate.turnIndex);
      }
    }
  }
  if (ownerTurns.size === 0) {
    return { why: "not_his" };
  }
  const ownerWords: { end: number; start: number; text: string }[] = [];
  const ownerIndices: number[] = [];
  const ownerOriginalIdx: number[] = [];
  for (const [idx, owner] of sampled.owners.entries()) {
    const w = sampled.words[idx];
    if (owner !== null && ownerTurns.has(owner) && w) {
      ownerWords.push(w);
      ownerIndices.push(owner);
      ownerOriginalIdx.push(idx);
    }
  }
  if (continuation) {
    const text = ownerWords.map((w) => w.text.trim()).join(" ");
    if (!LETTER_OR_DIGIT.test(text)) {
      return { why: "no_speech" };
    }
    // Validate every word from index 0 so an unembedded leading turn ("Don't ...") never disappears.
    for (const owner of sampled.owners) {
      if (owner === null) {
        return { why: "words_outside_turns" };
      }
      if (!embeddedTurns.has(owner)) {
        return { why: "no_clean_sample" };
      }
    }
    return { text };
  }
  const anchored = anchoredWakeOf(ownerWords, ownerIndices, turns);
  if (anchored === null) {
    return { why: "no_wake" };
  }
  const wakeOrig = ownerOriginalIdx[anchored.firstWord] ?? 0;
  for (const owner of sampled.owners.slice(wakeOrig)) {
    if (owner === null) {
      return { why: "words_outside_turns" };
    }
    if (!embeddedTurns.has(owner)) {
      return { why: "no_clean_sample" };
    }
  }
  return { text: anchored.text };
}

/** Numeric diagnostics for `words_outside_turns` (counts and milliseconds only, never words). */
function outsideStatsOf(heard: Pick<Heard, "turns" | "words">): {
  maxGapMs: number;
  outsideCount: number;
} {
  let outsideCount = 0;
  let maxGapS = 0;
  for (const w of heard.words) {
    if (w.text.trim() === "") continue;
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

/**
 * His words from the pendant's `from`..`to` (epoch ms), heard and checked on this computer alone, at interactive
 * priority; never MAI. `{ text }` only when verified as his. The Mac's dictation is checked again before any voice
 * leaves for the identity service (`quietIn`). Logs carry counts, a reason and times, never words.
 */
export async function hearVerifiedHeyLife(
  { config, db }: { config: IdentityConfig & TranscriptionConfig; db: Db },
  bytes: Uint8Array,
  [from, to]: [number, number],
  signal?: AbortSignal,
  profilesOf: (db: Db) => ProfilesByModel = readProfiles,
  { continuation = false }: { continuation?: boolean } = {}
): Promise<{ text: string } | { why: NotVerified } | Unanswered> {
  const start = performance.now();
  const told = (
    answer: { text: string } | { why: NotVerified } | Unanswered,
    turns: number,
    extra: Record<string, number> = {}
  ) => {
    record(db, "hey_life.verified", {
      ...("text" in answer
        ? { verified: true }
        : "why" in answer
          ? { verified: false, why: answer.why }
          : { error: answer.error, verified: false }),
      ...extra,
      ms: Math.round(performance.now() - start),
      turns,
    });
    return answer;
  };
  if (effectiveTranscriber(config) === "mai" || !speechServiceSet(config)) {
    return told({ why: "no_speech_service" }, 0);
  }
  const said = await transcribeBlock(config, bytes, signal, "interactive");
  if ("error" in said) {
    return told(said, 0);
  }
  const turns = said.heard.turns.length;
  const route = routeIn(effectiveTranscriber(config), said.heard);
  if (route.kind !== "turns" || route.routed.length > 0) {
    // A turn in a language the local model doesn't hear: the spoken path sends it to MAI; this never does.
    return told({ why: "language" }, turns);
  }
  const sampled = heyLifeCandidatesOf(said.heard, { continuation });
  if ("why" in sampled) {
    return told(
      sampled,
      turns,
      sampled.why === "words_outside_turns" ? outsideStatsOf(said.heard) : {}
    );
  }
  const embedded = await embedRanges(
    config,
    bytes,
    sampled.candidates.map((c) => c.range),
    () => quietIn(db, [from - QUIET_SLACK_MS, to]).length > 0,
    "interactive"
  );
  if (embedded === null) {
    return told({ why: "held" }, turns);
  }
  if ("error" in embedded) {
    return told(embedded, turns);
  }
  return told(
    heyLifeOwnerTextOf(
      said.heard.turns,
      sampled,
      embedded.embeddings,
      profilesOf(db),
      { continuation }
    ),
    turns
  );
}
