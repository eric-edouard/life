import { z } from "zod";
import { clock, DAY } from "../core/clock";
import { type Engine, SourceName } from "../core/names";
import type { AttentionMatter } from "../records/attention";
import { sourceRefOf } from "./deletions";
import { attentionRulesNow, type InstructionSubject } from "./instructions";
import { begin, readsOf } from "./run";

// Stage 1 cross-platform Attention Filter (replaces macOS-only life-foundation-model
// and single-sitting arrival-confirm): deterministic open-matter/policy bypass first,
// then a fail-open JSON classifier over `begin`/`run.ask`/`readsOf` on the cheap tier.

export const ATTENTION_FILTER_PROMPT = "memory-attention-filter.v1";

/** Maximum lookback window (in days) for re-evaluating matters on a policyHash change. */
export const POLICY_LOOKBACK_DAYS = 14;

/** One new or changed record entering Stage 1 / Stage 2. */
export interface AttentionBatchItem {
  at: string;
  channel: string;
  people: string[];
  /** Canonical ref (`msg:<source>|<id>`, voice turn `job:turn@at`, payment id, or to-do key). */
  sourceRef: string;
  text: string;
  unitId?: string;
}

/** Shared subject builder for per-matter scoped policy hashing (`instructionsOn`). */
export const subjectOfMatter = (m: AttentionMatter): InstructionSubject => ({
  channels: [
    ...new Set(m.sources.flatMap((s) => (s.channel ? [s.channel] : []))),
  ],
  matter: m.id,
  people: m.people,
  projects: m.projects,
});

/**
 * Shared 14-day bounded policy staleness check used by both Stage 1 bypass and the nightly sweep:
 * returns true iff `m` is open/offered, was updated within `POLICY_LOOKBACK_DAYS` of `now`,
 * and its scoped `policyHash` differs from `policyHashFor(m)`.
 */
export function isPolicyStale(
  m: AttentionMatter,
  now: Date,
  policyHashFor: (m: AttentionMatter) => string
): boolean {
  if (m.state !== "open" && m.state !== "offered") {
    return false;
  }
  const ageMs = now.getTime() - Date.parse(m.at);
  if (ageMs > POLICY_LOOKBACK_DAYS * DAY) {
    return false;
  }
  return m.policyHash !== policyHashFor(m);
}

/**
 * How a batch touches a matter: `ref` when the matter's sources or steps cite an item or its unit, `person` when
 * they share someone (people folded through `refOf`), else undefined. The one test of "the items touch this matter".
 */
export function touchOf(
  items: readonly AttentionBatchItem[],
  refOf: (ref: string) => string = (r) => r
): (m: AttentionMatter) => "person" | "ref" | undefined {
  const refs = new Set(
    items.flatMap((i) => [
      i.sourceRef,
      sourceRefOf(i.channel, i.sourceRef),
      ...(i.unitId ? [i.unitId] : []),
    ])
  );
  const people = new Set(items.flatMap((i) => i.people.map(refOf)));
  return (m) => {
    if (
      m.sources.some((s) => refs.has(s.sourceRef)) ||
      m.steps.some((s) => refs.has(s.ref))
    ) {
      return "ref";
    }
    return m.people.some((p) => people.has(refOf(p))) ? "person" : undefined;
  };
}

/** Matters one call sees at most: the safety net, not the rule (the owner's choice of 3 Dec 2026). */
export const MAX_MATTERS_PER_CALL = 60;
/** How long after closing a matter an item touching it may still reopen it. */
const REOPEN_WINDOW_MS = 30 * DAY;

const isActive = (m: AttentionMatter) =>
  m.state === "open" ||
  m.state === "offered" ||
  m.state === "ending_unconfirmed";

/** A word worth matching between items and a matter: four letters or digits and more, any script. */
const WORD = /[\p{L}\p{N}]{4,}/gu;
const wordsOf = (text: string) => new Set(text.toLowerCase().match(WORD));

/** Words a marked matter must share with the items when it shares no person with them. */
const MARKED_WORDS = 2;

/**
 * The matters one call sees, most relevant first, at most `MAX_MATTERS_PER_CALL`: those whose sources or steps the
 * items cite or whose unit they come from, then those sharing a person with them and a word of their title, goal or
 * key with the items' text (most shared words first). A closed one only when the items touch it within
 * `REOPEN_WINDOW_MS` of its closing, or whatever its age when he marked it (`feedback`): one he marked also by
 * `MARKED_WORDS` shared words alone. A matter sharing only a person, or merely due (the sweep's to look at), stays
 * in reach through the open index and the observer's `matter` read.
 */
export function relevantMattersOf(
  items: readonly AttentionBatchItem[],
  all: readonly AttentionMatter[],
  now: Date
): AttentionMatter[] {
  const nowMs = now.getTime();
  const touches = touchOf(items);
  const itemWords = wordsOf(items.map((i) => i.text).join(" "));
  const sharedWordsOf = (m: AttentionMatter) =>
    [...wordsOf(`${m.title} ${m.goal} ${m.matterKey}`)].filter((w) =>
      itemWords.has(w)
    ).length;
  const ranked = all.flatMap((m) => {
    const touch = touches(m);
    // A matter he marked useful or not stays in reach once closed, and by its words alone (an invoice from another
    // sender): similar new items are judged by it (Nod keeps matters with feedback in its 30).
    const isMarked = m.feedback !== null;
    const isShown =
      isActive(m) ||
      isMarked ||
      nowMs - Date.parse(m.closedAt ?? m.at) <= REOPEN_WINDOW_MS;
    if (!(isShown && (touch || isMarked))) {
      return [];
    }
    if (touch === "ref") {
      return [{ m, shared: Number.POSITIVE_INFINITY }];
    }
    const shared = sharedWordsOf(m);
    return shared >= (touch ? 1 : MARKED_WORDS) ? [{ m, shared }] : [];
  });
  return ranked
    .toSorted((a, b) => b.shared - a.shared || b.m.at.localeCompare(a.m.at))
    .slice(0, MAX_MATTERS_PER_CALL)
    .map((x) => x.m);
}

/**
 * Pure deterministic bypass before calling Stage 1: skips the classifier straight to Stage 2 when the items touch an
 * open matter (`touchOf`). A matter merely due or under changed rules elsewhere never skips it: the sweep inspects
 * those, and an item seen under other rules is screened again on arrival.
 */
export function shouldBypassFilter(
  items: readonly AttentionBatchItem[],
  openMatters: readonly AttentionMatter[],
  refOf?: (ref: string) => string
): boolean {
  const touches = touchOf(items, refOf);
  return openMatters.some(
    (m) =>
      (m.state === "open" || m.state === "offered") && touches(m) !== undefined
  );
}

/** Open matters indexed at most, newest first: enough to know a reply to one when it lands. */
const MAX_OPEN_INDEX = 200;

/**
 * The index of open matters both stages see beside the batch: id, key and title only, newest first, at most
 * `MAX_OPEN_INDEX`. How a receipt or a reply reaches a matter it doesn't cite or share a person with.
 */
export const openIndexOf = (matters: readonly AttentionMatter[]) =>
  matters
    .filter((m) => m.state === "open" || m.state === "offered")
    .toSorted((a, b) => b.at.localeCompare(a.at))
    .slice(0, MAX_OPEN_INDEX)
    .map((m) => ({ id: m.id, matterKey: m.matterKey, title: m.title }));

const FilterReply = z.object({ review: z.boolean() }).strict();

export type FilterAsk = (input: unknown) => Promise<unknown>;

export interface FilterResult {
  bypassed?: true;
  failedOpen?: boolean;
  review: boolean;
}

/** Maps an item channel string to a known `SourceName` (or `"memory"` fallback) for `readsOf`. */
export const sourceOfChannel = (channel: string): SourceName | "memory" =>
  SourceName.safeParse(channel).data ?? "memory";

/**
 * Runs Stage 1 Attention Filter over `items`: checks deterministic bypass first,
 * then asks the light/cheap model (`fast` tier on OpenRouter cheap hosts).
 * Strictly fail-open: any parse error or model failure returns `{ review: true, failedOpen: true }`.
 */
export async function filterAttentionBatch(
  items: readonly AttentionBatchItem[],
  openMatters: readonly AttentionMatter[],
  opts: {
    ask?: FilterAsk;
    engine?: Engine;
    now?: Date;
    refOf?: (ref: string) => string;
  } = {}
): Promise<FilterResult> {
  if (items.length === 0) {
    return { review: false };
  }
  const now = opts.now ?? clock();
  const rules = attentionRulesNow(now);
  if (shouldBypassFilter(items, openMatters, opts.refOf)) {
    return { bypassed: true, review: true };
  }
  const input = {
    items: items.map((i) => ({
      at: i.at,
      channel: i.channel,
      people: i.people,
      sourceRef: i.sourceRef,
      text: i.text,
    })),
    now: now.toISOString(),
    openMatters: openIndexOf(openMatters),
    rules: rules.map((r) => ({
      effect: r.effect,
      scope: r.scope,
      text: r.text,
    })),
  };
  try {
    let raw: unknown;
    if (opts.ask) {
      raw = await opts.ask(input);
    } else {
      const step = await begin(
        "attention-filter",
        "fast",
        { items: items.length },
        opts.engine
      );
      try {
        raw = await step.ask({
          dir: step.dir,
          input,
          prompt: ATTENTION_FILTER_PROMPT,
          reads: readsOf(
            items.map((i) => ({
              source: sourceOfChannel(i.channel),
              unit: i.unitId ?? i.sourceRef,
            }))
          ),
        });
        step.end({ ok: 1 });
      } catch (e) {
        step.end({ ok: 0 });
        throw e;
      }
    }
    const parsed = FilterReply.safeParse(raw);
    if (!parsed.success) {
      return { failedOpen: true, review: true };
    }
    return { review: parsed.data.review };
  } catch {
    return { failedOpen: true, review: true };
  }
}
