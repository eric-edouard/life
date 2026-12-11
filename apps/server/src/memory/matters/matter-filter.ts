import { z } from "zod";
import { clock, DAY } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { SourceName } from "../../core/source-name";
import type { MatterNow } from "../../records/matter-event";
import {
  matterKeyOf,
  sourcesOfMatter,
  titleOfMatter,
} from "../../records/matter-event";
import type { Unit } from "../../records/unit";
import type { InstructionSubject } from "../ledger/instructions";
import { matterRulesNow } from "../ledger/instructions";
import { begin, readsOf } from "../runs/run";
import { localDate } from "../time/zone-store";
import { readUnitDays } from "../units/read-units";
import type { MatterBatchItem } from "./matter-candidates";
import {
  openIndexOfMatters,
  readMatterCandidates,
  touchOf,
} from "./matter-candidates";
import { isActiveMatter, isOpenMatter } from "./matter-events";

// Stage 1 matter filter and subject/chat helpers directly over `MatterNow`.

export const MATTER_FILTER_PROMPT = "memory-matter-filter.v1";
/** Maximum lookback window (in days) for re-evaluating matters on a policyHash change. */
export const POLICY_LOOKBACK_DAYS = 14;
/** Matters one call sees at most: the safety net, not the rule (owner's choice of 3 Dec 2026). */
export const MAX_MATTERS_PER_CALL = 60;
const REOPEN_WINDOW_MS = 30 * DAY;
const WORD = /[\p{L}\p{N}]{4,}/gu;
const wordsOf = (text: string) => new Set(text.toLowerCase().match(WORD));
const MARKED_WORDS = 2;

/** Shared subject builder for `MatterNow` (`instructionsOn`): id, people, projects, and channels from sources and watch. */
export const matterSubjectOf = (
  m: Pick<
    MatterNow,
    "id" | "people" | "primary" | "projects" | "sources" | "watch"
  >
): InstructionSubject => ({
  channels: [
    ...new Set([
      ...sourcesOfMatter(m).flatMap((s) => (s.channel ? [s.channel] : [])),
      ...(m.watch?.triggers?.flatMap((e) =>
        e.from_me && e.chat ? [e.chat] : []
      ) ?? []),
    ]),
  ],
  matter: m.id,
  people: m.people,
  projects: m.projects,
});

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
  const items = matters.map((m) => ({
    id: m.id,
    people: m.people,
    sources: sourcesOfMatter(m),
  }));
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
  const units = readUnitDays([...new Set(days)]);
  return new Map(
    items.flatMap((m) => {
      const chat = chatOfSources(m.people, m.sources, units, refOf)?.chat;
      return chat ? [[m.id, [chat]] as const] : [];
    })
  );
}

/** Maps an item channel string to a known `SourceName` (or `"memory"` fallback) for `readsOf`. */
export const sourceOfChannel = (channel: string): SourceName | "memory" =>
  SourceName.safeParse(channel).data ?? "memory";

/** 14-day bounded policy staleness check: true iff `m` is open, updated within `POLICY_LOOKBACK_DAYS`, and `policyHash` differs. */
export function isPolicyStale(
  m: MatterNow,
  now: Date,
  policyHashFor: (m: MatterNow) => string
): boolean {
  if (!isOpenMatter(m)) {
    return false;
  }
  if (now.getTime() - Date.parse(m.lastEventAt) > POLICY_LOOKBACK_DAYS * DAY) {
    return false;
  }
  return m.policyHash !== policyHashFor(m);
}

/** The matters one call sees, most relevant first, at most `MAX_MATTERS_PER_CALL`. */
export function relevantMattersOf(
  items: readonly MatterBatchItem[],
  all: readonly MatterNow[],
  now: Date
): MatterNow[] {
  const nowMs = now.getTime();
  const touches = touchOf(items);
  const itemWords = wordsOf(items.map((i) => i.text).join(" "));
  const sharedWordsOf = (m: MatterNow) =>
    [...wordsOf(`${titleOfMatter(m)} ${m.goal} ${matterKeyOf(m)}`)].filter(
      (w) => itemWords.has(w)
    ).length;
  const ranked = all.flatMap((m) => {
    const touch = touches(m);
    const isMarked = m.feedback !== undefined && m.feedback !== null;
    const isShown =
      isActiveMatter(m) ||
      isMarked ||
      nowMs - Date.parse(m.closed?.at ?? m.lastEventAt) <= REOPEN_WINDOW_MS;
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
    .toSorted(
      (a, b) =>
        b.shared - a.shared || b.m.lastEventAt.localeCompare(a.m.lastEventAt)
    )
    .slice(0, MAX_MATTERS_PER_CALL)
    .map((x) => x.m);
}

/** Deterministic bypass: skips Stage 1 straight to Stage 2 when `items` touch any active (open or closing) matter (`held-matter-missed-on-arrival`). */
export function shouldBypassFilter(
  items: readonly MatterBatchItem[],
  openMatters: readonly MatterNow[],
  refOf?: (ref: string) => string
): boolean {
  const touches = touchOf(items, refOf);
  return openMatters.some((m) => isActiveMatter(m) && touches(m) !== undefined);
}

const FilterReply = z.object({ review: z.boolean() }).strict();
export type FilterAsk = (input: unknown) => Promise<unknown>;
export interface FilterResult {
  bypassed?: true;
  failedOpen?: boolean;
  review: boolean;
}

/** Stage 1 filter over `items`: deterministic bypass first, then `fast` model; strictly fail-open. */
export async function filterMatterBatch(
  items: readonly MatterBatchItem[],
  openMatters: readonly MatterNow[],
  opts: {
    ask?: FilterAsk;
    engine?: Engine;
    now?: Date;
    refOf?: (ref: string) => string;
    timeoutMs?: number;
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
      sourceRef: i.ref,
      text: i.text,
    })),
    now: now.toISOString(),
    openMatters: openIndexOfMatters(
      await readMatterCandidates(items, openMatters)
    ),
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
              unit: i.unitId ?? i.ref,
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
    return parsed.success
      ? { review: parsed.data.review }
      : { failedOpen: true, review: true };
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

/** How long a closed matter may still be reopened by new evidence: the arrival filter's window, and the sweep's. */
export { REOPEN_WINDOW_MS };
