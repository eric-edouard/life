import { basename } from "node:path";
import { SECOND } from "../core/clock";
import { onFileChange } from "../core/file-trigger";
import { DECISIONS } from "../memory/decisions/agent-question-lines";
import { INSTRUCTIONS } from "../memory/instructions";
import {
  CORRECTIONS,
  LEDGER,
  MATTER_LOG,
  MATTER_VERSIONS,
  MEMORY,
} from "../memory/memory-files";

/**
 * The files the desk's tick finds new work in, all in `memory/` (their writers: the gateway, the watcher, the night,
 * the CLI, the door); every other input of the tick (paused imports, session records, spending, the home arrival)
 * waits for the fallback.
 */
const DESK_INPUTS = new Set(
  [
    MATTER_LOG,
    MATTER_VERSIONS,
    CORRECTIONS,
    DECISIONS,
    INSTRUCTIONS,
    LEDGER,
  ].map((p) => basename(p))
);

/** How often: the fallback tick, the messages' poll, and how long a write settles before its tick (also the least time between a tick and the next a write starts; a fallback tick for a missed write runs at once). */
export const EVERY = { poll: 30 * SECOND, settle: 250, tick: 5 * SECOND };

/**
 * The desk's ticks (a trigger, `onFileChange`): one when a write to one of its inputs settles (his answer, an ask, a
 * correction…, by any process), one every 5 s anyway (the fallback, counting what the trigger missed), one at start;
 * never two at once. `isPollDue` once 30 s passed since the last poll tick, whatever woke it (monotonic time). Returns
 * its stop.
 */
export function tickOnWrites(
  tickOnce: (isPollDue: boolean) => Promise<void>,
  every = EVERY,
  dir = MEMORY
) {
  let lastPoll = Number.NEGATIVE_INFINITY;
  return onFileChange({
    debounceMs: every.settle,
    dir,
    fallbackMs: every.tick,
    job: "desk",
    named: (n) => DESK_INPUTS.has(n),
    run: () => {
      const now = performance.now();
      const isPollDue = now - lastPoll >= every.poll;
      if (isPollDue) {
        lastPoll = now;
      }
      return tickOnce(isPollDue);
    },
  });
}
