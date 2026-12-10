import { join } from "node:path";
import process from "node:process";

/**
 * Runs the calling script inside `tools/heavy.sh`'s lane (three default jobs, one per other lane), waiting for its turn:
 * unless it already runs in one (`HEAVY_HELD`), it runs itself again there and exits with that run's code. Every heavy
 * script (the check, Swift and Xcode builds, simulators) calls it first, so none runs outside the lane.
 */
export async function inHeavyLane(lane = "") {
  if (process.env.HEAVY_HELD) {
    return;
  }
  const run = Bun.spawn(
    [
      join(import.meta.dir, "../../tools/heavy.sh"),
      process.execPath,
      ...process.argv.slice(1),
    ],
    {
      env: { ...process.env, HEAVY_LANE: lane },
      stdio: ["inherit", "inherit", "inherit"],
    }
  );
  process.exit(await run.exited);
}
