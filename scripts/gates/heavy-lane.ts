import { join } from "node:path";
import process from "node:process";

const STALE_CHECK_PASS = 75;

const runInLane = (lane: string, isPriority = false): Promise<number> =>
  Bun.spawn(
    [
      join(import.meta.dir, "../../tools/heavy.sh"),
      process.execPath,
      ...process.argv.slice(1),
    ],
    {
      env: {
        ...process.env,
        HEAVY_LANE: lane,
        ...(isPriority ? { HEAVY_PRIORITY: "1" } : {}),
      },
      stdio: ["inherit", "inherit", "inherit"],
    }
  ).exited;

/**
 * Runs the calling script inside `tools/heavy.sh`'s lane (one heavy job at a time: default, sim or mac), waiting for its turn:
 * unless it already runs in one (`HEAVY_HELD`), it runs itself again there and exits with that run's code. Every heavy
 * script (the check, Swift and Xcode builds, simulators) calls it first, so none runs outside the lane.
 */
async function inHeavyLane(
  lane = "",
  stalePassLane?: "" | "land",
  options?: { priority?: boolean }
) {
  if (process.env.HEAVY_HELD !== undefined && process.env.HEAVY_HELD !== "") {
    return;
  }
  const isPriority = options?.priority === true;
  let code = await runInLane(lane, isPriority);
  // Only the check launcher retries. The light scheduler's exit trap has released its lock.
  if (
    lane === "light" &&
    stalePassLane !== undefined &&
    code === STALE_CHECK_PASS
  ) {
    code = await runInLane(stalePassLane, isPriority);
  }
  process.exit(code);
}

export { inHeavyLane, STALE_CHECK_PASS };
