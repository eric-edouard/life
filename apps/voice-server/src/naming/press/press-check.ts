// A pendant press's live clip, heard on this computer alone (`POST /dictation/press`,
// docs/plans/2026-12-28-pendant-press-fast-ask.md): transcribes once at interactive priority, embeds one clean sample
// per speaker (never every turn), and returns time-ordered turns labeled `owner`, `other` or `unsure`.
import type { Db } from "@voice/db";

import type { ProfilesByModel } from "../../speakers/index";
import { readProfiles } from "../../speakers/index";
import {
  keepsOnlyAgreed,
  keepsOnlySomeVoices,
  quietIn,
  record,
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
  isLanguageUnheard,
  placedWordsOf,
} from "../spoken-ask/clip-words";
import type { CandidateSample } from "../spoken-ask/turn-voices";
import {
  isVoiceCheckLocal,
  QUIET_SLACK_MS,
  turnVoicesOf,
} from "../spoken-ask/turn-voices";

export const PRESS_WHO = ["owner", "other", "unsure"] as const;
export type PressWho = (typeof PRESS_WHO)[number];

export interface PressTurn {
  text: string;
  who: PressWho;
}

export interface PressCandidates {
  candidates: CandidateSample[];
  owners: (number | null)[];
  words: Heard["words"];
}

export interface PressPrivacy {
  keepsOnlyAgreed: boolean;
  keepsOnlySomeVoices: boolean;
}

export type PressHeard =
  | { turns: PressTurn[] }
  | { error: "held" | "language" }
  | Unanswered;

/**
 * Places words on speaker turns and picks at most ONE clean sample per worded speaker (their longest clean stretch),
 * keeping embedding time ~1 s on a 30 s two-speaker clip instead of embedding every turn.
 */
export function pressCandidatesOf(
  heard: Pick<Heard, "turns" | "words">
): PressCandidates {
  const { owners, words } = placedWordsOf(heard);
  if (words.length === 0) {
    return { candidates: [], owners, words };
  }
  const wordedSpeakers = new Set<string>();
  for (const owner of owners) {
    const speaker = owner === null ? undefined : heard.turns[owner]?.speaker;
    if (speaker !== undefined) {
      wordedSpeakers.add(speaker);
    }
  }
  const rangesByTurn = cleanRangesOf(heard, words, owners);
  const bestBySpeaker = new Map<
    string,
    { len: number; range: [number, number]; turnIndex: number }
  >();
  for (const [i, turn] of heard.turns.entries()) {
    if (!wordedSpeakers.has(turn.speaker)) continue;
    const range = rangesByTurn.get(i);
    if (!range) continue;
    const len = range[1] - range[0];
    const prev = bestBySpeaker.get(turn.speaker);
    if (!prev || len > prev.len) {
      bestBySpeaker.set(turn.speaker, { len, range, turnIndex: i });
    }
  }
  const candidates: CandidateSample[] = [...bestBySpeaker.values()]
    .toSorted((a, b) => a.turnIndex - b.turnIndex)
    .map(({ range, turnIndex }) => ({ range, turnIndex }));
  return { candidates, owners, words };
}

/**
 * Labels each word's speaker (`owner`, `other` or `unsure`), drops turns disallowed by the clip's recording choice,
 * and joins neighbouring words with the same `who`. Pure.
 */
export function pressTurnsOf(
  turns: Pick<Heard, "turns">["turns"],
  sampled: PressCandidates,
  embeddings: readonly (Embedding | null)[],
  profiles: ProfilesByModel,
  privacy: PressPrivacy = { keepsOnlyAgreed: false, keepsOnlySomeVoices: false }
): PressTurn[] {
  if (sampled.words.length === 0) {
    return [];
  }
  const speakerWho = new Map<string, PressWho>();
  if (
    sampled.candidates.length > 0 &&
    embeddings.length === sampled.candidates.length
  ) {
    const voices = turnVoicesOf(sampled.candidates, embeddings, profiles);
    if (!("why" in voices)) {
      for (const candidate of sampled.candidates) {
        const speaker = turns[candidate.turnIndex]?.speaker;
        if (speaker === undefined) continue;
        if (voices.ownerTurns.has(candidate.turnIndex)) {
          speakerWho.set(speaker, "owner");
        } else if (voices.othersTurns.has(candidate.turnIndex)) {
          speakerWho.set(speaker, "other");
        }
      }
    }
  }
  const wordWhos: PressWho[] = sampled.owners.map((owner) => {
    const speaker = owner === null ? undefined : turns[owner]?.speaker;
    return speaker === undefined
      ? "unsure"
      : (speakerWho.get(speaker) ?? "unsure");
  });
  const hasOwner = wordWhos.includes("owner");
  const isAllowed = (who: PressWho) =>
    privacy.keepsOnlyAgreed
      ? who === "owner"
      : privacy.keepsOnlySomeVoices
        ? hasOwner
        : true;
  const out: PressTurn[] = [];
  for (const [i, w] of sampled.words.entries()) {
    const who = wordWhos[i] ?? "unsure";
    if (!isAllowed(who)) continue;
    const token = w.text.trim();
    if (token === "") continue;
    const last = out.at(-1);
    if (last && last.who === who) {
      last.text = `${last.text} ${token}`;
    } else {
      out.push({ text: token, who });
    }
  }
  return out;
}

/**
 * Hears a pendant press clip (`from`..`to`, epoch ms) on this computer alone at interactive priority.
 * Checks quiet ranges before transcribing and again before answering; logs only numbers in `press.heard`.
 */
export async function hearPress(
  { config, db }: { config: IdentityConfig & TranscriptionConfig; db: Db },
  bytes: Uint8Array,
  [from, to]: [number, number],
  signal?: AbortSignal,
  profilesOf: (db: Db) => ProfilesByModel = readProfiles
): Promise<PressHeard> {
  const start = performance.now();
  const isHeld = () => quietIn(db, [from - QUIET_SLACK_MS, to]).length > 0;
  const range = { end: to, start: from };
  const onlySome = keepsOnlySomeVoices(range);
  const onlyAgreed = keepsOnlyAgreed(range);
  const told = (
    answer: PressHeard,
    extra: { embedMs?: number; hearingMs?: number } = {}
  ): PressHeard => {
    if ("turns" in answer) {
      let owner = 0;
      let other = 0;
      let unsure = 0;
      for (const t of answer.turns) {
        if (t.who === "owner") owner += 1;
        else if (t.who === "other") other += 1;
        else unsure += 1;
      }
      record(db, "press.heard", {
        ...extra,
        from,
        ms: Math.round(performance.now() - start),
        other,
        owner,
        to,
        turns: answer.turns.length,
        unsure,
      });
    } else {
      record(db, "press.heard", {
        ...extra,
        error: answer.error,
        from,
        ms: Math.round(performance.now() - start),
        to,
        turns: 0,
      });
    }
    return answer;
  };
  if (isHeld()) {
    return told({ error: "held" });
  }
  const mode = effectiveTranscriber(config);
  if (!isVoiceCheckLocal(config)) {
    return told({
      error: "identity_unavailable",
      message: "local speech service unavailable",
    });
  }
  const said = await transcribeBlock(config, bytes, signal, "interactive", {
    languages: mode === "hybrid",
    localOnly: onlySome,
  });
  const hearingMs = Math.round(performance.now() - start);
  if ("error" in said) {
    return told(said, { hearingMs });
  }
  // Whoever speaks it: the local model writes other words for a language it doesn't hear, so the recording answers.
  if (mode === "hybrid" && isLanguageUnheard(said.heard.turns)) {
    return told({ error: "language" }, { hearingMs });
  }
  const sampled = pressCandidatesOf(said.heard);
  if (sampled.words.length === 0) {
    if (isHeld()) {
      return told({ error: "held" }, { hearingMs });
    }
    return told({ turns: [] }, { embedMs: 0, hearingMs });
  }
  let embeddings: (Embedding | null)[] = [];
  let embedMs = 0;
  if (sampled.candidates.length > 0) {
    const embeddingFrom = performance.now();
    const embedded = await embedRanges(
      config,
      bytes,
      sampled.candidates.map((c) => c.range),
      isHeld,
      "interactive",
      { localOnly: onlySome, signal }
    );
    embedMs = Math.round(performance.now() - embeddingFrom);
    if (embedded === null) {
      return told({ error: "held" }, { embedMs, hearingMs });
    }
    if ("error" in embedded) {
      return told(embedded, { embedMs, hearingMs });
    }
    embeddings = embedded.embeddings;
  }
  if (isHeld()) {
    return told({ error: "held" }, { embedMs, hearingMs });
  }
  const turns = pressTurnsOf(
    said.heard.turns,
    sampled,
    embeddings,
    profilesOf(db),
    { keepsOnlyAgreed: onlyAgreed, keepsOnlySomeVoices: onlySome }
  );
  return told({ turns }, { embedMs, hearingMs });
}
