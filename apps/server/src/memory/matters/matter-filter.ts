import { z } from "zod";
import { clock, DAY } from "../../core/clock";
import { type Engine, SourceName } from "../../core/names";
import { type MatterNow, sourcesOfMatter } from "../../records/matter-event";
import type { Matter, MatterUpsert } from "../../records/matter-version";
import type { Unit } from "../../records/unit";
import { type InstructionSubject, matterRulesNow } from "../instructions";
import { readUnitsOf } from "../memory-files";
import { begin, readsOf } from "../run";
import { localDate } from "../zones";
import {
  type MatterBatchItem,
  openIndexOf,
  readMatterCandidates,
  touchOf,
} from "./matter-candidates";
import { isWatched } from "./matter-state";

// Stage 1 cross-platform matter filter: deterministic open-matter/policy bypass first,
// then a fail-open JSON classifier over `begin`/`run.ask`/`readsOf` on the cheap tier.

export const MATTER_FILTER_PROMPT = "memory-matter-filter.v1";

/** Maximum lookback window (in days) for re-evaluating matters on a policyHash change. */
export const POLICY_LOOKBACK_DAYS = 14;

export type { MatterBatchItem } from "./matter-candidates";

const buildSubject = (
  m: { id: string; people: string[]; projects: string[] },
  sources: readonly { channel?: string }[],
  triggers: readonly { chat?: string; from_me?: boolean }[] | undefined
): InstructionSubject => ({
  channels: [
    ...new Set([
      ...sources.flatMap((s) => (s.channel ? [s.channel] : [])),
      ...(triggers?.flatMap((e) => (e.from_me && e.chat ? [e.chat] : [])) ??
        []),
    ]),
  ],
  matter: m.id,
  people: m.people,
  projects: m.projects,
});

/** Shared subject builder for per-matter scoped policy hashing (`instructionsOn`). */
export const subjectOfMatter = (
  m: Pick<MatterUpsert, "sources" | "wait" | "people" | "projects"> & {
    id: string;
  }
): InstructionSubject => buildSubject(m, m.sources, m.wait?.events);

/** Shared subject builder for `MatterNow` (`instructionsOn`): id, people, projects, and channels from sources and watch. */
export const matterSubjectOf = (
  m: Pick<
    MatterNow,
    "id" | "people" | "primary" | "projects" | "sources" | "watch"
  >
): InstructionSubject => buildSubject(m, sourcesOfMatter(m), m.watch?.triggers);

interface SourceWithRef {
  at: string;
  channel?: string;
  ref: string;
}

function chatOfSources(
  matterPeople: readonly string[],
  sources: readonly SourceWithRef[],
  units: readonly Unit[],
  refOf: (ref: string) => string
) {
  // The newest by time, never by list order: a re-offer's new source may sit anywhere in the list.
  const newest = sources.reduce<SourceWithRef | undefined>(
    (best, s) => (!best || Date.parse(s.at) > Date.parse(best.at) ? s : best),
    undefined
  );
  if (!newest) {
    return;
  }
  const raw = newest.ref.startsWith("msg:") ? newest.ref.slice(4) : newest.ref;
  const bar = raw.indexOf("|");
  const id = bar >= 0 ? raw.slice(bar + 1) : raw;
  const channel = newest.channel ?? (bar >= 0 ? raw.slice(0, bar) : undefined);
  const source = channel ? SourceName.safeParse(channel).data : undefined;
  const people = new Set(matterPeople.map((p) => refOf(p)));
  const unit = source
    ? (units.find(
        (u) =>
          u.source === source && (u.refs.includes(id) || u.refs.includes(raw))
      ) ??
      units.find(
        (u) =>
          u.source === source && u.people.some((up) => people.has(refOf(up)))
      ))
    : undefined;
  return { chat: unit?.key ?? "", id, people, source };
}

function readChatsOfSources(
  items: readonly {
    id: string;
    people: readonly string[];
    sources: readonly SourceWithRef[];
  }[],
  refOf: (ref: string) => string
) {
  const days = items.flatMap((m) =>
    m.sources.length > 0
      ? [
          localDate(
            m.sources
              .map((s) => s.at)
              .toSorted()
              .at(-1) ?? ""
          ),
        ]
      : []
  );
  const units = readUnitsOf([...new Set(days)]);
  return new Map(
    items.flatMap((m) => {
      const chat = chatOfSources(m.people, m.sources, units, refOf)?.chat;
      return chat ? [[m.id, [chat]] as const] : [];
    })
  );
}

/**
 * Matter `m`'s newest source and the chat it came in: its unit among `units` (by its message id, else a unit of its
 * source with one of its people, `refOf` folding them), `chat` that unit's key, `""` for none. Pure.
 */
export function matterChatOf(
  m: Pick<Matter, "people" | "sources">,
  units: readonly Unit[],
  refOf: (ref: string) => string
) {
  return chatOfSources(
    m.people,
    m.sources.map((s) => ({
      at: s.at,
      channel: s.channel,
      ref: s.sourceRef,
    })),
    units,
    refOf
  );
}

/** Each of `matters`' chat keys (`matterChatOf`), from the units of its newest source's day: none when no unit holds it. */
export function readMatterChatsOf(
  matters: readonly Pick<Matter, "id" | "people" | "sources">[],
  refOf: (ref: string) => string = (r) => r
) {
  return readChatsOfSources(
    matters.map((m) => ({
      id: m.id,
      people: m.people,
      sources: m.sources.map((s) => ({
        at: s.at,
        channel: s.channel,
        ref: s.sourceRef,
      })),
    })),
    refOf
  );
}

/** Current matter's newest source placed among an arrival's already-read units. */
export const matterChatOfNow = (
  m: Pick<MatterNow, "people" | "primary" | "sources">,
  units: readonly Unit[],
  refOf: (ref: string) => string
) => chatOfSources(m.people, sourcesOfMatter(m), units, refOf);

/** Each of `matters`' chat keys for `MatterNow` rows, from the units of each matter's newest source's day. */
export function readChatsOfMatters(
  matters: readonly Pick<MatterNow, "id" | "people" | "primary" | "sources">[],
  refOf: (ref: string) => string = (r) => r
) {
  return readChatsOfSources(
    matters.map((m) => ({
      id: m.id,
      people: m.people,
      sources: sourcesOfMatter(m),
    })),
    refOf
  );
}

/**
 * Shared 14-day bounded policy staleness check used by both Stage 1 bypass and the nightly sweep:
 * returns true iff `m` is open/offered, was updated within `POLICY_LOOKBACK_DAYS` of `now`,
 * and its scoped `policyHash` differs from `policyHashFor(m)`.
 */
export function isPolicyStale(
  m: Matter,
  now: Date,
  policyHashFor: (m: Matter) => string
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

/** Matters one call sees at most: the safety net, not the rule (the owner's choice of 3 Dec 2026). */
export const MAX_MATTERS_PER_CALL = 60;
/** How long after closing a matter an item touching it may still reopen it. */
const REOPEN_WINDOW_MS = 30 * DAY;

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
  items: readonly MatterBatchItem[],
  all: readonly Matter[],
  now: Date
): Matter[] {
  const nowMs = now.getTime();
  const touches = touchOf(items);
  const itemWords = wordsOf(items.map((i) => i.text).join(" "));
  const sharedWordsOf = (m: Matter) =>
    [...wordsOf(`${m.title} ${m.goal} ${m.matterKey}`)].filter((w) =>
      itemWords.has(w)
    ).length;
  const ranked = all.flatMap((m) => {
    const touch = touches(m);
    // A matter he marked useful or not stays in reach once closed, and by its words alone (an invoice from another
    // sender): similar new items are judged by it (Nod keeps matters with feedback in its 30).
    const isMarked = m.feedback !== null;
    const isShown =
      isWatched(m) ||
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
 * Pure deterministic bypass before calling Stage 1: skips the classifier straight to Stage 2 when the items touch a
 * watched matter (`isWatched`, `touchOf`). A matter merely due or under changed rules elsewhere never skips it: the sweep inspects
 * those, and an item seen under other rules is screened again on arrival.
 */
export function shouldBypassFilter(
  items: readonly MatterBatchItem[],
  openMatters: readonly Matter[],
  refOf?: (ref: string) => string
): boolean {
  const touches = touchOf(items, refOf);
  return openMatters.some((m) => isWatched(m) && touches(m) !== undefined);
}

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
 * Runs the stage 1 matter filter over `items`: checks deterministic bypass first,
 * then asks the light/cheap model (`fast` tier on OpenRouter cheap hosts).
 * Strictly fail-open: any parse error or model failure returns `{ review: true, failedOpen: true }`.
 */
export async function filterMatterBatch(
  items: readonly MatterBatchItem[],
  openMatters: readonly Matter[],
  opts: {
    ask?: FilterAsk;
    engine?: Engine;
    timeoutMs?: number;
    now?: Date;
    refOf?: (ref: string) => string;
  } = {}
): Promise<FilterResult> {
  if (items.length === 0) {
    return { review: false };
  }
  const now = opts.now ?? clock();
  const rules = matterRulesNow(now);
  if (shouldBypassFilter(items, openMatters, opts.refOf)) {
    return { bypassed: true, review: true };
  }
  const input = {
    items: items.map((i) => ({
      at: i.at,
      channel: i.channel,
      chat: i.chat,
      people: i.people,
      sourceRef: i.sourceRef,
      text: i.text,
    })),
    now: now.toISOString(),
    openMatters: openIndexOf(await readMatterCandidates(items, openMatters)),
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
        "matter-filter",
        "fast",
        { items: items.length },
        opts.engine
      );
      try {
        raw = await step.ask({
          dir: step.dir,
          input,
          prompt: MATTER_FILTER_PROMPT,
          reads: readsOf(
            items.map((i) => ({
              source: sourceOfChannel(i.channel),
              unit: i.unitId ?? i.sourceRef,
            }))
          ),
          timeoutMs: opts.timeoutMs,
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
  } catch (error) {
    if (
      opts.timeoutMs &&
      error instanceof Error &&
      error.name === "timed_out"
    ) {
      throw error;
    }
    return { failedOpen: true, review: true };
  }
}
