import { type Embedder, embedAll, similarityOf } from "../../core/embedder";
import {
  type MatterNow,
  matterKeyOf,
  titleOfMatter,
} from "../../records/matter-event";
import type { Matter } from "../../records/matter-version";
import { sourceRefOf } from "../deletions";
import { embedderNow } from "../vectors";
import { isClosingMatter, isOpenMatter } from "./matter-events";
import { isWatched } from "./matter-state";

/** One new or changed record entering Stage 1 / Stage 2. */
export interface MatterBatchItem {
  at: string;
  channel: string;
  chat?: string;
  matterKey?: string;
  people: string[];
  /** Canonical ref (`msg:<source>|<id>`, voice turn `job:turn@at`, payment id, or to-do key). */
  sourceRef: string;
  text: string;
  unitId?: string;
}

/** A bounded index beside the full matters. Older active matters compete on the same evidence as new ones. */
export const CANDIDATE_LIMIT = 60;
const WORD = /[\p{L}\p{N}]+/gu;
const wordsOf = (s: string) => new Set(s.toLowerCase().match(WORD));
const passages = new WeakMap<Embedder, Map<string, number[]>>();

export async function readMatterCandidates(
  items: readonly MatterBatchItem[],
  matters: readonly Matter[],
  embedder = embedderNow()
) {
  const active = matters.filter(isWatched);
  const query = items.map((i) => i.text).join("\n");
  const touches = touchOf(items);
  const words = wordsOf(query);
  const texts = active.map((m) => [m.title, m.goal, m.matterKey].join(" "));
  let vectors: ReadonlyMap<string, number[]> | undefined;
  let vector: number[] | undefined;
  if (embedder && query && active.length) {
    try {
      const cache = passages.get(embedder) ?? new Map<string, number[]>();
      const current = new Map(
        texts
          .map((t) => [t, cache.get(t)] as const)
          .filter((pair): pair is readonly [string, number[]] => !!pair[1])
      );
      const missing = [...new Set(texts.filter((t) => !current.has(t)))];
      const [queries, added] = await Promise.all([
        embedder.embed([query], "query"),
        embedAll(embedder, missing),
      ]);
      missing.forEach((text, i) => {
        if (added[i]) {
          current.set(text, added[i]);
        }
      });
      passages.set(embedder, current);
      vectors = current;
      [vector] = queries;
    } catch {
      // Voice is offline: identity, people and words still rank the whole active set.
    }
  }
  const ranked = active.map((m, i) => {
    const text = texts[i] ?? "";
    const candidate = vectors?.get(text);
    const shared = [...wordsOf(text)].filter((w) => words.has(w)).length;
    const touch = touches(m);
    return {
      identity: touch === "ref",
      m,
      person: touch === "person",
      score: vector && candidate ? similarityOf(vector, candidate) : shared,
      shared,
    };
  });
  // Keep a bounded shortlist: an archive with many active matters still takes one linear pass.
  const best: typeof ranked = [];
  const compare = (a: (typeof ranked)[number], b: (typeof ranked)[number]) =>
    Number(b.identity) - Number(a.identity) ||
    Number(b.person) - Number(a.person) ||
    b.score - a.score ||
    b.shared - a.shared ||
    a.m.id.localeCompare(b.m.id);
  for (const row of ranked) {
    const index = best.findIndex((other) => compare(row, other) < 0);
    if (index >= 0) {
      best.splice(index, 0, row);
    } else if (best.length < CANDIDATE_LIMIT) {
      best.push(row);
    }
    if (best.length > CANDIDATE_LIMIT) {
      best.pop();
    }
  }
  return best.map(({ m }) => m);
}

/** A compact view of the ranked candidates beside the batch. */
export const openIndexOf = (matters: readonly Matter[]) =>
  matters
    .filter(isWatched)
    .slice(0, CANDIDATE_LIMIT)
    .map((m) => ({
      id: m.id,
      matterKey: m.matterKey,
      title: m.title,
    }));

/** A compact view of indexed open/closing matters beside a batch (`MatterNow`). */
export const openIndexOfMatters = (matters: readonly MatterNow[]) =>
  matters
    .filter((m) => isOpenMatter(m) || isClosingMatter(m))
    .slice(0, CANDIDATE_LIMIT)
    .map((m) => ({
      id: m.id,
      matterKey: matterKeyOf(m),
      title: titleOfMatter(m),
    }));

export function candidatesForLook(
  items: readonly MatterBatchItem[],
  matters: readonly Matter[],
  lookup: readonly Matter[]
) {
  return readMatterCandidates(
    items.length
      ? items
      : matters.map((m) => ({
          at: m.at,
          channel: "memory",
          matterKey: m.matterKey,
          people: m.people,
          sourceRef: m.primarySource ?? m.id,
          text: m.goal,
        })),
    lookup
  );
}

/**
 * What one run may act on by id: the matters shown in full, then every other open matter, listed in `openIndex`
 * (the shown ones lead, never listed twice).
 */
export function inReachOf(
  matters: readonly Matter[],
  lookup: readonly Matter[]
) {
  const byId = new Map(matters.map((m) => [m.id, m]));
  const openIndex = openIndexOf(lookup).filter((x) => !byId.has(x.id));
  const indexed = new Set(openIndex.map((x) => x.id));
  for (const m of lookup.filter((x) => indexed.has(x.id))) {
    byId.set(m.id, m);
  }
  return { byId, openIndex };
}

/**
 * How a batch touches a matter: `ref` when the matter's sources or steps cite an item or its unit, `person` when
 * they share someone (people folded through `refOf`), else undefined. The one test of "the items touch this matter".
 */
export function touchOf(
  items: readonly MatterBatchItem[],
  refOf: (ref: string) => string = (r) => r
): (m: Matter) => "person" | "ref" | undefined {
  const refs = new Set(
    items.flatMap((i) => [
      i.sourceRef,
      i.matterKey,
      sourceRefOf(i.channel, i.sourceRef),
      ...(i.unitId ? [i.unitId] : []),
    ])
  );
  const itemWords = items.map((i) => new Set(i.text.toLowerCase().match(WORD)));
  const people = new Set(items.flatMap((i) => i.people.map((p) => refOf(p))));
  return (m) => {
    const keyWords = m.matterKey.toLowerCase().match(WORD) ?? [];
    if (
      (keyWords.length >= 2 &&
        itemWords.some((words) => keyWords.every((w) => words.has(w)))) ||
      refs.has(m.matterKey) ||
      (!!m.primarySource && refs.has(m.primarySource)) ||
      m.sources.some((s) => refs.has(s.sourceRef)) ||
      m.steps.some((s) => refs.has(s.ref))
    ) {
      return "ref";
    }
    return m.people.some((p) => people.has(refOf(p))) ? "person" : undefined;
  };
}
