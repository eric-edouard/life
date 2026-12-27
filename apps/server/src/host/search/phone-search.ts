import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import {
  isGoneOf,
  undeletedThreadEntriesOf,
} from "../../agent-service-reads/thread-reads";
import type { ThreadEntryRow } from "../../agent-service-reads/thread-reads";
import { sliceWellFormedOf } from "../../core/clip-words";
import { deletionsNow } from "../../memory/corrections/corrections";
import type { Deletions } from "../../memory/corrections/deletions";
import { isSourceHidden } from "../../memory/corrections/hidden-sources";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import {
  hasAnyHidden,
  readHiddenSubjectsNow,
} from "../../memory/reads/hidden-visibility";
import type { HiddenVisibilityNow } from "../../memory/reads/hidden-visibility";
import { readPhoneNameHits } from "../../memory/search/phone-memory-hits";
import type {
  PhoneMemoryHit,
  PhoneMemoryKind,
  PhoneNameHit,
} from "../../memory/search/phone-memory-hits";
import {
  searchScreenWordsForPhone,
  shownVoiceHitsOf,
} from "../../memory/search/search";
import { startsWords } from "../../memory/search/text-match";
import { searchVoice } from "../../voice-server/voice-server-search";
import { phoneMemoryInWorker } from "./search-in-worker";

/**
 * What his phone asks for, all at once, each answering as soon as it can: `fast` names and his own words, `memory` mail,
 * notes and photos by their words, `meaning` the same by meaning, `deep` what was said aloud and the screen by meaning.
 */
export type PhoneSearchTier = "deep" | "fast" | "meaning" | "memory";
export type PhoneSearchKind =
  | PhoneMemoryKind
  | "life_turn"
  | "matter"
  | "project"
  | "screen"
  | "transcript";

export interface PhoneSearchHit {
  appName?: string;
  at: string;
  conversationId?: string;
  firstTurn?: number;
  id: string;
  isClosed?: true;
  kind: PhoneSearchKind;
  lastTurn?: number;
  /** Who a mail is from or to, when Life knows them. */
  personRef?: string;
  screenRef?: string;
  snippet: string;
  title: string;
  turnId?: number;
  who?: string;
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

type SearchableThreadRow = Pick<
  ThreadEntryRow,
  "answer" | "asked_at" | "id" | "refs" | "words"
>;

export type PhoneSearchVisibility = Pick<
  HiddenVisibilityNow,
  "hidden" | "isMatterIdHidden" | "isPersonHidden" | "isRefHidden"
> & { people?: Pick<People, "resolve"> };

export interface PhoneSearchDeps {
  deletions?: Deletions;
  memorySearch?: typeof phoneMemoryInWorker;
  nameSearch?: (query: string, limit: number) => Promise<PhoneNameHit[]>;
  readThreadRows?: () => SearchableThreadRow[];
  screenSearch?: typeof searchScreenWordsForPhone;
  visibility?: PhoneSearchVisibility;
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
  // Where a word of the text starts with one of his; else inside one (a script without spaces).
  const at =
    [...lower.matchAll(WORD)].find((m) => words.some((w) => m[0].startsWith(w)))
      ?.index ??
    Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i !== -1));
  if (!Number.isFinite(at) || at <= LEAD * 2) {
    return clip(flat, max);
  }
  const space = flat.indexOf(" ", at - LEAD);
  const from = space !== -1 && space < at ? space + 1 : at;
  return `…${clip(flat.slice(from), max - 1)}`;
};

const wordsOf = (query: string) =>
  (query.toLowerCase().match(WORD) ?? []).filter((w) => w.length > 0);

/** None while the agent service is off or its store unreadable: the other results still come. */
const readLifeTurns = (): SearchableThreadRow[] => {
  const read = readAgentServiceStore((db) => undeletedThreadEntriesOf(db), []);
  return read.state === "ok" ? read.value : [];
};

const storedRefsOf = (raw: string): string[] => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
};

function searchLifeTurns(
  query: string,
  limit: number,
  deletions: Deletions,
  visibility: PhoneSearchVisibility,
  readThreadRows?: () => SearchableThreadRow[]
): PhoneSearchHit[] {
  const words = wordsOf(query);
  if (words.length === 0) {
    return [];
  }
  const holds = startsWords(query);
  const hasHidden = hasAnyHidden(visibility.hidden);
  const rows = readThreadRows ? readThreadRows() : readLifeTurns();
  const hits: PhoneSearchHit[] = [];
  for (let i = rows.length - 1; i >= 0 && hits.length < limit; i -= 1) {
    const row = rows[i];
    if (
      !row ||
      isGoneOf(deletions.refs, row) ||
      (hasHidden &&
        storedRefsOf(row.refs).some((ref) => visibility.isRefHidden(ref)))
    ) {
      continue;
    }
    const asked = row.words ?? "";
    const answered = proseOf(row.answer ?? "").trim();
    if (!holds(`${asked} ${answered}`)) {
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

const isVoiceHitHidden = (
  hit: { conversationId: string; speakers: readonly string[] },
  visibility: PhoneSearchVisibility
): boolean => {
  if (!hasAnyHidden(visibility.hidden)) {
    return false;
  }
  if (visibility.isRefHidden(hit.conversationId)) {
    return true;
  }
  return hit.speakers.some((speaker) => {
    if (!speaker) {
      return false;
    }
    if (visibility.isPersonHidden(speaker)) {
      return true;
    }
    const resolved =
      visibility.people?.resolve(speaker, "voice") ??
      visibility.people?.resolve(speaker);
    return visibility.isPersonHidden(resolved);
  });
};

async function searchTranscripts(
  query: string,
  limit: number,
  voiceSearch: typeof searchVoice,
  deletions: Deletions,
  visibility: PhoneSearchVisibility
): Promise<{ hits: PhoneSearchHit[]; notices?: string[] }> {
  if (isSourceHidden("voice")) {
    return { hits: [], notices: ["Voice transcripts are hidden in Privacy."] };
  }
  try {
    const raw = await voiceSearch(query, {}, limit);
    const visible = shownVoiceHitsOf(raw, deletions).filter(
      (h) =>
        !deletions.refs.has(h.conversationId) &&
        !isVoiceHitHidden(h, visibility)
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
): Promise<{ hits: PhoneSearchHit[]; notices?: string[] }> {
  if (isSourceHidden("screen")) {
    return { hits: [], notices: ["Screen words are hidden in Privacy."] };
  }
  try {
    const found = await screenSearch(query, { deletions, limit, semantic });
    return {
      hits: found.map((h) => ({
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
      })),
    };
  } catch {
    return {
      hits: [],
      notices: ["Remembered screen search is temporarily unavailable."],
    };
  }
}

interface Section {
  hits: PhoneSearchHit[];
  notices?: string[];
}

const memoryHitOf =
  (words: readonly string[]) =>
  ({ text, ...hit }: PhoneMemoryHit | PhoneNameHit): PhoneSearchHit => ({
    ...hit,
    snippet: excerptOf(text, words, 160),
    title: clip(hit.title, 80),
  });

/** His matters and projects by name; a log that can't be read costs these alone. */
async function searchNames(
  query: string,
  limit: number,
  visibility: PhoneSearchVisibility,
  nameSearch?: PhoneSearchDeps["nameSearch"]
): Promise<Section> {
  try {
    const found = nameSearch
      ? await nameSearch(query, limit)
      : await readPhoneNameHits(query, limit, await readPeople(), visibility);
    return { hits: found.map(memoryHitOf(wordsOf(query))) };
  } catch {
    return {
      hits: [],
      notices: ["Matters and projects are temporarily unavailable."],
    };
  }
}

/** Mail, notes and photos, by their words or by meaning. */
async function searchMemory(
  query: string,
  limit: number,
  byMeaning: boolean,
  memorySearch: typeof phoneMemoryInWorker
): Promise<Section> {
  try {
    const found = await memorySearch({ byMeaning, limit, query });
    return {
      hits: found.hits.map(memoryHitOf(wordsOf(query))),
      ...(found.isMeaningDown
        ? { notices: ["Searching by meaning is temporarily unavailable."] }
        : {}),
    };
  } catch {
    return {
      hits: [],
      notices: ["Mail, notes and photos are temporarily unavailable."],
    };
  }
}

/** Structured tiered search for the owner's phone (`PhoneSearchTier`). */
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
  if (options.tier === "memory" || options.tier === "meaning") {
    return {
      ...(await searchMemory(
        query,
        limit,
        options.tier === "meaning",
        deps?.memorySearch ?? phoneMemoryInWorker
      )),
      tier: options.tier,
    };
  }
  const deletions = deps?.deletions ?? deletionsNow();
  const screenSearch = deps?.screenSearch ?? searchScreenWordsForPhone;
  const visibility = deps?.visibility ?? (await readHiddenSubjectsNow());
  if (options.tier === "fast") {
    const turns = searchLifeTurns(
      query,
      limit,
      deletions,
      visibility,
      deps?.readThreadRows
    );
    const [names, screen] = await Promise.all([
      searchNames(query, limit, visibility, deps?.nameSearch),
      searchScreenHits(query, limit, deletions, false, screenSearch),
    ]);
    const notices = [...(names.notices ?? []), ...(screen.notices ?? [])];
    return {
      hits: [...names.hits, ...turns, ...screen.hits],
      ...(notices.length > 0 ? { notices } : {}),
      tier: "fast",
    };
  }
  const [deep, semanticScreen] = await Promise.all([
    searchTranscripts(
      query,
      limit,
      deps?.voiceSearch ?? searchVoice,
      deletions,
      visibility
    ),
    searchScreenHits(query, limit, deletions, true, screenSearch),
  ]);
  const notices = [...(deep.notices ?? []), ...(semanticScreen.notices ?? [])];
  return {
    hits: [...deep.hits, ...semanticScreen.hits],
    ...(notices.length > 0 ? { notices } : {}),
    tier: "deep",
  };
}
