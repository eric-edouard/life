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
import { isClosingMatter, isOpenMatter } from "./matter-events";

/** One new or changed record entering Stage 1 / Stage 2. */
export interface MatterBatchItem {
  at: string;
  channel: string;
  chat?: string;
  matterKey?: string;
  people: string[];
  /** Canonical ref (`msg:<source>|<id>`, voice turn `job:turn@at`, payment id, or to-do key). */
  ref: string;
  text: string;
  unitId?: string;
}

/** A bounded index beside the full matters. Older active matters compete on the same evidence as new ones. */
export const CANDIDATE_LIMIT = 60;
const WORD = /[\p{L}\p{N}]+/gu;
const wordsOf = (s: string) => new Set(s.toLowerCase().match(WORD));
const passages = new WeakMap<Embedder, Map<string, number[]>>();

/** Whether `m` is still active in screening (open or closing, never closed/merged). */
export const isActiveMatter = (
  m: Pick<MatterNow, "lifecycle" | "mergedInto">
) => isOpenMatter(m) || isClosingMatter(m);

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
  const active = matters.filter(isActiveMatter);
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
    .filter(isActiveMatter)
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

/**
 * How a batch touches a matter: `ref` when the matter's sources or steps cite an item or its unit, `person` when
 * they share someone (folded through `refOf`), else undefined.
 */
export function touchOf(
  items: readonly MatterBatchItem[],
  refOf: (ref: string) => string = (r) => r
): (m: MatterNow) => "person" | "ref" | undefined {
  const refs = new Set(
    items.flatMap((i) => [
      i.ref,
      i.matterKey,
      sourceRefOf(i.channel, i.ref),
      ...(i.unitId ? [i.unitId] : []),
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
