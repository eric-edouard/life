import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import {
  isGoneOf,
  type ThreadEntryRow,
  undeletedThreadEntriesOf,
} from "../../agent-service-reads/thread-reads";
import { sliceWellFormedOf } from "../../core/clip-words";
import { deletionsNow } from "../../memory/corrections/corrections";
import type { Deletions } from "../../memory/corrections/deletions";
import { isSourceHidden } from "../../memory/corrections/hidden-sources";
import {
  searchScreenWordsForPhone,
  shownVoiceHitsOf,
} from "../../memory/search/search";
import { searchVoice } from "../../voice-server/voice-server-search";

export type PhoneSearchTier = "fast" | "deep";
export type PhoneSearchKind = "life_turn" | "screen" | "transcript";

export interface PhoneSearchHit {
  appName?: string;
  at: string;
  conversationId?: string;
  firstTurn?: number;
  id: string;
  kind: PhoneSearchKind;
  lastTurn?: number;
  screenRef?: string;
  snippet: string;
  title: string;
  turnId?: number;
}

export type PhoneSearchReply = {
  hits: PhoneSearchHit[];
  notices?: string[];
  tier: PhoneSearchTier;
};

export interface PhoneSearchOptions {
  limit?: number;
  query: string;
  tier: PhoneSearchTier;
}

type SearchableThreadRow = Pick<
  ThreadEntryRow,
  "answer" | "asked_at" | "id" | "refs" | "words"
>;

export interface PhoneSearchDeps {
  deletions?: Deletions;
  readThreadRows?: () => SearchableThreadRow[];
  screenSearch?: typeof searchScreenWordsForPhone;
  voiceSearch?: typeof searchVoice;
}

const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 30;
const WORD = /[\p{L}\p{N}]+/gu;
const SPACE = /\s+/g;

const clean = (text: string) => text.replace(SPACE, " ").trim();

const clip = (text: string, max: number) => {
  const flat = clean(text);
  return flat.length > max
    ? `${sliceWellFormedOf(flat, max - 1).trimEnd()}…`
    : flat;
};

/** An answer as he reads it: no Markdown marks, no code, table or answer block. */
const proseOf = (answer: string) => {
  const line = (words: string) => `${words}\n`;
  return Bun.markdown.render(answer, {
    code: () => "\n",
    heading: line,
    listItem: line,
    paragraph: line,
    table: () => "\n",
  });
};

const LEAD = 24;

/** `text` cut to `max`, from a few words before its first match when that stands past where a row ends. */
const excerptOf = (text: string, words: readonly string[], max: number) => {
  const flat = clean(text);
  const lower = flat.toLowerCase();
  const at = Math.min(
    ...words.map((w) => lower.indexOf(w)).filter((i) => i !== -1)
  );
  if (!Number.isFinite(at) || at <= LEAD * 2) {
    return clip(flat, max);
  }
  const space = flat.indexOf(" ", at - LEAD);
  const from = space !== -1 && space < at ? space + 1 : at;
  return `…${clip(flat.slice(from), max - 1)}`;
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

/** None while the agent service is off or its store unreadable: the other results still come. */
const readLifeTurns = (): SearchableThreadRow[] => {
  const read = readAgentServiceStore((db) => undeletedThreadEntriesOf(db), []);
  return read.state === "ok" ? read.value : [];
};

function searchLifeTurns(
  query: string,
  limit: number,
  deletions: Deletions,
  readThreadRows?: () => SearchableThreadRow[]
): PhoneSearchHit[] {
  const words = wordsOf(query);
  if (words.length === 0) {
    return [];
  }
  const rows = readThreadRows ? readThreadRows() : readLifeTurns();
  const hits: PhoneSearchHit[] = [];
  for (let i = rows.length - 1; i >= 0 && hits.length < limit; i -= 1) {
    const row = rows[i];
    if (!row || isGoneOf(deletions.refs, row)) {
      continue;
    }
    const asked = row.words ?? "";
    const answered = proseOf(row.answer ?? "").trim();
    if (!matchesAll(`${asked} ${answered}`, words)) {
      continue;
    }
    hits.push({
      at: row.asked_at,
      id: `thread:${row.id}`,
      kind: "life_turn",
      snippet: excerptOf(answered || asked, words, 160),
      title: clip(asked || answered, 80),
      turnId: row.id,
    });
  }
  return hits;
}

async function searchTranscripts(
  query: string,
  limit: number,
  voiceSearch: typeof searchVoice,
  deletions: Deletions
): Promise<{ hits: PhoneSearchHit[]; notices?: string[] }> {
  if (isSourceHidden("voice")) {
    return { hits: [], notices: ["Voice transcripts are hidden in Privacy."] };
  }
  try {
    const raw = await voiceSearch(query, {}, limit);
    const visible = shownVoiceHitsOf(raw, deletions).filter(
      (h) => !deletions.refs.has(h.conversationId)
    );
    const hits: PhoneSearchHit[] = visible.map((h) => {
      const who = h.speakers.filter(Boolean).join(", ");
      return {
        at: h.capturedFrom ?? "",
        conversationId: h.conversationId,
        firstTurn: h.firstTurn,
        id: `voice:${h.conversationId}:${h.firstTurn}`,
        kind: "transcript",
        lastTurn: h.lastTurn,
        snippet: clip(h.text, 160),
        title: who ? `${who} · Pendant` : "Spoken transcript",
      };
    });
    return { hits };
  } catch {
    return {
      hits: [],
      notices: ["Spoken transcripts are temporarily unavailable."],
    };
  }
}

async function searchScreenHits(
  query: string,
  limit: number,
  deletions: Deletions,
  semantic: boolean,
  screenSearch: typeof searchScreenWordsForPhone
): Promise<PhoneSearchHit[]> {
  try {
    const found = await screenSearch(query, { deletions, limit, semantic });
    return found.map((h) => ({
      appName: h.appName,
      at: h.at,
      id: h.ref,
      kind: "screen" as const,
      screenRef: h.ref,
      snippet: clip(h.snippet, 160),
      title: clip(
        h.title && h.title !== h.appName
          ? `${h.appName} · ${h.title}`
          : h.appName,
        80
      ),
    }));
  } catch {
    return [];
  }
}

/** Structured tiered search for the owner's phone: fast (Life thread + FTS5 screen) or deep (pendant transcripts + semantic screen). */
export async function searchPhone(
  options: PhoneSearchOptions,
  deps?: PhoneSearchDeps
): Promise<PhoneSearchReply> {
  const query = options.query.trim();
  const limit = Math.min(
    Math.max(options.limit ?? DEFAULT_LIMIT, 1),
    MAX_LIMIT
  );
  if (!query) {
    return { hits: [], tier: options.tier };
  }
  const deletions = deps?.deletions ?? deletionsNow();
  const screenSearch = deps?.screenSearch ?? searchScreenWordsForPhone;
  if (options.tier === "fast") {
    const turns = searchLifeTurns(
      query,
      limit,
      deletions,
      deps?.readThreadRows
    );
    const screen = await searchScreenHits(
      query,
      limit,
      deletions,
      false,
      screenSearch
    );
    return {
      hits: [...turns, ...screen],
      tier: "fast",
    };
  }
  const [deep, semanticScreen] = await Promise.all([
    searchTranscripts(
      query,
      limit,
      deps?.voiceSearch ?? searchVoice,
      deletions
    ),
    searchScreenHits(query, limit, deletions, true, screenSearch),
  ]);
  return {
    hits: [...deep.hits, ...semanticScreen],
    ...(deep.notices ? { notices: deep.notices } : {}),
    tier: "deep",
  };
}
