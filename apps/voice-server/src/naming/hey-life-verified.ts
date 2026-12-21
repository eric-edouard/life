// A "Hey Life" ask's words verified as his, for his phone to send by itself at his speech end
// (`POST /dictation/hey-life/verified`). The spoken path acts only on his verified wake and follow-up speech
// (Life's `hear-wake-words.ts`, `speakers/decide.ts`); an automatic send has no tap of his to approve the words, so it
// gets the same proof or nothing: the wake phrase in its first turn, every turn holding words a clean sample of his
// voice by the one owner rule (`ownerTurnOf`). Anything short of that is not verified, and the spoken path stays his
// ask. Mixed speech is never cut down to his part: another voice's words may change what he meant.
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

/** A word belongs to the turn its middle falls in, give or take this (seconds): turn and word times come from two models. */
const WORD_SLACK = 0.25;
/** Maximum pause (seconds) between adjacent words of one anchored wake phrase ("Hey" ... "Life"). */
const WAKE_WORD_GAP_S = 1;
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
 * The single anchored wake match in `words` (joined by single spaces), returning only from that greeting onward, or
 * null when the wake is absent, clipped, misheard, bare, duplicated or split across speakers or a pause.
 */
function anchoredWakeOf(
  words: readonly { end: number; start: number; text: string }[],
  owners: readonly number[],
  turns: readonly { speaker: string }[]
): string | null {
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
  return LETTER_OR_DIGIT.test(anchored.slice(wake[0].length)) ? anchored : null;
}

/**
 * What the transcript alone decides, before any voice is compared: his anchored words from the matched greeting onward,
 * and the clean sample range of every turn holding words in the submitted audio (`sampleRange`: at least
 * `minTurnSeconds` of clean speech, overlapping no other speaker, including any preamble). Not verified when a word
 * falls in no turn, a turn has no clean sample, or the transcript lacks one clear Life wake by name (`wakes()`: a
 * misheard "hey live", clipped greeting, duplicated wake or bare greeting is no wake) with something said after it.
 */
export function heyLifeSamplesOf(
  heard: Pick<Heard, "turns" | "words">
): { ranges: [number, number][]; text: string } | { why: NotVerified } {
  const words = heard.words.filter((w) => w.text.trim() !== "");
  if (words.length === 0) {
    return { why: "no_speech" };
  }
  const turnOf = (w: { end: number; start: number }) => {
    const middle = (w.start + w.end) / 2;
    // A neighbouring turn's timing slack must never absorb a different speaker's word.
    // Use slack only in a gap. Ambiguous coverage stays on the ordinary spoken path.
    for (const margin of [0, WORD_SLACK]) {
      let match: number | null = null;
      for (const [index, turn] of heard.turns.entries()) {
        if (middle >= turn.start - margin && middle <= turn.end + margin) {
          if (match !== null) return null;
          match = index;
        }
      }
      if (match !== null) return match;
    }
    // A long word at a turn's onset or offset may have its midpoint past WORD_SLACK while still
    // strictly overlapping the verified turn's audio. Accept only unambiguous strict overlap so
    // disjoint bystander words outside the verified sample are never attached.
    let overlap: number | null = null;
    for (const [index, turn] of heard.turns.entries()) {
      if (w.end > turn.start && w.start < turn.end) {
        if (overlap !== null) return null;
        overlap = index;
      }
    }
    return overlap;
  };
  const owned: number[] = [];
  for (const w of words) {
    const at = turnOf(w);
    if (at === null) {
      return { why: "words_outside_turns" };
    }
    owned.push(at);
  }
  const anchored = anchoredWakeOf(words, owned, heard.turns);
  if (anchored === null) {
    return { why: "no_wake" };
  }
  const worded = [...new Set(owned)].sort((a, b) => a - b);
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
  const ranges: [number, number][] = [];
  for (const i of worded) {
    const range = sampleRange(parsed, i);
    if (range === null) {
      return { why: "no_clean_sample" };
    }
    ranges.push(range);
  }
  return { ranges, text: anchored };
}

/**
 * Whether every sampled turn is his: one embedding per range, all of one model with his profile, each his by the one
 * owner rule (`ownerTurnOf`). Pure: the measurement over his labelled wakes runs it as the route does.
 */
export function heyLifeVerdictOf(
  rangeCount: number,
  embeddings: (Embedding | null)[],
  profiles: ProfilesByModel
): NotVerified | null {
  if (embeddings.length !== rangeCount) {
    return "no_clean_sample";
  }
  const all: Embedding[] = [];
  for (const e of embeddings) {
    if (e === null) {
      return "no_clean_sample";
    }
    all.push(e);
  }
  const models = new Set(all.map(modelKey));
  const [model] = models;
  const voices = model === undefined ? undefined : profiles.get(model);
  if (models.size !== 1 || voices?.people.some((p) => p.isOwner) !== true) {
    return "no_profile";
  }
  return all.every(
    (e) => ownerTurnOf(e.embedding, e.durationSeconds, voices) !== null
  )
    ? null
    : "not_his";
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
    const middle = (w.start + w.end) / 2;
    let nearest = Number.POSITIVE_INFINITY;
    for (const t of heard.turns) {
      const gap =
        middle < t.start
          ? t.start - middle
          : middle > t.end
            ? middle - t.end
            : 0;
      if (gap < nearest) nearest = gap;
    }
    const overlaps = heard.turns.some(
      (t) => w.end > t.start && w.start < t.end
    );
    if (nearest > WORD_SLACK && !overlaps) {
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
  profilesOf: (db: Db) => ProfilesByModel = readProfiles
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
  const sampled = heyLifeSamplesOf(said.heard);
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
    sampled.ranges,
    () => quietIn(db, [from - QUIET_SLACK_MS, to]).length > 0,
    "interactive"
  );
  if (embedded === null) {
    return told({ why: "held" }, turns);
  }
  if ("error" in embedded) {
    return told(embedded, turns);
  }
  const why = heyLifeVerdictOf(
    sampled.ranges.length,
    embedded.embeddings,
    profilesOf(db)
  );
  return told(why === null ? { text: sampled.text } : { why }, turns);
}
