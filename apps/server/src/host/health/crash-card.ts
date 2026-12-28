import { MIN } from "../../core/clock";
import type { LogEvent } from "../../core/log";
import type { Card } from "./card";
import { firstOf } from "./card";

// The status card "Crashes": Life's helpers crashing (`main`'s catch, host/cli.ts, logs each as a `run.error` of step
// `crash`), and an agent service tick's step failing (logged once per failure, of step `agent-service.tick.<name>`). Red on a crash loop now ("looping"), amber after one earlier in the day ("looped") or any crash. The tick's
// alert takes either: one going on is broken setup (`redCards`), one that ended unseen is told once, keyed to its own day (`pastCards`, `alertKeyOf`).

type ErrorLine = Pick<LogEvent, "at" | "kind" | "step"> & {
  command?: unknown;
};

/** The prefix of an agent service tick step's name in its error line. */
export const TICK_STEP = "agent-service.tick.";

/** A helper's crash, or an agent service tick's step failing: its log line. */
const isCrash = (e: ErrorLine) =>
  e.kind === "run.error" &&
  (e.step === "crash" || e.step.startsWith(TICK_STEP));
/** This many crashes within half an hour (the nightly tick's beat) are a crash loop. */
const CRASH_LOOP_AT = 5;
const CRASH_LOOP_MS = 30 * MIN;
const LOOPING = "looping";
/** A loop earlier in the day, over now. */
const LOOPED = "looped";

/** The crashes of the latest crash loop among `crashes` (oldest first): its window ends at its last crash. */
function latestLoopOf<T extends ErrorLine>(crashes: T[]): T[] {
  let [from, to, start] = [0, 0, 0];
  for (const [i, last] of crashes.entries()) {
    while (
      Date.parse(last.at) - Date.parse(crashes[start]?.at ?? "") >=
      CRASH_LOOP_MS
    ) {
      start += 1;
    }
    if (i + 1 - start >= CRASH_LOOP_AT) {
      [from, to] = [start, i + 1];
    }
  }
  return crashes.slice(from, to);
}

/** The crash card after a crash loop in the day, now or over: he is told either way (`redCards`, `pastCards`). */
export const isCrashLoopCard = (c: Pick<Card, "id" | "word">) =>
  c.id === "crashes" && (c.word === LOOPING || c.word === LOOPED);

/** The card from the run errors of the last day (`errorsToday`), oldest first, at `now`. */
export function crashCard(errors: ErrorLine[], now: number): Card {
  const crashes = errors.filter(isCrash);
  const recent = crashes.filter((e) => now - Date.parse(e.at) < CRASH_LOOP_MS);
  const loop = recent.length >= CRASH_LOOP_AT ? recent : latestLoopOf(crashes);
  const commands = [
    ...new Set(
      loop.map(({ command }) =>
        command === "agent-service" ? "Agent service" : String(command)
      )
    ),
  ].join(", ");
  const last = crashes.at(-1);
  return {
    ...firstOf(
      [loop === recent, { tone: "bad", word: LOOPING }],
      [loop.length > 0, { tone: "warn", word: LOOPED }],
      [
        last !== undefined,
        { tone: "warn", word: `${crashes.length} in a day` },
      ],
      [true, { tone: "ok", word: "none" }]
    ),
    at: loop.at(-1)?.at ?? last?.at ?? null,
    group: "capture",
    headline:
      loop.length > 0
        ? `${commands} crashed ${loop.length} times in 30 min`
        : `${crashes.length} crashes in a day`,
    id: "crashes",
    name: "Crashes",
  };
}
