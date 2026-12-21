import { join } from "node:path";

import { clock, daysBefore, iso, MIN, SECOND } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { listUsdOf } from "../../core/prices";
import { readBackfillEngine, settings } from "../../core/settings";
import { NIGHT_CALLS } from "../../memory/people/conversation-summaries";
import { historyLimitOf, weeksFrom } from "../../memory/runs/schedule";
import { locked } from "../../memory/store/memory-lock";
import { OUT } from "../../memory/store/memory-paths";
import { localDate } from "../../memory/time/zone-store";
import type { Window } from "../../memory/time/zone-time";
import type { Evidence } from "../../memory/units/gather";
import { DAYS } from "../../memory/units/gather";
import { prepareHistoricalZones } from "../../memory/units/historical-zones";
import { llmFor, providerOf, readMemoryLoginStamp } from "../../models/llm";
import type { Holding, HoldingNoun } from "../../sources/shared/contract";
import { spendGuard } from "../status/spending";
import { supervisedJob } from "../watcher/job-status";
import { processingStepOf, stepContext } from "./processing-steps";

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
  let tokens = 0;
  for (const { holding } of sources) {
    if (!holding?.earliest) {
      continue;
    }
    const earliest = Date.parse(dayOf(holding.earliest));
    // The range's part of the source: none before its first item, all of it once the range starts before it.
    const inRange = end - Math.max(start, earliest);
    const span = end - earliest;
    if (inRange <= 0 || span <= 0) {
      continue;
    }
    tokens +=
      (holding.count *
        inRange *
        (TOKENS_PER_ITEM[holding.noun] ?? MESSAGE_TOKENS)) /
      span;
  }
  tokens = Math.round(tokens);
  // ponytail: a backfill's tokens are mostly what its steps read (input): the output share is not priced separately.
  const { pricedAs } = providerOf(engine);
  const usd = pricedAs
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

// The backfill: his history read from the day he picked (`settings.backfillFrom`), one week per turn of the nightly's
// tick, the newest month first; then the matters and the conversation summaries, oldest first, which need the weeks
// before them. Progress lives in `LIFE_STATE_DIR/memory/backfill.json`, beside `bridges.json`; the memory lock is taken
// and released week by week, so a night in progress is never held up by more than one week's work.

/** How long one turn keeps taking weeks: the night's tick is every 30 minutes (`schedule.ts`), the rest of it enough. */
const TURN_MS = 20 * MIN;

/** How many consecutive failures on one week before backfill skips it and moves on to older weeks. */
const MAX_WEEK_ATTEMPTS = 3;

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

const STATE = join(OUT, "backfill.json");
/** The progress so far, as the integration line reads it. */
export const readBackfillState = () => readJson<BackfillState>(STATE);

/** What the derivation says of a window (`historical-zones.ts`): the days it defers and the gaps between its runs. */
type ZoneReport = Awaited<ReturnType<typeof prepareHistoricalZones>>;

/**
 * What one turn's weeks do, and whether a week may start: tests pass made-up ones (as `collectHistorical` does with
 * `prepareZones`). Each is one step of the memory, never a second way to run it.
 */
export interface BackfillSteps {
  /** A missing subscription reading permits only the first unit of a turn. */
  canStart: (now: Date, engine: Engine) => Promise<boolean | "unknown">;
  /** The week's units, no model (`collectHistorical`), on the zones prepared once for the whole range; its deferred days have none. */
  collect: (
    window: Window,
    zones?: () => ZoneReport
  ) => Promise<{ deferred: string[]; failed: number }>;
  episodes: (
    evidence: Evidence,
    limit?: number
  ) => Promise<{ failed: number; calls?: number }>;
  /** The week's evidence as collected (no files, no voice), gathered once for its episodes and its extract. */
  evidence: (window: Window, engine: Engine) => Promise<Evidence>;
  extract: (
    evidence: Evidence,
    limit?: number
  ) => Promise<{ failed: number; calls?: number }>;
  /** The chat voice notes of the week heard (`hearChatVoiceNotes`), before its messages are cut into units. */
  hear: (window: Window) => Promise<unknown>;
  /** The conversation summaries from a day on, a night's share of them: `true` once none is left (phase B). */
  summaries: (from: string, engine: Engine) => Promise<boolean | "failed">;
  /** The zones of the whole range, derived once before its first week. */
  zones: (window: Window) => Promise<ZoneReport>;
}

const STEPS: BackfillSteps = {
  canStart: async (now, engine) => {
    try {
      const reading = await spendGuard(engine, localDate(now.toISOString()));
      return historyLimitOf(engine) && !reading ? "unknown" : true;
    } catch {
      return false;
    }
  },
  collect: (window, zones) =>
    processingStepOf("historical-units").run(stepContext(), {
      window,
      zones: async (w) => (zones ? zones() : await prepareHistoricalZones(w)),
    }),
  // The week's units are published by `collect`; episodes read them, never publish them again.
  episodes: (evidence, limit) =>
    processingStepOf("episodes").run(stepContext({ evidence }), { limit }),
  evidence: (window, engine) =>
    processingStepOf("gather").run(stepContext({ window }), {
      engine,
      gatherTextOnly: true,
      window,
    }),
  extract: (evidence, limit) =>
    processingStepOf("extract").run(stepContext({ evidence }), { limit }),
  hear: (window) =>
    processingStepOf("hear-voice-notes").run(stepContext(), { window }),
  summaries: async (from, engine) => {
    const limit = historyLimitOf(engine) ?? NIGHT_CALLS;
    const { calls, failed } = await processingStepOf(
      "conversation-summaries"
    ).run(stepContext({ engine }), { engine, force: true, from, limit });
    return failed ? "failed" : calls < limit;
  },
  zones: (window) => prepareHistoricalZones(window),
};

/** The range's last day for a pick made `today`: the day before the night's window. */
export const backfillEndOf = (today: string) => daysBefore(today, DAYS);

/** The weeks of the backfill's range, oldest first: from the picked day to its last day. */
export function backfillWeeks(from: string, to: string) {
  return from > to ? [] : weeksFrom(from, to);
}

/** What phase A reads first: the newest month's weeks (within a month, any order does, so oldest first). */
function newestMonthFirst(weeks: Window[]) {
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
const isWeekSkipped = (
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

/** The evidence without the days that have no units (`collectHistorical`'s deferred days). */
export function withoutDays(evidence: Evidence, days: readonly string[]) {
  const skip = new Set(days);
  return {
    ...evidence,
    built: evidence.built.filter((b) => !skip.has(b.unit.date)),
    events: evidence.events.filter((e) => !skip.has(localDate(e.at))),
  };
}

const historyEngine = () => llmFor("main", readBackfillEngine()).engine;

/** A saved call can resume under a fresh guard. A changed login yields until the next turn. */
async function readWeek(
  week: Window,
  zones: ZoneReport | undefined,
  steps: BackfillSteps,
  engine: Engine
) {
  const login = readMemoryLoginStamp(engine);
  await steps.hear(week);
  const collected = await steps.collect(week, zones ? () => zones : undefined);
  if (collected.failed > 0) {
    throw new Error(`the units of ${week.from} failed`);
  }
  const evidence = withoutDays(
    await steps.evidence(week, engine),
    collected.deferred
  );
  if (evidence.failed.length > 0) {
    throw new Error(`${evidence.failed.join(", ")} could not be read`);
  }
  // Verdicts and extracted units are durable. A fresh turn skips them, even mid-week.
  const limit = historyLimitOf(engine);
  for (const name of ["episodes", "extract"] as const) {
    if (historyEngine() !== engine || login !== readMemoryLoginStamp(engine))
      return false;
    const result = await steps[name](evidence, limit);
    if (result.failed > 0) {
      throw new Error(`the ${name} of ${week.from} failed`);
    }
    if (limit !== undefined && result.calls !== undefined && result.calls > 0) {
      return "more" as const;
    }
  }
  return true;
}

const recordWeekFailure = (
  state: BackfillState,
  weekStart: string,
  error: unknown
): void => {
  const attempts: number = (state.failed?.[weekStart]?.attempts ?? 0) + 1;
  const message: string = errorOf(error).error;
  const entry: BackfillWeekFailure = {
    attempts,
    error: message,
    ...(attempts >= MAX_WEEK_ATTEMPTS
      ? { skippedAt: clock().toISOString() }
      : {}),
  };
  state.failed = { ...state.failed, [weekStart]: entry };
  if (entry.skippedAt !== undefined) {
    log("run.error", {
      attempts,
      error: message,
      step: "backfill.week_skipped",
      week: weekStart,
    });
  }
};

const clearWeekFailure = (state: BackfillState, weekStart: string): void => {
  if (!state.failed?.[weekStart]) {
    return;
  }
  const rest: Record<string, BackfillWeekFailure> = Object.fromEntries(
    Object.entries(state.failed).filter(([key]) => key !== weekStart)
  );
  state.failed = Object.keys(rest).length > 0 ? rest : undefined;
};

const hasRunWeek = async (
  week: Window,
  state: BackfillState,
  zones: ZoneReport | undefined,
  steps: BackfillSteps,
  engine: Engine,
  began: number
): Promise<boolean | "more"> => {
  try {
    const done = await locked(() => readWeek(week, zones, steps, engine));
    if (done !== true) return done ?? false;
  } catch (error) {
    recordWeekFailure(state, week.from, error);
    throw error;
  }
  state.weeks[week.from] = Math.round((clock().getTime() - began) / SECOND);
  clearWeekFailure(state, week.from);
  writeJson(STATE, state);
  return true;
};

/**
 * Phase A: the weeks newest month first, each read and written under the lock when its turn comes. Stops at the turn's
 * twenty minutes, the quota's reserve or the month's amount; `false` when memory's lock belongs to another run.
 * A week that fails `MAX_WEEK_ATTEMPTS` consecutive turns is recorded in `state.failed` with `skippedAt` so later turns
 * advance past it to older weeks.
 */
async function backfillRange(
  weeks: Window[],
  state: BackfillState,
  zones: ZoneReport | undefined,
  mayStart: (engine: Engine) => Promise<boolean | "unknown">,
  steps: BackfillSteps
) {
  const pending: Window[] = newestMonthFirst(weeks).filter(
    (week) =>
      state.weeks[week.from] === undefined && !isWeekSkipped(state, week.from)
  );
  for (const week of pending) {
    const engine = historyEngine();
    const began = clock().getTime();
    for (;;) {
      const admission = await mayStart(engine);
      if (admission === false) return false;
      const result = await hasRunWeek(week, state, zones, steps, engine, began);
      if (result === true) break;
      if (result !== true && result !== "more") return false;
      if (admission === "unknown") return false;
    }
  }
  return true;
}

/**
 * Phase B, once every week is read: the conversation summaries over the whole range. Stops like phase A does.
 */
async function backfillLater(
  weeks: Window[],
  state: BackfillState,
  from: string,
  mayStart: (engine: Engine) => Promise<boolean | "unknown">,
  steps: BackfillSteps
) {
  if (weeks.length === 0 || state.phaseB === "done") {
    return;
  }
  const engine = historyEngine();
  // Keep the existing per-turn share. Metered summaries process the whole share in one batch.
  const batches = historyLimitOf(engine) ? NIGHT_CALLS : 1;
  for (let index = 0; index < batches; index++) {
    const admission = await mayStart(engine);
    if (admission === false) return;
    const complete = await locked(() => steps.summaries(from, engine));
    if (complete === null || complete === "failed") return;
    if (complete) {
      state.phaseB = "done";
      writeJson(STATE, state);
      return;
    }
    if (admission === "unknown") return;
  }
}

/**
 * A turn of the backfill, from the nightly's tick: phase A reads his history's weeks (the voice notes heard, the units
 * collected, the episodes and the extract) newest month first; phase B then places the matters week by week and writes
 * the conversation summaries, oldest first. The turn keeps taking weeks until its twenty minutes are spent, the quota's
 * reserve is reached or the month's amount is passed; each week holds the memory lock for itself. A failing week stops
 * the turn and fails its job (its status and log show it): the next one retries it.
 */
async function runBackfill(now: Date, steps: BackfillSteps = STEPS) {
  const from = settings().backfillFrom;
  if (!from) {
    return;
  }
  const state = readBackfillState() ?? { weeks: {} };
  state.weeks ??= {};
  const isNewPick = state.from !== from;
  if (isNewPick) {
    // A new pick keeps the weeks read; its range ends where the night's window starts today, and its matters are
    // placed again from its first week.
    state.from = from;
    state.to = backfillEndOf(localDate(now.toISOString()));
    state.phaseB = undefined;
  }
  const to = state.to ?? backfillEndOf(localDate(now.toISOString()));
  const weeks = backfillWeeks(from, to);
  if (weeks.length === 0) {
    return;
  }
  // The zones are derived once, over the whole range: a narrower window writes nothing (`historical-zones.ts`).
  const isFirst =
    isNewPick || weeks.every((w) => state.weeks[w.from] === undefined);
  const zones = isFirst
    ? await locked(() => steps.zones({ from, to }))
    : undefined;
  if (zones === null) {
    return;
  }
  writeJson(STATE, state);
  const turnStartedAt = clock().getTime();
  let admitted = false;
  const mayStart = async (engine: Engine) => {
    const inTime = () => clock().getTime() - turnStartedAt < TURN_MS;
    if (!inTime() || historyEngine() !== engine) return false;
    const admission = await steps.canStart(now, engine);
    if (
      !inTime() ||
      historyEngine() !== engine ||
      (admitted && admission === "unknown")
    )
      return false;
    admitted = admission === true;
    return admission;
  };
  try {
    // Another run holds memory, or the turn is spent: this week and the rest wait for the next tick.
    if (await backfillRange(weeks, state, zones, mayStart, steps)) {
      await backfillLater(weeks, state, from, mayStart, steps);
    }
  } catch (e) {
    // Its job's status records the failure and the supervisor logs it (backfill-failure-surfaces).
    writeJson(STATE, state);
    throw e;
  }
}

export const backfill = supervisedJob({
  every: 30 * MIN,
  name: "backfill",
  run: runBackfill,
}).perform;
