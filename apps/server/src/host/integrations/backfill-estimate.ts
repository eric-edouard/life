import { join } from "node:path";

import { cached } from "../../core/cached";
import { clock, daysBefore, iso, MIN } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { readJson } from "../../core/files";
import { listUsdOf } from "../../core/prices";
import { settings } from "../../core/settings";
import { weeksFrom } from "../../memory/runs/schedule";
import { OUT } from "../../memory/store/memory-paths";
import type { Window } from "../../memory/time/zone-time";
import { DAYS } from "../../memory/units/gather";
import { readySources } from "../../memory/units/sources";
import { providerStatusOf, readEngine } from "../../models/llm";
import type { Holding, HoldingNoun } from "../../sources/shared/contract";

// The backfill's estimate: what reading his history from a day would cost, before he picks that day (the setup's
// range). Pure: what each source holds comes in as its `holding` (`sources/shared/contract.ts`), the price from `core/prices.ts`.

/**
 * What one message costs to read through every step (its context included): the measured ~$1 per dense month of chats
 * (about 10,000 messages) on OpenRouter. An item of a noun the table doesn't know is estimated as one message.
 */
const MESSAGE_TOKENS = 600;

/**
 * Input tokens one item costs to read through the memory steps, by what the item is (`Holding.noun`).
 * ponytail: measured constants, recalibrate from real imports
 */
export const TOKENS_PER_ITEM: Record<HoldingNoun, number> = {
  calls: 200,
  commits: 400,
  conversations: 9000,
  events: 50,
  items: MESSAGE_TOKENS,
  messages: MESSAGE_TOKENS,
  notes: 3000,
  photos: 500,
  readings: 50,
  tasks: 2000,
};
/** Input tokens the memory steps read in an hour, for the estimate's duration. ponytail: a guess, measure it on a pilot. */
export const TOKENS_PER_HOUR = 2_000_000;

/** A source's name and what its `holding` says it holds now. */
export interface HoldingSource {
  holding: Holding | null;
  name: string;
}

export interface BackfillEstimate {
  /** How long reading the range takes. */
  hours: number;
  /** Input tokens the steps read over it. */
  tokens: number;
  /** What a billed engine's credits would pay, on today's price; absent on a subscription. */
  usd?: number;
}

/** The UTC day of an instant: its items are counted by days, so a time of day never skews a share. */
const dayOf = (instant: string) => instant.slice(0, 10);

/**
 * What reading every source from the day `from` on would cost: each source's items in that range, counted by days from
 * the later of `from` and its earliest over its whole span, at `TOKENS_PER_ITEM`; priced only for a billed engine
 * (`openrouter`: `claude` and `codex` run on his subscriptions, so they have no dollars).
 */
export function backfillEstimateOf(
  sources: readonly HoldingSource[],
  from: string,
  engine: Engine,
  today = dayOf(iso(clock().getTime()))
): BackfillEstimate {
  const start = Date.parse(from);
  const end = Date.parse(today);
  const tokensOf: Partial<Record<HoldingNoun, number>> = TOKENS_PER_ITEM;
  let tokens = 0;
  for (const { holding } of sources) {
    const first = holding?.earliest ?? "";
    if (!holding || first === "") {
      continue;
    }
    const earliest = Date.parse(dayOf(first));
    // The range's part of the source: none before its first item, all of it once the range starts before it.
    const inRange = end - Math.max(start, earliest);
    const span = end - earliest;
    if (inRange <= 0 || span <= 0) {
      continue;
    }
    tokens +=
      (holding.count * inRange * (tokensOf[holding.noun] ?? MESSAGE_TOKENS)) /
      span;
  }
  tokens = Math.round(tokens);
  // ponytail: a backfill's tokens are mostly what its steps read (input): the output share is not priced separately.
  const { pricedAs } = providerStatusOf(engine);
  const usd =
    pricedAs !== undefined && pricedAs !== ""
      ? listUsdOf(pricedAs, today, {
          cached: 0,
          input: tokens,
          output: 0,
        })
      : undefined;
  return {
    hours: tokens / TOKENS_PER_HOUR,
    tokens,
    ...(usd === undefined ? {} : { usd }),
  };
}

/** Failure tracking for a phase A week that threw during backfill. */
export interface BackfillWeekFailure {
  attempts: number;
  error: string;
  skippedAt?: string;
}

/** The backfill's progress: what each done week of phase A took, any failed/skipped weeks, and the week phase B reads next (or `done`). */
export interface BackfillState {
  /** Phase A weeks that failed, by the week's first day; skipped once `attempts >= MAX_WEEK_ATTEMPTS`. */
  failed?: Record<string, BackfillWeekFailure>;
  /** The picked day this progress belongs to; a later pick keeps every week already read and places matters again. */
  from?: string;
  /** The week of phase B (the matters, then the summaries) to read next, or `done`. */
  phaseB?: string;
  /** The range's last day, fixed at the pick: the night reads every day after it. */
  to?: string;
  /** Seconds each done week of phase A took, by the week's first day. */
  weeks: Record<string, number>;
}

/** Where the progress is kept; the backfill alone writes it (`night/backfill.ts`). */
export const BACKFILL_STATE = join(OUT, "backfill.json");
/** The progress so far, as the integration line reads it. */
export const readBackfillState = () => readJson<BackfillState>(BACKFILL_STATE);

/** The range's last day for a pick made `today`: the day before the night's window. */
export const backfillEndOf = (today: string) => daysBefore(today, DAYS);

/** The weeks of the backfill's range, oldest first: from the picked day to its last day. */
export function backfillWeeks(from: string, to: string) {
  return from > to ? [] : weeksFrom(from, to);
}

/** What phase A reads first: the newest month's weeks (within a month, any order does, so oldest first). */
export function newestMonthFirst(weeks: Window[]) {
  const months = new Map<string, Window[]>();
  for (const week of weeks) {
    const month = week.from.slice(0, 7);
    months.set(month, [...(months.get(month) ?? []), week]);
  }
  return [...months.keys()]
    .sort((a, b) => a.localeCompare(b))
    .toReversed()
    .flatMap((month) => months.get(month) ?? []);
}

/**
 * Where the backfill stands: the weeks read and how long they take (their mean), the year it is reading, and the hours
 * left for phase A. Pure: the progress, the picked day and today.
 */
export const isWeekSkipped = (
  state: BackfillState | undefined,
  weekStart: string
): boolean => state?.failed?.[weekStart]?.skippedAt !== undefined;

export function backfillProgressOf(
  state: BackfillState | undefined,
  from: string,
  today: string
) {
  const weeks = backfillWeeks(from, state?.to ?? backfillEndOf(today));
  const done = weeks.flatMap((w) => state?.weeks[w.from] ?? []);
  const skipped = weeks.filter((w) => isWeekSkipped(state, w.from)).length;
  const mean =
    done.length === 0 ? 0 : done.reduce((a, b) => a + b, 0) / done.length;
  const nextA = newestMonthFirst(weeks).find(
    (w) => state?.weeks[w.from] === undefined && !isWeekSkipped(state, w.from)
  );
  const remaining = Math.max(0, weeks.length - done.length - skipped);
  return {
    doneWeeks: done.length,
    hoursLeft: Math.round((remaining * mean) / 360) / 10,
    reading: (nextA ?? weeks.at(-1) ?? { from }).from.slice(0, 4),
    skippedWeeks: skipped,
    totalWeeks: weeks.length,
  };
}

const HOLDING_TIMEOUT_MS = 5000;

export type HistoryEstimateView = {
  countingSources: string[];
  earliest?: string;
  engine: Engine;
  engineLabel: string;
  from: string;
  hours: number;
  isBilled: boolean;
  readySources: number;
  tokens: number;
  usd?: number;
};

const readHoldingBounded = async (
  read: () => Holding | null | Promise<Holding | null | undefined> | undefined,
  timeoutMs: number
): Promise<{ holding: Holding | null; pending: boolean }> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await Promise.race([
      Promise.resolve(read()).then((h) => ({
        holding: h ?? null,
        pending: false,
      })),
      new Promise<{ holding: null; pending: true }>((resolve) => {
        timer = setTimeout(
          () => resolve({ holding: null, pending: true }),
          timeoutMs
        );
      }),
    ]);
    return res;
  } catch {
    return { holding: null, pending: true };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
};

/**
 * Computes time and cost for reading older history starting at `from` (`YYYY-MM-DD`) in Settings, awaiting each ready
 * source's holding directly (with a bounded timeout) so a cold cache never falsely reports zero.
 */
export async function estimateHistoryForDate(
  from: string,
  deps: {
    engine?: Engine;
    sources?: readonly {
      holding?: () =>
        | Holding
        | null
        | Promise<Holding | null | undefined>
        | undefined;
      label?: string;
      name: string;
      store?: { hasFirstCopy?: () => boolean };
    }[];
    timeoutMs?: number;
    today?: string;
  } = {}
): Promise<HistoryEstimateView> {
  const engine = deps.engine ?? settings().backfillEngine ?? readEngine();
  const today = deps.today ?? dayOf(iso(clock().getTime()));
  const timeoutMs = deps.timeoutMs ?? HOLDING_TIMEOUT_MS;
  const useCache = deps.sources === undefined;
  const descriptors = deps.sources ?? readySources();
  const countingSources: string[] = [];
  const holdingSources: HoldingSource[] = await Promise.all(
    descriptors.map(async (d) => {
      if (!d.holding) {
        return { holding: null, name: d.name };
      }
      const read = useCache
        ? () => {
            const firstDone =
              d.store === undefined || (d.store.hasFirstCopy?.() ?? true);
            const key = firstDone
              ? `holding:${d.name}`
              : `holding:${d.name}:first`;
            const ms = firstDone ? 60 * MIN : 10_000;
            return cached(key, ms, () => Promise.resolve(d.holding?.()));
          }
        : d.holding;
      const { holding, pending } = await readHoldingBounded(read, timeoutMs);
      if (pending) {
        countingSources.push(d.label ?? d.name);
      }
      return { holding, name: d.name };
    })
  );
  const earliest = holdingSources.reduce<string | undefined>((at, s) => {
    const earliestAt = s.holding?.earliest;
    return earliestAt !== undefined &&
      earliestAt !== null &&
      (at === undefined || earliestAt < at)
      ? dayOf(earliestAt)
      : at;
  }, undefined);
  const { hours, tokens, usd } = backfillEstimateOf(
    holdingSources,
    from,
    engine,
    today
  );
  return {
    countingSources,
    ...(earliest !== undefined ? { earliest } : {}),
    engine,
    engineLabel: providerStatusOf(engine).label,
    from,
    hours,
    isBilled: usd !== undefined,
    readySources: descriptors.length,
    tokens,
    ...(usd !== undefined ? { usd } : {}),
  };
}
