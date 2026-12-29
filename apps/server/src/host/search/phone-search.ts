import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import {
  isGoneOf,
  undeletedThreadEntriesOf,
} from "../../agent-service-reads/thread-reads";
import type { ThreadEntryRow } from "../../agent-service-reads/thread-reads";
import { deletionsNow } from "../../memory/corrections/corrections";
import type { Deletions } from "../../memory/corrections/deletions";
import { isSourceHidden } from "../../memory/corrections/hidden-sources";
import type { People } from "../../memory/people/read-people";
import {
  hasAnyHidden,
  readHiddenSubjectsNow,
} from "../../memory/reads/hidden-visibility";
import type { HiddenVisibilityNow } from "../../memory/reads/hidden-visibility";
import type { PhoneMemoryKind } from "../../memory/reads/phone-memory-hits";
import {
  clipFlat,
  excerptOf,
  searchScreenWordsForPhone,
  shownVoiceHitsOf,
  supportsVoiceQuery,
  startsWords,
} from "../../memory/search/search";
import { searchVoice } from "../../voice-server/voice-server-search";
import {
  phoneMemoryInWorker,
  phoneNamesInWorker,
  phoneRespellingInWorker,
} from "./search-in-worker";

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
  /** What a mail or a note is one of (its thread, its versions): two hits of one group are one result. */
  group?: string;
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

export type PhoneSearchReply = {
  hits: PhoneSearchHit[];
  notices?: string[];
  /** The query as his memory spells it, when it holds no such words: what a kind without them was looked through for. */
  spelled?: string;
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

export type PhoneSearchVisibility = Pick<
  HiddenVisibilityNow,
  "hidden" | "isMatterIdHidden" | "isPersonHidden" | "isRefHidden"
> & { people?: Pick<People, "resolve"> };

export interface PhoneSearchDeps {
  deletions?: Deletions;
  memorySearch?: typeof phoneMemoryInWorker;
  nameSearch?: typeof phoneNamesInWorker;
  readThreadRows?: () => SearchableThreadRow[];
  respell?: typeof phoneRespellingInWorker;
  screenSearch?: typeof searchScreenWordsForPhone;
  visibility?: PhoneSearchVisibility;
  ownerApp?: boolean;
  voiceSearch?: typeof searchVoice;
}

const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 30;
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
      snippet: excerptOf(answered || asked, query, 160),
      title: clipFlat(asked || answered, 80),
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
  isExact: boolean,
  deps?: PhoneSearchDeps
): Promise<{ hits: PhoneSearchHit[]; notices?: string[] }> {
  if (isSourceHidden("voice")) {
    return { hits: [], notices: ["Voice transcripts are hidden in Privacy."] };
  }
  try {
    const raw = await (deps?.voiceSearch ?? searchVoice)(query, {}, limit);
    const visibility = deps?.visibility ?? (await readHiddenSubjectsNow());
    const deletions = deps?.deletions ?? deletionsNow();
    if (isSourceHidden("voice")) return { hits: [] };
    const holds = isExact ? startsWords(query) : () => true;
    const visible = shownVoiceHitsOf(raw, deletions).filter(
      (h) =>
        (deps?.ownerApp === true
          ? holds(h.text) ||
            (isExact && h.exact === true && h.text.includes("[secret removed]"))
          : holds(h.text) && supportsVoiceQuery(query, h.text)) &&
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
        snippet: clipFlat(h.text, 160),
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
        snippet: clipFlat(h.snippet, 160),
        title: clipFlat(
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

/** His matters and projects by name; a log that can't be read costs these alone. */
async function searchNames(
  query: string,
  limit: number,
  nameSearch: typeof phoneNamesInWorker
): Promise<Section> {
  try {
    return { hits: await nameSearch(query, limit) };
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
      hits: found.hits,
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

/** None while the memory's index can't be read: his words are looked for as he typed them. */
const respellingOf = async (
  query: string,
  respell: typeof phoneRespellingInWorker
): Promise<string | undefined> => {
  try {
    return await respell(query);
  } catch {
    return undefined;
  }
};

/** What `look` finds for his words as typed and, in each kind that holds none, for them as his memory spells them. */
async function lookSpelled(
  look: (words: string) => Promise<Section>,
  query: string,
  respelling: Promise<string | undefined>
): Promise<Section> {
  const [typed, spelled] = await Promise.all([look(query), respelling]);
  if (spelled === undefined) {
    return typed;
  }
  const kinds = new Set(typed.hits.map((h) => h.kind));
  const meant = await look(spelled);
  return {
    hits: [...typed.hits, ...meant.hits.filter((h) => !kinds.has(h.kind))],
    notices: [...(typed.notices ?? []), ...(meant.notices ?? [])],
  };
}

/** Structured tiered search for the owner's phone (`PhoneSearchTier`). */
export async function searchPhone(
  options: PhoneSearchOptions,
  deps?: PhoneSearchDeps
): Promise<PhoneSearchReply> {
  const { tier } = options;
  const query = options.query.trim();
  const limit = Math.min(
    Math.max(options.limit ?? DEFAULT_LIMIT, 1),
    MAX_LIMIT
  );
  if (!query) {
    return { hits: [], tier };
  }
  const respelling = respellingOf(
    query,
    deps?.respell ?? phoneRespellingInWorker
  );
  const replyOf = async (sections: Section[]): Promise<PhoneSearchReply> => {
    const spelled = await respelling;
    const notices = [...new Set(sections.flatMap((s) => s.notices ?? []))];
    return {
      hits: sections
        .flatMap((x) => x.hits)
        .filter((h, i, all) => all.findIndex(({ id }) => id === h.id) === i),
      ...(notices.length > 0 ? { notices } : {}),
      ...(spelled === undefined ? {} : { spelled }),
      tier,
    };
  };
  const memorySearch = deps?.memorySearch ?? phoneMemoryInWorker;
  if (tier === "meaning") {
    // By meaning, only the words he meant have one.
    const meant = (await respelling) ?? query;
    return await replyOf([
      await searchMemory(meant, limit, true, memorySearch),
    ]);
  }
  if (tier === "memory") {
    return await replyOf([
      await lookSpelled(
        (words) => searchMemory(words, limit, false, memorySearch),
        query,
        respelling
      ),
    ]);
  }
  const deletions = deps?.deletions ?? deletionsNow();
  const screenSearch = deps?.screenSearch ?? searchScreenWordsForPhone;
  if (tier === "fast") {
    const visibility = deps?.visibility ?? (await readHiddenSubjectsNow());
    const looks: ((words: string) => Promise<Section>)[] = [
      (words) =>
        searchNames(words, limit, deps?.nameSearch ?? phoneNamesInWorker),
      (words) =>
        Promise.resolve({
          hits: searchLifeTurns(
            words,
            limit,
            deletions,
            visibility,
            deps?.readThreadRows
          ),
        }),
      (words) => searchScreenHits(words, limit, deletions, false, screenSearch),
    ];
    return await replyOf(
      await Promise.all(
        looks.map((look) => lookSpelled(look, query, respelling))
      )
    );
  }
  const meant = (await respelling) ?? query;
  const transcripts = (words: string, isExact: boolean) =>
    searchTranscripts(words, limit, isExact, deps);
  return await replyOf(
    await Promise.all([
      // What was said just as he typed it comes first: the voice server's own ranking mixes words and meaning.
      ...(meant === query ? [] : [transcripts(query, true)]),
      transcripts(meant, false),
      searchScreenHits(meant, limit, deletions, true, screenSearch),
    ])
  );
}
