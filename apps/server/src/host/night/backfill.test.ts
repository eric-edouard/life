import {
  afterAll,
  describe,
  expect,
  test as it,
  setSystemTime,
  spyOn,
} from "bun:test";
import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { clock, MIN } from "../../core/clock";
import { writeJson } from "../../core/files";
import { settings, setSettings } from "../../core/settings";
import { loadTruth } from "../../memory/identity/read-truth";
import { isLocked } from "../../memory/store/memory-lock";
import { OUT } from "../../memory/store/memory-paths";
import type { Evidence } from "../../memory/units/gather";
import type { Holding, HoldingNoun } from "../../sources/shared/contract";
import { unit as unitRecord } from "../../test-data/record-fixtures";
import type {
  BackfillState,
  HoldingSource,
} from "../integrations/backfill-estimate";
import {
  backfillEndOf,
  backfillEstimateOf,
  backfillProgressOf,
  backfillWeeks,
  readBackfillState,
  TOKENS_PER_HOUR,
  TOKENS_PER_ITEM,
} from "../integrations/backfill-estimate";
import type { BackfillSteps } from "./backfill";
import { backfill } from "./backfill";

// Made-up holdings: no disk, no store, only what a source's `holding` says it holds.

const holding = (
  count: number,
  earliest: string | null,
  noun: HoldingNoun
): Holding => ({
  count,
  earliest,
  noun,
});

const TODAY = "2025-01-01";

/** Tokens one item of `noun` is estimated at, without a possible `undefined` (the table is indexed by a word). */
const per = (noun: HoldingNoun) => TOKENS_PER_ITEM[noun];

it("items in the range are counted by days from the later of the picked day and the source's first", (): void => {
  const sources: HoldingSource[] = [
    // 366 days of holding, from midday on 1 July: 184 of them are in the range.
    {
      holding: holding(1000, "2024-01-01T12:00:00.000Z", "messages"),
      name: "imessage",
    },
    // A source whose first item is after the picked day: all of it is in the range.
    {
      holding: holding(10, "2024-11-01T12:00:00.000Z", "photos"),
      name: "photos",
    },
    // Picked before its first item: the whole of it, and nothing older.
    { holding: holding(3, "2024-12-01T12:00:00.000Z", "commits"), name: "git" },
  ];
  const estimate = backfillEstimateOf(sources, "2024-07-01", "claude", TODAY);
  expect(estimate.tokens).toBe(
    Math.round((1000 * 184 * per("messages")) / 366) +
      10 * per("photos") +
      3 * per("commits")
  );
  expect(estimate.hours).toBeCloseTo(estimate.tokens / TOKENS_PER_HOUR);
});

it("a picked day before a source's first item counts the whole of it", (): void => {
  const sources: HoldingSource[] = [
    {
      holding: holding(100, "2024-01-01T00:00:00.000Z", "messages"),
      name: "mail",
    },
  ];
  expect(
    backfillEstimateOf(sources, "2019-01-01", "claude", TODAY).tokens
  ).toBe(100 * per("messages"));
});

it("nothing in range: a picked day after today, a source with no first item, or a source missing", (): void => {
  const sources: HoldingSource[] = [
    {
      holding: holding(100, "2024-01-01T00:00:00.000Z", "messages"),
      name: "mail",
    },
    { holding: holding(5, null, "notes"), name: "notes" },
    { holding: null, name: "photos" },
  ];
  expect(
    backfillEstimateOf(sources, "2026-01-01", "claude", TODAY)
  ).toStrictEqual({
    hours: 0,
    tokens: 0,
  });
  expect(
    backfillEstimateOf(
      [{ holding: null, name: "photos" }],
      "2024-01-01",
      "claude",
      TODAY
    )
  ).toStrictEqual({ hours: 0, tokens: 0 });
});

it("a billed engine's credits are priced, a subscription has no dollars", (): void => {
  const sources: HoldingSource[] = [
    {
      holding: holding(1000, "2024-01-01T00:00:00.000Z", "messages"),
      name: "mail",
    },
  ];
  // A day the OpenRouter row prices, the whole of a source first read on its first day.
  const day = "2026-12-01";
  const estimate = backfillEstimateOf(sources, "2024-01-01", "openrouter", day);
  expect(estimate.tokens).toBe(1000 * per("messages"));
  // The OpenRouter row: $0.15 a million input tokens.
  expect(estimate.usd).toBeCloseTo((estimate.tokens * 0.15) / 1e6);
  for (const engine of ["claude", "codex"] as const) {
    expect(
      backfillEstimateOf(sources, "2024-01-01", engine, day).usd
    ).toBeUndefined();
  }
});

it("generic items are estimated as a message would be", (): void => {
  const sources: HoldingSource[] = [
    {
      holding: holding(100, "2024-01-01T00:00:00.000Z", "items"),
      name: "made-up",
    },
  ];
  expect(
    backfillEstimateOf(sources, "2024-01-01", "claude", TODAY).tokens
  ).toBe(100 * per("messages"));
});

// The job's own tests: made-up weeks and steps, no source read, no model. The test data's first recorded zone is
// Asia/Jakarta, so noon UTC is the same local day there and in Europe.

const NOW = new Date("2024-01-10T05:00:00.000Z");
const DAY = "2024-01-10";
const FROM = "2023-12-06";
/** The weeks of the range, oldest first: what phase B reads in that order. */
const WEEKS = [
  "2023-12-06",
  "2023-12-13",
  "2023-12-20",
  "2023-12-27",
  "2024-01-03",
];
/** What phase A reads: the newest month first. */
const NEWEST_FIRST = [
  "2024-01-03",
  "2023-12-06",
  "2023-12-13",
  "2023-12-20",
  "2023-12-27",
];
const STATE = join(OUT, "backfill.json");
const done = (...weeks: string[]): BackfillState => ({
  from: FROM,
  weeks: Object.fromEntries(weeks.map((w) => [w, 60])),
});
afterAll(() => {
  setSystemTime();
  rmSync(STATE, { force: true });
  setSettings({ backfillFrom: null });
});

const emptyTruth = await loadTruth();
const emptyEvidence = (built: Evidence["built"] = []): Evidence => ({
  at: new Date("2024-01-03T00:00:00.000Z"),
  built,
  conversations: [],
  engine: undefined,
  events: [],
  failed: [],
  fileEvents: [],
  fileLines: new Map(),
  files: {
    calls: 0,
    copied: 0,
    described: 0,
    failed: 0,
    failedRefs: [],
    missing: [],
    model: "test",
    ms: 0,
    read: 0,
    run: "r1",
    waiting: 0,
  },
  read: {},
  skipped: [],
  truth: emptyTruth,
  window: { from: "2024-01-01", to: "2024-01-03" },
});

/** Made-up steps: nothing read or written, and each week a step was called for is kept, in order. */
function madeUp(over: Partial<BackfillSteps> = {}) {
  const heard: string[] = [];
  const summarized: string[] = [];
  const steps: BackfillSteps = {
    canStart: () => Promise.resolve("unknown" as const),
    collect: () => Promise.resolve({ deferred: [], failed: 0 }),
    episodes: () => Promise.resolve({ failed: 0 }),
    evidence: () => Promise.resolve(emptyEvidence()),
    extract: () => Promise.resolve({ failed: 0 }),
    hear: (window) => {
      heard.push(window.from);
      return Promise.resolve();
    },
    summaries: (from) => {
      summarized.push(from);
      return Promise.resolve(true);
    },
    zones: () => Promise.resolve({ deferred: [], gaps: [], runs: [] }),
    ...over,
  };
  return { heard, steps, summarized };
}

it("phase A reads the weeks newest month first, each recorded with its seconds; a resumed turn skips the weeks read", async (): Promise<void> => {
  setSettings({ backfillFrom: FROM });
  rmSync(STATE, { force: true });
  const first = madeUp();
  await backfill(NOW, first.steps);
  expect(first.heard).toStrictEqual(NEWEST_FIRST);
  expect(Object.keys(readBackfillState()?.weeks ?? {})).toStrictEqual(
    NEWEST_FIRST
  );
  // Three weeks already read: the turn takes the other two, in the same order.
  writeJson(STATE, done("2023-12-13", "2023-12-27", "2024-01-03"));
  const second = madeUp();
  await backfill(NOW, second.steps);
  expect(second.heard).toStrictEqual(["2023-12-06", "2023-12-20"]);
});

it("a turn stops at the reserve or the month's amount, and once its twenty minutes are spent", async (): Promise<void> => {
  setSettings({ backfillFrom: FROM });
  rmSync(STATE, { force: true });
  const poor = madeUp({ canStart: () => Promise.resolve(false) });
  await backfill(NOW, poor.steps);
  expect(poor.heard).toStrictEqual([]);
  // A week that takes 25 of the turn's 20 minutes: the next one waits for the tick.
  const slow = madeUp();
  const { hear } = slow.steps;
  slow.steps.hear = async (window) => {
    await hear(window);
    // The turn's own clock (now, not the date the run reads): 25 minutes spent on one week.
    setSystemTime(new Date(clock().getTime() + 25 * MIN));
  };
  try {
    await backfill(NOW, slow.steps);
  } finally {
    setSystemTime();
  }
  expect(slow.heard).toStrictEqual(["2024-01-03"]);
});

it("phase B writes the summaries once every week is read", async (): Promise<void> => {
  setSettings({ backfillFrom: FROM });
  writeJson(STATE, done(...WEEKS));
  const phaseB = madeUp();
  await backfill(NOW, phaseB.steps);
  expect(phaseB.heard).toStrictEqual([]);
  expect(phaseB.summarized).toStrictEqual([FROM]);
  expect(readBackfillState()?.phaseB).toBe("done");
  // Read once: a later turn has nothing left.
  const again = madeUp();
  await backfill(NOW, again.steps);
  expect([again.heard, again.summarized]).toStrictEqual([[], []]);
});

it("backfill-failure-surfaces: a failing week fails its job (logged, thrown to its caller) and stops the turn; the next turn reads it again", async (): Promise<void> => {
  setSettings({ backfillFrom: FROM });
  rmSync(STATE, { force: true });
  const logs = await import("../../core/log");
  const logged = spyOn(logs, "log").mockImplementation(() => undefined);
  const failing = madeUp({ episodes: () => Promise.resolve({ failed: 1 }) });
  try {
    await expect(backfill(NOW, failing.steps)).rejects.toThrow();
    expect(logged.mock.calls[0]?.[1]).toMatchObject({ step: "backfill" });
  } finally {
    logged.mockRestore();
  }
  expect(failing.heard).toStrictEqual(["2024-01-03"]);
  expect(readBackfillState()?.weeks).toStrictEqual({});
});

it("progress: the mean of the weeks read, the year being read, and the hours left for phase A", (): void => {
  // A mean of 15 minutes a week: 3 weeks of phase A still to read (0.75h -> 0.8h).
  const quarter = {
    from: FROM,
    weeks: { "2023-12-13": 900, "2024-01-03": 900 },
  };
  expect(backfillProgressOf(quarter, FROM, DAY)).toStrictEqual({
    doneWeeks: 2,
    hoursLeft: 0.8,
    reading: "2023",
    skippedWeeks: 0,
    totalWeeks: 5,
  });
  // A week read before a later pick is not in its range: a changed pick keeps the weeks it holds, nothing more.
  expect(backfillProgressOf(done("2023-01-04"), FROM, DAY).doneWeeks).toBe(0);
  // Phase B done: only phase A's weeks are left.
  expect(
    backfillProgressOf({ ...done("2023-12-13"), phaseB: "done" }, FROM, DAY)
      .hoursLeft
  ).toBe(0.1);
});

it("the range ends before the night's seven days and starts at the picked day", (): void => {
  const to = backfillEndOf(DAY);
  expect(backfillWeeks(FROM, to).at(-1)?.to).toBe("2024-01-03");
  expect(backfillWeeks(FROM, to)).toHaveLength(5);
  expect(backfillWeeks("2024-01-04", to)).toStrictEqual([]);
});

it("the zones are derived under the memory lock, and the range's end is fixed at the pick", async (): Promise<void> => {
  setSettings({ backfillFrom: FROM });
  rmSync(STATE, { force: true });
  let wasLocked = false;
  const run = madeUp({
    zones: () => {
      wasLocked = isLocked();
      return Promise.resolve({ deferred: [], gaps: [], runs: [] });
    },
  });
  await backfill(NOW, run.steps);
  expect(wasLocked).toBe(true);
  expect(readBackfillState()?.to).toBe("2024-01-03");
  // A month later, the range still ends where it did: the night has read the days since.
  const later = madeUp();
  await backfill(new Date("2024-02-10T05:00:00.000Z"), later.steps);
  expect(later.heard).toStrictEqual([]);
  expect(later.summarized).toStrictEqual([]);
});

it("a deferred day's units are neither collected nor read by the episodes or the extract", async (): Promise<void> => {
  setSettings({ backfillFrom: FROM });
  rmSync(STATE, { force: true });
  const builtUnit = (date: string): Evidence["built"][number] => ({
    messages: [],
    text: "",
    unit: unitRecord({ date }),
  });
  const read: string[][] = [];
  const run = madeUp({
    collect: () => Promise.resolve({ deferred: ["2024-01-04"], failed: 0 }),
    episodes: (evidence) => {
      read.push(evidence.built.map((b) => b.unit.date));
      return Promise.resolve({ failed: 0 });
    },
    evidence: () =>
      Promise.resolve(
        emptyEvidence([builtUnit("2024-01-03"), builtUnit("2024-01-04")])
      ),
  });
  await backfill(NOW, run.steps);
  expect(read[0]).toStrictEqual(["2024-01-03"]);
});

it("a new pick after phase B runs summaries again; summaries left over keep phase B open", async (): Promise<void> => {
  setSettings({ backfillFrom: FROM });
  writeJson(STATE, {
    ...done(...WEEKS),
    from: "2023-12-20",
    phaseB: "done",
  });
  let calls = 0;
  const repick = madeUp({
    summaries: () => {
      calls += 1;
      return Promise.resolve(false);
    },
  });
  await backfill(NOW, repick.steps);
  expect(repick.heard).toStrictEqual([]);
  expect(calls).toBe(1);
  expect(readBackfillState()?.phaseB).toBeUndefined();
  const rest = madeUp();
  await backfill(NOW, rest.steps);
  expect(rest.summarized).toStrictEqual([FROM]);
  expect(readBackfillState()?.phaseB).toBe("done");
});

interface FailingTurnResult {
  attempts: number | undefined;
  error: string;
}

const runFailingTurn = async (
  steps: ReturnType<typeof madeUp>["steps"]
): Promise<FailingTurnResult> => {
  try {
    await backfill(NOW, steps);
    return { attempts: undefined, error: "none" };
  } catch (error) {
    return {
      attempts: readBackfillState()?.failed?.["2024-01-03"]?.attempts,
      error: error instanceof Error ? error.message : String(error),
    };
  }
};

const runThreeFailingTurns = async (
  steps: ReturnType<typeof madeUp>["steps"]
): Promise<FailingTurnResult[]> => [
  await runFailingTurn(steps),
  await runFailingTurn(steps),
  await runFailingTurn(steps),
];

describe("backfill stuck-week handling", (): void => {
  it("backfill-skips-stuck-week: a week that fails three turns is recorded as skipped so older weeks still run", async (): Promise<void> => {
    setSettings({ backfillFrom: FROM });
    await rm(STATE, { force: true });
    setSystemTime(NOW);
    const failing = madeUp({
      hear: (window: { from: string }): Promise<void> =>
        window.from === "2024-01-03"
          ? Promise.reject(new Error("stuck audio week"))
          : Promise.resolve(),
    });
    const failures = await runThreeFailingTurns(failing.steps);
    const next = madeUp();
    await backfill(NOW, next.steps);
    const thirdAttempt = 3;
    expect({
      attempts: failures.map((f) => f.attempts),
      errors: failures.every((f) => f.error.includes("stuck audio")),
      heard: next.heard,
      phaseB: readBackfillState()?.phaseB,
      progress: backfillProgressOf(readBackfillState(), FROM, DAY),
      skippedAt: readBackfillState()?.failed?.["2024-01-03"]?.skippedAt,
    }).toMatchObject({
      attempts: [1, 2, thirdAttempt],
      errors: true,
      heard: ["2023-12-06", "2023-12-13", "2023-12-20", "2023-12-27"],
      phaseB: "done",
      progress: { doneWeeks: 4, hoursLeft: 0, skippedWeeks: 1, totalWeeks: 5 },
      skippedAt: NOW.toISOString(),
    });
  });

  it("a week that fails once and then succeeds clears its recorded failure", async (): Promise<void> => {
    setSettings({ backfillFrom: FROM });
    await rm(STATE, { force: true });
    setSystemTime(NOW);
    const once = madeUp({
      hear: (window: { from: string }): Promise<void> =>
        window.from === "2024-01-03"
          ? Promise.reject(new Error("transient"))
          : Promise.resolve(),
    });
    await expect(backfill(NOW, once.steps)).rejects.toThrow("transient");
    expect(readBackfillState()?.failed?.["2024-01-03"]?.attempts).toBe(1);
    await backfill(NOW, madeUp().steps);
    expect(readBackfillState()?.failed).toBeUndefined();
    expect(readBackfillState()?.weeks["2024-01-03"]).toBeDefined();
  });
});

it("subscription turns yield at saved calls without consuming retries or keeping the lock", async () => {
  setSettings({ backfillEngine: "codex", backfillFrom: FROM });
  writeJson(STATE, done(...WEEKS.slice(1)));
  const calls: string[] = [];
  const { steps } = madeUp({
    episodes: (_, limit) => {
      expect(limit).toBe(1);
      if (calls.length) return Promise.resolve({ calls: 0, failed: 0 });
      calls.push("episodes");
      return Promise.resolve({ calls: 1, failed: 0 });
    },
    extract: (_, limit) => {
      expect(limit).toBe(1);
      if (calls.length > 1) return Promise.resolve({ calls: 0, failed: 0 });
      calls.push("extract");
      return Promise.resolve({ calls: 1, failed: 0 });
    },
    summaries: (_, engine) => {
      expect(engine).toBe("codex");
      calls.push("summary");
      return Promise.resolve(calls.length === 4);
    },
  });
  try {
    for (let turn = 1; turn <= 4; turn++) {
      await backfill(NOW, steps);
      expect(calls).toHaveLength(turn);
      expect(isLocked()).toBe(false);
      expect(readBackfillState()?.failed).toBeUndefined();
      expect(readBackfillState()?.phaseB).toBe(turn === 4 ? "done" : undefined);
      expect(Object.keys(readBackfillState()?.weeks ?? {})).toHaveLength(
        WEEKS.length - Number(turn < 3)
      );
    }
  } finally {
    setSettings({ backfillEngine: null });
  }
});

it("a changed history selection cannot spend on the previous admission", async () => {
  setSettings({ backfillEngine: "openrouter", backfillFrom: FROM });
  writeJson(STATE, done());
  const run = madeUp({
    canStart: (_, engine) => {
      expect(engine).toBe("openrouter");
      setSettings({ backfillEngine: "codex" });
      return Promise.resolve(true);
    },
  });
  try {
    await backfill(NOW, run.steps);
    expect(run.heard).toEqual([]);
    expect(readBackfillState()?.failed).toBeUndefined();
    expect(isLocked()).toBe(false);
  } finally {
    setSettings({ backfillEngine: null });
  }
});

it("fresh headroom drains 60 saved units in one turn, with the lock free and a new check before each", async () => {
  setSettings({ backfillEngine: "codex", backfillFrom: FROM });
  writeJson(STATE, done(...WEEKS.slice(1)));
  const started = clock().getTime();
  let checks = 0;
  let count = 0;
  const unit = () => {
    count++;
    setSystemTime(new Date(started + count * 10_000));
  };
  const { steps } = madeUp({
    canStart: () => {
      expect(isLocked()).toBe(false);
      checks++;
      return Promise.resolve(true);
    },
    episodes: (_, limit) => {
      expect(limit).toBe(1);
      if (count >= 20) return Promise.resolve({ calls: 0, failed: 0 });
      unit();
      return Promise.resolve({ calls: 1, failed: 0 });
    },
    extract: (_, limit) => {
      expect(limit).toBe(1);
      if (count >= 40) return Promise.resolve({ calls: 0, failed: 0 });
      unit();
      return Promise.resolve({ calls: 1, failed: 0 });
    },
    summaries: () => {
      if (count === 60) return Promise.resolve(true);
      unit();
      return Promise.resolve(false);
    },
  });
  try {
    await backfill(NOW, steps);
    expect(count).toBe(60);
    expect(checks).toBe(62);
    expect(readBackfillState()?.weeks[FROM]).toBe(400);
    expect(clock().getTime() - started).toBeLessThan(11 * MIN);
    expect(readBackfillState()?.phaseB).toBe("done");
  } finally {
    setSystemTime();
    setSettings({ backfillEngine: null });
  }
});

it("a lost reading or reserve hold stops the next unit until another turn, without marking a week failed", async () => {
  setSettings({ backfillEngine: "claude", backfillFrom: FROM });
  try {
    for (const next of [false, "unknown"] as const) {
      writeJson(STATE, done(...WEEKS.slice(1)));
      let checks = 0;
      let units = 0;
      const { steps } = madeUp({
        canStart: () => Promise.resolve(++checks === 1 ? true : next),
        episodes: () => {
          units++;
          return Promise.resolve({ calls: 1, failed: 0 });
        },
      });
      await backfill(NOW, steps);
      expect(units).toBe(1);
      expect(checks).toBe(2);
      expect(readBackfillState()?.failed).toBeUndefined();
      expect(isLocked()).toBe(false);
    }
  } finally {
    setSettings({ backfillEngine: null });
  }
});

it("a failed summary stays due without repeatedly spending the rest of the turn", async () => {
  setSettings({ backfillEngine: "codex", backfillFrom: FROM });
  writeJson(STATE, done(...WEEKS));
  let calls = 0;
  const { steps } = madeUp({
    canStart: () => Promise.resolve(true),
    summaries: () => {
      calls++;
      return Promise.resolve("failed" as const);
    },
  });
  try {
    await backfill(NOW, steps);
    expect(calls).toBe(1);
    expect(readBackfillState()?.phaseB).toBeUndefined();
  } finally {
    setSettings({ backfillEngine: null });
  }
});

it("a pause mid-week survives repeated turns without a failed week, then resumes", async () => {
  setSettings({ backfillFrom: FROM });
  rmSync(STATE, { force: true });
  const paused = madeUp({
    episodes: () =>
      Promise.reject(
        Object.assign(new Error("waiting"), { name: "model_paused" })
      ),
  });
  for (let n = 0; n < 6; n += 1) await backfill(NOW, paused.steps);
  expect(readBackfillState()?.failed).toBeUndefined();
  expect(readBackfillState()?.weeks).toEqual({});
  const resumed = madeUp();
  await backfill(NOW, resumed.steps);
  expect(resumed.heard[0]).toBe("2024-01-03");
});

it("waits for a missing history engine and resumes on its explicit replacement", async () => {
  const saved = settings();
  const prior = done(NEWEST_FIRST[0] ?? "");
  writeJson(STATE, prior);
  const run = madeUp();
  const admission = spyOn(run.steps, "canStart");
  try {
    setSettings({ backfillEngine: "missing-plugin", backfillFrom: FROM });
    await backfill(NOW, run.steps);
    expect(admission).not.toHaveBeenCalled();
    expect(readBackfillState()).toEqual(prior);
    setSettings({ engine: "missing-plugin", backfillEngine: "claude" });
    await backfill(NOW, run.steps);
    expect(run.heard).toEqual(NEWEST_FIRST.slice(1));
  } finally {
    setSettings({
      engine: saved.engine ?? null,
      backfillEngine: saved.backfillEngine ?? null,
      backfillFrom: saved.backfillFrom ?? null,
    });
  }
});
