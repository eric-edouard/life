import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { MIN } from "../core/clock";
import { DECISIONS } from "../memory/decisions/agent-question-lines";
import { tickOnWrites } from "./desk-tick";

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
