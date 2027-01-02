import type { Embedder } from "../../core/embedder";
import { embedAll, similarityOf } from "../../core/embedder";
import type { MatterNow } from "../../records/matter-event";
import {
  matterKeyOf,
  sourcesOfMatter,
  titleOfMatter,
} from "../../records/matter-event";
import { sourceRefOf } from "../corrections/deletions";
import { embedderNow } from "../search/vectors";
import { isEligibleForMatterReview } from "./matter-events";

/** One new or changed record entering Stage 1 / Stage 2. */
export interface MatterBatchItem {
  at: string;
  channel: string;
  chat?: string;
  chatState?: ChatState;
  /** Already screened lines from the same group, for context only. */
  earlierInGroup?: string[];
  matterKey?: string;
  people: string[];
  /** Canonical ref (`msg:<source>|<id>`, voice turn `job:turn@at`, payment id, or to-do key). */
  ref: string;
  /** Resolved ref of who wrote this message (omitted when written by the owner). */
  sender?: string;
  text: string;
  unitId?: string;
}

/** The units these items are of, each once: what a log line names of them (never a ref, which may hold a phone number). */
export const unitsOf = (items: readonly MatterBatchItem[]): string[] => [
  ...new Set(items.flatMap((i) => i.unitId ?? [])),
];

/** Local chat state exposed to the observer as context (not a code gate). */
export interface ChatState {
  archived?: true;
  muted?: true;
  silenced?: true;
}

/** A bounded index beside the full matters. Older active matters compete on the same evidence as new ones. */
export const CANDIDATE_LIMIT = 60;
const WORD = /[\p{L}\p{N}]+/gu;
const wordsOf = (s: string) => new Set(s.toLowerCase().match(WORD));
/** Partial-word & multilingual (e.g. Thai/CJK without spaces) overlap score between `query` and `candidate`. */
const partialMatchScoreOf = (query: string, candidate: string) => {
  const q = query.trim().toLowerCase();
  const c = candidate.toLowerCase();
  if (!(q && c)) {
    return 0;
  }
  const qWords = [...wordsOf(q)];
  let score = 0;
  for (const w of qWords) {
    if (w.length >= 2 && c.includes(w)) {
      score += 1;
    }
  }
  if (score === 0 && q.length >= 3 && c.includes(q)) {
    score = 1;
  }
  return score;
};
const passages = new WeakMap<Embedder, Map<string, number[]>>();

async function embedCandidates(
  embedder: Embedder | null | undefined,
  query: string,
  texts: readonly string[]
): Promise<{ vector?: number[]; vectors?: Map<string, number[]> }> {
  if (!(embedder && query && texts.length)) {
    return {};
  }
  try {
    const cache = passages.get(embedder) ?? new Map<string, number[]>();
    const current = new Map(
      texts
        .map((t) => [t, cache.get(t)] as const)
        .filter((pair): pair is readonly [string, number[]] => !!pair[1])
    );
    const missing = [...new Set(texts.filter((t) => !current.has(t)))];
    // A query past its short timeout ranks by words; the passages embedded meanwhile are still kept.
    const [queries, added] = await Promise.all([
      embedder.embed([query], "query").catch((): number[][] => []),
      embedAll(embedder, missing),
    ]);
    for (const [i, text] of missing.entries()) {
      if (added[i]) {
        current.set(text, added[i]);
      }
    }
    passages.set(embedder, current);
    return { vector: queries[0], vectors: current };
  } catch {
    return {};
  }
}

export async function readMatterCandidates(
  items: readonly MatterBatchItem[],
  matters: readonly MatterNow[],
  embedder = embedderNow()
) {
  const active = matters.filter(isEligibleForMatterReview);
  const query = items.map((i) => i.text).join("\n");
  const touches = touchOf(items);
  const words = wordsOf(query);
  const texts = active.map((m) =>
    [titleOfMatter(m), m.goal, matterKeyOf(m)].join(" ")
  );
  const { vector, vectors } = await embedCandidates(embedder, query, texts);
  const ranked = active.map((m, i) => {
    const text = texts[i] ?? "";
    const candidate = vectors ? vectors.get(text) : undefined;
    const shared =
      [...wordsOf(text)].filter((w) => words.has(w)).length +
      partialMatchScoreOf(query, text);
    const touch = touches(m);
    return {
      identity: touch === "ref",
      m,
      person: touch === "person",
      score: vector && candidate ? similarityOf(vector, candidate) : shared,
      shared,
    };
  });
  ranked.sort(
    (a, b) =>
      Number(b.identity) - Number(a.identity) ||
      Number(b.person) - Number(a.person) ||
      b.score - a.score ||
      b.shared - a.shared ||
      a.m.id.localeCompare(b.m.id)
  );
  return ranked.slice(0, CANDIDATE_LIMIT).map(({ m }) => m);
}

/** A compact view of indexed open/closing matters beside a batch (`MatterNow`). */
export const openIndexOfMatters = (matters: readonly MatterNow[]) =>
  matters
    .filter(isEligibleForMatterReview)
    .slice(0, CANDIDATE_LIMIT)
    .map((m) => ({
      id: m.id,
      matterKey: matterKeyOf(m),
      title: titleOfMatter(m),
    }));

export function candidatesForLook(
  items: readonly MatterBatchItem[],
  matters: readonly MatterNow[],
  lookup: readonly MatterNow[]
) {
  return readMatterCandidates(
    items.length
      ? items
      : matters.map((m) => ({
          at: m.lastEventAt,
          channel: "memory",
          matterKey: matterKeyOf(m),
          people: m.people,
          ref: m.primary.ref,
          text: m.goal,
        })),
    lookup
  );
}

/** What one run may act on by id: shown matters first, then every other active matter in `openIndex`. */
export function inReachOf(
  matters: readonly MatterNow[],
  lookup: readonly MatterNow[]
) {
  const byId = new Map(matters.map((m) => [m.id, m]));
  const openIndex = openIndexOfMatters(lookup).filter((x) => !byId.has(x.id));
  const indexed = new Set(openIndex.map((x) => x.id));
  for (const m of lookup.filter((x) => indexed.has(x.id))) {
    byId.set(m.id, m);
  }
  return { byId, openIndex };
}

/** An arrival touches by cited record/unit ref or matter-key words first, then by folded person; otherwise undefined. */
export function touchOf(
  items: readonly MatterBatchItem[],
  refOf: (ref: string) => string = (r) => r
): (m: MatterNow) => "person" | "ref" | undefined {
  const refs = new Set(
    items.flatMap((i) => [
      i.ref,
      i.matterKey,
      sourceRefOf(i.channel, i.ref),
      ...(typeof i.unitId === "string" && i.unitId !== "" ? [i.unitId] : []),
    ])
  );
  const itemWords = items.map((i) => new Set(i.text.toLowerCase().match(WORD)));
  const people = new Set(items.flatMap((i) => i.people.map((p) => refOf(p))));
  return (m) => {
    const key = matterKeyOf(m);
    const keyWords = key.toLowerCase().match(WORD) ?? [];
    if (
      (keyWords.length >= 2 &&
        itemWords.some((words) => keyWords.every((w) => words.has(w)))) ||
      refs.has(key) ||
      refs.has(m.primary.ref) ||
      sourcesOfMatter(m).some((s) => refs.has(s.ref)) ||
      m.steps.some((s) => s.refs.some((r) => refs.has(r.ref)))
    ) {
      return "ref";
    }
    return m.people.some((p) => people.has(refOf(p))) ? "person" : undefined;
  };
}

/**
 * Searches the full matter index (including closed and dismissed matters) by exact ID, partial words, and
 * multilingual substrings, returning the top ranked matches. Pure.
 */
export function searchMatterIndex(
  query: string,
  matters: readonly MatterNow[],
  limit = CANDIDATE_LIMIT
): MatterNow[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return matters.slice(0, limit);
  }
  const exact = matters.find((m) => m.id === trimmed);
  if (exact) {
    return [exact];
  }
  const qWords = wordsOf(trimmed);
  return matters
    .map((m) => {
      const hay = [
        titleOfMatter(m),
        m.goal,
        matterKeyOf(m),
        m.body ?? "",
        ...m.people,
        ...m.projects,
      ].join(" ");
      const whole = [...wordsOf(hay)].filter((w) => qWords.has(w)).length;
      const partial = partialMatchScoreOf(trimmed, hay);
      return { m, score: whole * 2 + partial };
    })
    .filter((x) => x.score > 0)
    .toSorted(
      (a, b) =>
        b.score - a.score || b.m.lastEventAt.localeCompare(a.m.lastEventAt)
    )
    .slice(0, limit)
    .map((x) => x.m);
}
