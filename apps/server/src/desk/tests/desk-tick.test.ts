import { afterEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { clock as lifeClock, MIN } from "../../core/clock";
import { logEvents, logFileOf } from "../../core/log";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { crashCard, TICK_STEP } from "../../host/status/crash-card";
import { DECISIONS } from "../../memory/decisions/agent-question-lines";
import { scriptedWatch } from "../../test-data/file-trigger-test-watch";
import { runSteps, tickIfOn, tickOnWrites } from "../desk-tick";

// Regression case: desk-ticks-on-his-answer. His answer started its turn only at the clock's next tick (p50 4 s).

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) {
    stop();
  }
  mock.restore();
});

/** The desk's input events are scripted; real-watch delivery is covered in file-trigger.test.ts. */
async function started(clock = { at: 0 }) {
  const watch = scriptedWatch();
  const dir = mkdtempSync(join(tmpdir(), "desk-ticks-"));
  const ticks: boolean[] = [];
  let next = Promise.withResolvers<void>();
  stops.push(
    tickOnWrites(
      (isPollDue) => {
        ticks.push(isPollDue);
        next.resolve();
        return Promise.resolve();
      },
      { poll: MIN, settle: 0, tick: MIN },
      dir,
      () => clock.at
    )
  );
  await next.promise;
  const answer = async () => {
    next = Promise.withResolvers<void>();
    appendFileSync(join(dir, basename(DECISIONS)), "{}\n");
    watch.hear(basename(DECISIONS));
    await next.promise;
  };
  return { answer, ticks, watch };
}

test("desk-ticks-on-his-answer: his answer written to decisions ticks the desk at once, not at the clock", async () => {
  const { answer, ticks } = await started();
  expect(ticks).toEqual([true]);
  await answer();
  expect(ticks).toEqual([true, false]);
});

test("a file that is none of its inputs ticks nothing", async () => {
  const { ticks, watch } = await started();
  const timer = spyOn(globalThis, "setTimeout");
  watch.hear("units.jsonl");
  expect(timer).not.toHaveBeenCalled();
  expect(ticks).toEqual([true]);
});

test("desk-poll-clock-after-input: the messages' poll is due by time since the last poll, whatever woke the tick", async () => {
  const clock = { at: 0 };
  const { answer, ticks } = await started(clock);
  await answer();
  clock.at = MIN;
  await answer();
  await answer();
  expect(ticks).toEqual([true, false, true, false]);
});

test("desk-tick-step-throws: a step that throws is logged once and the rest still run; a failing guard runs nothing after it", async () => {
  const errors = () =>
    logEvents<{ at: string; kind: string; step: string }>(
      logFileOf(lifeClock().toISOString()),
      "run.error"
    ).filter((e) => e.step === `${TICK_STEP}test_boom`);
  const store: { isBusy: boolean } = { isBusy: true };
  const ran: string[] = [];
  const steps = [
    [
      "test_boom",
      () => {
        if (store.isBusy) {
          throw new Error("the store is busy");
        }
      },
    ],
    ["test_last", () => ran.push("last")],
  ] as const;
  await runSteps(steps);
  await runSteps(steps);
  // Once per failure, not every 5 s; the crash card shows it.
  expect(ran).toEqual(["last", "last"]);
  expect(errors()).toHaveLength(1);
  expect(crashCard(errors(), lifeClock().getTime()).tone).toBe("warn");
  store.isBusy = false;
  await runSteps(steps);
  expect(
    logEvents<{ step: string }>(
      logFileOf(lifeClock().toISOString()),
      "desk.step_recovered"
    ).map((e) => e.step)
  ).toContain(`${TICK_STEP}test_boom`);
  // His Stop (`applyAgentChanges`) failing wakes no agent he may have stopped: the tick ends there.
  const woken: string[] = [];
  await expect(
    runSteps([
      [
        "test_agent_changes",
        () => {
          throw new Error("no store");
        },
        true,
      ],
      ["test_wake_due", () => woken.push("wake")],
    ])
  ).rejects.toThrow("no store");
  expect(woken).toEqual([]);
});

test("desk-tick-step-fails-past-midnight: a step failing with the same error past UTC midnight logs once more, in the new day's log", async () => {
  const errorsOn = (day: string) =>
    logEvents<{ step: string }>(logFileOf(day), "run.error").filter(
      (e) => e.step === `${TICK_STEP}test_midnight`
    );
  const steps = [
    [
      "test_midnight",
      () => {
        throw new Error("still broken");
      },
    ],
  ] as const;
  try {
    setSystemTime(new Date("2031-05-01T23:59:00Z"));
    await runSteps(steps);
    await runSteps(steps);
    setSystemTime(new Date("2031-05-02T00:01:00Z"));
    await runSteps(steps);
    await runSteps(steps);
  } finally {
    setSystemTime();
  }
  // The crash card reads only today's log: a persistent failure stays on it.
  expect(errorsOn("2031-05-01")).toHaveLength(1);
  expect(errorsOn("2031-05-02")).toHaveLength(1);
});

test("settings-switches-preserve-config: a paused desk tick never reads or dispatches work", async () => {
  const before = readSettings();
  try {
    setSettings({ desk: { ...before.desk, off: true } });
    let reads = 0;
    await tickIfOn({
      get db(): never {
        reads += 1;
        throw new Error("paused desk touched its store");
      },
      runtimes: {},
    });
    expect(reads).toBe(0);
  } finally {
    writeSettings(SETTINGS, before);
  }
});
