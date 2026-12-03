import { z } from "zod";
import { clock, DAY } from "../core/clock";
import { type Engine, SourceName } from "../core/names";
import type { AttentionMatter } from "../records/attention";
import { sourceRefOf } from "./deletions";
import {
  attentionPolicyHash,
  attentionRulesNow,
  type InstructionSubject,
} from "./instructions";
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
  m.state === "open" || m.state === "offered" || m.state === "probably_done";

/**
 * The matters one call sees, most relevant first, at most `MAX_MATTERS_PER_CALL`: those whose sources or steps the
 * items cite or whose unit they come from (`touched`), then those sharing a person with them, then those with a
 * due `nextCheck`. A closed one only when the items touch it within `REOPEN_WINDOW_MS` of its closing. Any other
 * matter stays in reach through the observer's `matter` read. `screened` is what the filter's bypass weighs: the
 * ones the items touch, never one merely due.
 */
export function relevantMattersOf(
  items: readonly AttentionBatchItem[],
  all: readonly AttentionMatter[],
  now: Date
): { matters: AttentionMatter[]; screened: AttentionMatter[] } {
  const nowMs = now.getTime();
  const touches = touchOf(items);
  const ranked = all.flatMap((m) => {
    const touch = touches(m);
    if (!isActive(m)) {
      const isRecent = nowMs - Date.parse(m.closedAt ?? m.at) <= REOPEN_WINDOW_MS;
      return touch && isRecent ? [{ m, rank: touch === "ref" ? 0 : 1 }] : [];
    }
    if (touch) {
      return [{ m, rank: touch === "ref" ? 0 : 1 }];
    }
    return m.nextCheck !== null && Date.parse(m.nextCheck) <= nowMs
      ? [{ m, rank: 2 }]
      : [];
  });
  const kept = ranked
    .toSorted((a, b) => a.rank - b.rank || b.m.at.localeCompare(a.m.at))
    .slice(0, MAX_MATTERS_PER_CALL);
  return {
    matters: kept.map((x) => x.m),
    screened: kept.filter((x) => x.rank < 2).map((x) => x.m),
  };
}

export type BypassResult =
  | { bypass: false }
  | {
      bypass: true;
      reason: "next_check_due" | "open_matter_match" | "policy_changed";
    };

/**
 * Pure deterministic bypass before calling Stage 1: skips the classifier straight to Stage 2
 * when any item matches an open matter's source refs, steps, or folded people, or when an open
 * matter has a due `nextCheck` or a stale scoped `policyHash` within the 14-day lookback window.
 */
export function shouldBypassFilter(
  items: readonly AttentionBatchItem[],
  openMatters: readonly AttentionMatter[],
  opts: {
    now: Date;
    policyHashFor: (m: AttentionMatter) => string;
    refOf?: (ref: string) => string;
  }
): BypassResult {
  const active = openMatters.filter(
    (m) => m.state === "open" || m.state === "offered"
  );
  if (active.length === 0) {
    return { bypass: false };
  }
  const nowMs = opts.now.getTime();
  const touches = touchOf(items, opts.refOf);

  for (const m of active) {
    if (touches(m)) {
      return { bypass: true, reason: "open_matter_match" };
    }
    if (m.nextCheck !== null && Date.parse(m.nextCheck) <= nowMs) {
      return { bypass: true, reason: "next_check_due" };
    }
    if (isPolicyStale(m, opts.now, opts.policyHashFor)) {
      return { bypass: true, reason: "policy_changed" };
    }
  }
  return { bypass: false };
}

const FilterReply = z.object({ review: z.boolean() }).strict();

export type FilterAsk = (input: unknown) => Promise<unknown>;

export interface FilterResult {
  bypassed?: "next_check_due" | "open_matter_match" | "policy_changed";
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
  const policyHashFor = (m: AttentionMatter) =>
    attentionPolicyHash(subjectOfMatter(m), rules);
  const bypassed = shouldBypassFilter(items, openMatters, {
    now,
    policyHashFor,
    refOf: opts.refOf,
  });
  if (bypassed.bypass) {
    return { bypassed: bypassed.reason, review: true };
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
    openMatters: openMatters
      .filter((m) => m.state === "open" || m.state === "offered")
      .map((m) => ({ id: m.id, matterKey: m.matterKey, title: m.title })),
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
