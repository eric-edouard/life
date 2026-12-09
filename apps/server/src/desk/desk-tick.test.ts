import { afterEach, expect, setSystemTime, test } from "bun:test";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { clock as lifeClock, MIN } from "../core/clock";
import { logEvents, logFileOf } from "../core/log";
import { crashCard, TICK_STEP } from "../host/status/crash-card";
import { DECISIONS } from "../memory/decisions/agent-question-lines";
import { runSteps, tickOnWrites } from "./desk-tick";

// Regression case: desk-ticks-on-his-answer. His answer started its turn only at the clock's next tick (p50 4 s).

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) {
    stop();
  }
});

const until = async (done: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) {
    // biome-ignore lint/performance/noAwaitInLoops: waiting on a real watch
    await Bun.sleep(10);
  }
};

/** The desk's trigger on a fresh memory folder, its fallback a minute away, its poll's clock `clock.at`, counting its ticks. */
async function started(clock = { at: 0 }) {
  const dir = mkdtempSync(join(tmpdir(), "desk-ticks-"));
  const answers = join(dir, basename(DECISIONS));
  const ticks: boolean[] = [];
  stops.push(
    tickOnWrites(
      (isPollDue) => {
        ticks.push(isPollDue);
        return Promise.resolve();
      },
      { poll: MIN, settle: 50, tick: MIN },
      dir,
      () => clock.at
    )
  );
  await Bun.sleep(200);
  return { answers, dir, ticks };
}

test("desk-ticks-on-his-answer: his answer written to decisions ticks the desk at once, not at the clock", async () => {
  const { answers, ticks } = await started();
  expect(ticks).toEqual([true]);
  appendFileSync(answers, '{"kind":"answer"}\n');
  await until(() => ticks.length === 2);
  expect(ticks).toEqual([true, false]);
});

test("a file that is none of its inputs ticks nothing", async () => {
  const { dir, ticks } = await started();
  appendFileSync(join(dir, "units.jsonl"), "{}\n");
  await Bun.sleep(400);
  expect(ticks).toEqual([true]);
});

test("the messages' poll is due by time since the last poll, whatever woke the tick", async () => {
  const clock = { at: 0 };
  const { answers, ticks } = await started(clock);
  await until(() => ticks.length === 1);
  appendFileSync(answers, "{}\n");
  await until(() => ticks.length === 2);
  // The poll's clock is moved, never waited on: a loaded Mac ran the real one late (#2481).
  clock.at = MIN;
  // On a loaded Mac one write can arrive as two events past the settle: count from the ticks so far.
  const before = ticks.length;
  appendFileSync(answers, "{}\n");
  await until(() => ticks.length === before + 1);
  expect(ticks.slice(0, 2)).toEqual([true, false]);
  expect(ticks.slice(2, before)).not.toContain(true);
  expect(ticks.at(-1)).toBe(true);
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
