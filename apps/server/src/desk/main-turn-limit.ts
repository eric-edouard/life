import { MIN } from "../core/clock";
import type { Run, RunEnd, Runtime } from "./runtimes/contract";

// The main session's turn limit (`main-session.ts`): one ask's turn never holds the next for long.

/** How long one ask's turn may run: past it, its run is cancelled, the entry ends with `COULD_NOT_FINISH` and the next ask runs. */
const MAIN_TURN_LIMIT = 5 * MIN;
const COULD_NOT_FINISH = "I couldn't finish that.";
/** How long a cancelled run has to end before its session is stopped. */
const STOP_WAIT = 30_000;

/**
 * How run `run` ends: past `limit` it is cancelled (`Runtime.cancel`), and when that does not end it within `stopWait`,
 * its session is stopped (`Runtime.stop`); either way it ends `COULD_NOT_FINISH` and the next ask runs.
 */
export async function endWithinLimitTracked(
  runtime: Pick<Runtime, "cancel" | "stop">,
  run: Run & { ref: string },
  limit = MAIN_TURN_LIMIT,
  stopWait = STOP_WAIT
): Promise<{ end: RunEnd; isEndedSettled: boolean }> {
  const within = (ms: number) =>
    Promise.race([run.ended, Bun.sleep(ms).then(() => null)]);
  const end = await within(limit);
  if (end) {
    return { end, isEndedSettled: true };
  }
  await runtime.cancel(run.ref).catch(() => undefined);
  let cancelled = await within(stopWait);
  if (!cancelled) {
    await runtime.stop(run.ref).catch(() => undefined);
    cancelled = await within(stopWait);
  }
  return {
    end: { ...cancelled, ok: false, why: COULD_NOT_FINISH },
    isEndedSettled: cancelled !== null,
  };
}

export async function endWithinLimit(
  runtime: Pick<Runtime, "cancel" | "stop">,
  run: Run & { ref: string },
  limit = MAIN_TURN_LIMIT,
  stopWait = STOP_WAIT
) {
  return (await endWithinLimitTracked(runtime, run, limit, stopWait)).end;
}
