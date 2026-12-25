import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { undeletedThreadEntriesOf } from "../../agent-service-reads/thread-reads";
import { deletionsNow } from "../../memory/corrections/corrections";
import { isSourceHidden } from "../../memory/corrections/hidden-sources";
import { searchVoice } from "../../voice-server/voice-server-search";
import { turnRef } from "../../voice-server/voice-turns";
import { isGoneOf } from "../life-thread/life-thread";

export type PhoneSearchTier = "fast" | "deep";
export type PhoneSearchKind = "life_turn" | "transcript";

export interface PhoneSearchHit {
  at: string;
  conversationId?: string;
  firstTurn?: number;
  id: string;
  kind: PhoneSearchKind;
  lastTurn?: number;
  snippet: string;
  title: string;
  turnId?: number;
}

export interface PhoneSearchReply {
  hits: PhoneSearchHit[];
  notices?: string[];
  tier: PhoneSearchTier;
}

export interface PhoneSearchOptions {
  limit?: number;
  query: string;
  tier: PhoneSearchTier;
}

const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 30;
const WORD = /[\p{L}\p{N}]+/gu;
const SPACE = /\s+/g;

const clean = (text: string) => text.replace(SPACE, " ").trim();

const clip = (text: string, max: number) => {
  const flat = clean(text);
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

const wordsOf = (query: string) =>
  (query.toLowerCase().match(WORD) ?? []).filter((w) => w.length > 0);

const matchesAll = (haystack: string, words: readonly string[]) => {
  if (words.length === 0) {
    return false;
  }
  const lower = haystack.toLowerCase();
  return words.every((w) => lower.includes(w));
};

function searchLifeTurns(query: string, limit: number): PhoneSearchHit[] {
  const words = wordsOf(query);
  if (words.length === 0) {
    return [];
  }
  const db = readAgentServiceStore();
  if (!db) {
    return [];
  }
  const gone = deletionsNow().refs;
  const rows = undeletedThreadEntriesOf(db);
  const hits: PhoneSearchHit[] = [];
  for (let i = rows.length - 1; i >= 0 && hits.length < limit; i -= 1) {
    const row = rows[i];
    if (!row || isGoneOf(row.id, gone)) {
      continue;
    }
    const asked = row.words ?? "";
    const answered = row.answer ?? "";
    if (!matchesAll(`${asked} ${answered}`, words)) {
      continue;
    }
    hits.push({
      at: row.wakeStart,
      id: `thread:${row.id}`,
      kind: "life_turn",
      snippet: clip(answered || asked, 160),
      title: clip(asked || answered, 80),
      turnId: row.id,
    });
  }
  return hits;
}

async function searchTranscripts(
  query: string,
  limit: number,
  voiceSearch = searchVoice,
  gone: ReadonlySet<string> = deletionsNow().refs
): Promise<{ hits: PhoneSearchHit[]; notices?: string[] }> {
  if (isSourceHidden("voice")) {
    return { hits: [], notices: ["Voice transcripts are hidden in Privacy."] };
  }
  try {
    const raw = await voiceSearch(query, {}, limit);
    const hits: PhoneSearchHit[] = [];
    for (const h of raw) {
      if (
        gone.has(h.conversationId) ||
        gone.has(turnRef(h.conversationId, h.firstTurn))
      ) {
        continue;
      }
      const who = h.speakers.filter(Boolean).join(", ");
      hits.push({
        at: h.capturedFrom ?? "",
        conversationId: h.conversationId,
        firstTurn: h.firstTurn,
        id: `voice:${h.conversationId}:${h.firstTurn}`,
        kind: "transcript",
        lastTurn: h.lastTurn,
        snippet: clip(h.text, 160),
        title: who ? `${who} · Pendant` : "Spoken transcript",
      });
    }
    return { hits };
  } catch {
    return {
      hits: [],
      notices: ["Spoken transcripts are temporarily unavailable."],
    };
  }
}

/** Structured tiered search for the owner's phone: fast (Life thread history) or deep (pendant transcripts). */
export async function searchPhone(
  options: PhoneSearchOptions,
  deps?: {
    deletedRefs?: ReadonlySet<string>;
    voiceSearch?: typeof searchVoice;
  }
): Promise<PhoneSearchReply> {
  const query = options.query.trim();
  const limit = Math.min(
    Math.max(options.limit ?? DEFAULT_LIMIT, 1),
    MAX_LIMIT
  );
  if (!query) {
    return { hits: [], tier: options.tier };
  }
  if (options.tier === "fast") {
    return { hits: searchLifeTurns(query, limit), tier: "fast" };
  }
  const deep = await searchTranscripts(
    query,
    limit,
    deps?.voiceSearch ?? searchVoice,
    deps?.deletedRefs ?? deletionsNow().refs
  );
  return {
    hits: deep.hits,
    ...(deep.notices ? { notices: deep.notices } : {}),
    tier: "deep",
  };
}
