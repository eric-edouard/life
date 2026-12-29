import { clock, MIN, SECOND } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { readBackfillEngine, settings } from "../../core/settings";
import { NIGHT_CALLS } from "../../memory/people/conversation-summaries";
import { historyLimitOf } from "../../memory/runs/schedule";
import { locked } from "../../memory/store/memory-lock";
import { localDate } from "../../memory/time/zone-store";
import type { Window } from "../../memory/time/zone-time";
import type { Evidence } from "../../memory/units/gather";
import { prepareHistoricalZones } from "../../memory/units/gather";
import { enabledSources } from "../../memory/units/sources";
import {
  hasModelProvider,
  llmFor,
  readEngine,
  readMemoryLoginStamp,
} from "../../models/llm";
import { isModelPaused, isMemoryModelPaused } from "../../models/runtime-auth";
import {
  clearDirtyPhotoDaysIfUnchanged,
  readDirtyPhotoDayGenerations,
  SATELLITE_PHOTOS_DB,
} from "../../sources/photos/photos-satellite";
import { supervisedJob } from "../health/job-status";
import { spendGuard } from "../health/spending";
import type {
  BackfillState,
  BackfillWeekFailure,
} from "../integrations/backfill-estimate";
import {
  BACKFILL_STATE,
  backfillEndOf,
  backfillWeeks,
  isWeekSkipped,
  newestMonthFirst,
  readBackfillState,
} from "../integrations/backfill-estimate";
import { processingStepOf, stepContext } from "./processing-steps";

// The backfill: his history read from the day he picked (`settings.backfillFrom`), one week per turn of the nightly's
// tick, the newest month first; then the matters and the conversation summaries, oldest first, which need the weeks
// before them. Progress lives in `LIFE_STATE_DIR/memory/backfill.json`, beside `bridges.json`; the memory lock is taken
// and released week by week, so a night in progress is never held up by more than one week's work.

/** How long one turn keeps taking weeks: the night's tick is every 30 minutes (`schedule.ts`), the rest of it enough. */
const TURN_MS = 20 * MIN;

/** How many consecutive failures on one week before backfill skips it and moves on to older weeks. */
const MAX_WEEK_ATTEMPTS = 3;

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

/** The evidence without the days that have no units (`collectHistorical`'s deferred days). */
export function withoutDays(evidence: Evidence, days: readonly string[]) {
  const skip = new Set(days);
  return {
    ...evidence,
    built: evidence.built.filter((b) => !skip.has(b.unit.date)),
    events: evidence.events.filter((e) => !skip.has(localDate(e.at))),
  };
}

const historyEngine = () => {
  const engine = readBackfillEngine() ?? readEngine();
  return hasModelProvider(engine) ? llmFor("main", engine).engine : engine;
};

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
  return {
    deferred: collected.deferred,
    ok: true as const,
    skipped: evidence.skipped,
  };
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
): Promise<
  { deferred: string[]; ok: true; skipped: string[] } | false | "more"
> => {
  let done:
    | { deferred: string[]; ok: true; skipped: string[] }
    | false
    | "more"
    | null;
  try {
    done = await locked(() => readWeek(week, zones, steps, engine));
    if (done === null || done === false || done === "more") {
      return done ?? false;
    }
  } catch (error) {
    if (isModelPaused(error)) return false;
    recordWeekFailure(state, week.from, error);
    throw error;
  }
  state.weeks[week.from] = Math.round((clock().getTime() - began) / SECOND);
  clearWeekFailure(state, week.from);
  writeJson(BACKFILL_STATE, state);
  return done;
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
      if (typeof result === "object") break;
      if (result !== "more") return false;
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
      writeJson(BACKFILL_STATE, state);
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
const MAX_DIRTY_PHOTO_WEEKS_PER_TURN = 4;

/**
 * Reprocesses historical dirty satellite-photo days older than nightly's 7-day rolling window — covering BOTH
 * completed backfill weeks (`<= state.to`) AND days after frozen `state.to` up to `backfillEndOf(today)`.
 * Clears each dirty day only after its week commits durably.
 */
const isSatellitePhotosActive = (): boolean => {
  const s = settings();
  return (
    s.photos?.source === "satellite" &&
    enabledSources(undefined, s.sources).some((d) => d.photos !== undefined)
  );
};

export async function reprocessDirtyPhotoDays(
  now: Date,
  state: BackfillState,
  mayStart: (engine: Engine) => Promise<boolean | "unknown">,
  steps: BackfillSteps = STEPS,
  {
    maxWeeks = MAX_DIRTY_PHOTO_WEEKS_PER_TURN,
    photosDbPath = SATELLITE_PHOTOS_DB,
  }: { maxWeeks?: number; photosDbPath?: string } = {}
): Promise<boolean> {
  // Never clear or process satellite dirty days unless satellite Photos is currently enabled,
  // and never run historical model processing without an owner-approved backfill start (`state.from`).
  if (!isSatellitePhotosActive()) {
    return true;
  }
  const approvedFrom = state.from;
  if (approvedFrom === undefined || approvedFrom === "") {
    return true;
  }
  // Snapshot generations BEFORE processing so concurrent uploads during a run are never erased unseen.
  const dirtySnapshot = readDirtyPhotoDayGenerations(photosDbPath);
  if (dirtySnapshot.size === 0) {
    return true;
  }
  const cutoff = backfillEndOf(localDate(now.toISOString()));
  // Restrict dirty weeks strictly to the owner-approved range `[approvedFrom, cutoff]`; retain earlier days.
  const historical = [...dirtySnapshot.keys()]
    .filter((d) => d >= approvedFrom && d <= cutoff)
    .sort();
  if (historical.length === 0) {
    return true;
  }
  const candidateWeeks = backfillWeeks(approvedFrom, cutoff).filter((week) =>
    historical.some((d) => d >= week.from && d <= week.to)
  );
  const targetWeeks = newestMonthFirst(candidateWeeks).slice(0, maxWeeks);
  for (const week of targetWeeks) {
    const engine = historyEngine();
    const began = clock().getTime();
    state.weeks = Object.fromEntries(
      Object.entries(state.weeks).filter(([k]) => k !== week.from)
    );
    clearWeekFailure(state, week.from);
    for (;;) {
      const admission = await mayStart(engine);
      if (admission === false) return false;
      const result = await hasRunWeek(
        week,
        state,
        undefined,
        steps,
        engine,
        began
      );
      if (typeof result === "object") {
        if (isSatellitePhotosActive() && !result.skipped.includes("photos")) {
          const deferredSet = new Set(result.deferred);
          const covered = historical.filter(
            (d) => d >= week.from && d <= week.to && !deferredSet.has(d)
          );
          clearDirtyPhotoDaysIfUnchanged(dirtySnapshot, covered, photosDbPath);
        }
        break;
      }
      if (result !== "more") return false;
      if (admission === "unknown") return false;
    }
  }
  return true;
}

async function runBackfill(now: Date, steps: BackfillSteps = STEPS) {
  const from = settings().backfillFrom;
  if (from === undefined || from === "") {
    return;
  }
  if (
    settings().aiDeferred ||
    !hasModelProvider(readBackfillEngine()) ||
    (await isMemoryModelPaused(historyEngine()))
  )
    return;
  const state = readBackfillState() ?? { weeks: {} };
  const isNewPick = state.from !== from;
  if (isNewPick) {
    // A new pick keeps the weeks read; its range ends where the night's window starts today, and its matters are
    // placed again from its first week.
    state.from = from;
    state.to = backfillEndOf(localDate(now.toISOString()));
    state.phaseB = undefined;
  }
  const turnStartedAt = clock().getTime();
  let admitted = false;
  const mayStart = async (engine: Engine) => {
    const inTime = () => clock().getTime() - turnStartedAt < TURN_MS;
    if (!inTime() || !hasModelProvider(engine) || historyEngine() !== engine)
      return false;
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
  const dirtyOk = await reprocessDirtyPhotoDays(now, state, mayStart, steps);
  if (!dirtyOk) {
    return;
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
  writeJson(BACKFILL_STATE, state);
  try {
    // Another run holds memory, or the turn is spent: this week and the rest wait for the next tick.
    if (await backfillRange(weeks, state, zones, mayStart, steps)) {
      await backfillLater(weeks, state, from, mayStart, steps);
    }
  } catch (e) {
    if (isModelPaused(e)) return;
    // Its job's status records the failure and the supervisor logs it (backfill-failure-surfaces).
    writeJson(BACKFILL_STATE, state);
    throw e;
  }
}

export const backfill = supervisedJob({
  every: 30 * MIN,
  name: "backfill",
  run: runBackfill,
}).perform;
