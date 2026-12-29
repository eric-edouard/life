import { MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { exec, execOk } from "../../core/proc";
import {
  type HelperFollow,
  readHelperFollow,
  readHelperUpdateState,
  readSatelliteToken,
  SATELLITE_ROOT,
  writeHelperFollow,
} from "./satellite-store";

// The collector looks after Life.app on a helper Mac: Life installs the host's version (HelperUpdates.swift), and this
// notices when it does not. It opens a Life that is not running and never quits or signals one that is: he may be using
// it, or it may be installing.

/** A live Life says something at least every 15 minutes, or every 5 while a download moves. */
const SILENT_MS = 30 * MIN;
/** Two looks further apart than this: the Mac slept, and Life with it. */
const SLEPT_MS = 10 * MIN;
const MAX_OPENS = 3;

export interface LifeApp {
  isRunning: () => Promise<boolean>;
  open: () => Promise<void>;
}

const APP = "/Applications/Life.app";
export const LIFE_APP: LifeApp = {
  isRunning: async () => {
    // His own only: Unlock's daemon is the same program, run by root.
    const { code } = await exec(
      [
        "/usr/bin/pgrep",
        "-U",
        String(process.getuid?.()),
        "-f",
        `^${APP}/Contents/MacOS/Life( |$)`,
      ],
      { timeout: 10 * SECOND }
    );
    if (code !== 0 && code !== 1) {
      throw new Error(`pgrep ended with ${code}`);
    }
    return code === 0;
  },
  // In the background and marked as a machine's launch: no window (`LaunchArgument.byMachine`, MacRecovery).
  open: async () => {
    await execOk(["/usr/bin/open", "-g", APP, "--args", "--by-machine"], {
      timeout: 20 * SECOND,
    });
  },
};

/** One look while `target` is due. `saidAt` is when Life last reported on it to this pairing. */
export function stepHelperFollow({
  clientId,
  isRunning,
  now,
  prior,
  saidAt,
  target,
}: {
  clientId: string;
  isRunning: boolean;
  now: Date;
  prior: HelperFollow | undefined;
  saidAt: string | undefined;
  target: string;
}): { next: HelperFollow; shouldOpen: boolean } {
  const at = now.toISOString();
  const ageOf = (then: string) => now.getTime() - Date.parse(then);
  const kept =
    prior?.clientId === clientId && prior.target === target
      ? prior
      : { isStuck: false, lookedAt: at, opens: 0, since: at };
  const gap = ageOf(kept.lookedAt);
  const next = {
    clientId,
    isStuck: kept.isStuck,
    lookedAt: at,
    opens: kept.opens,
    since: gap < 0 || gap > SLEPT_MS ? at : kept.since,
    target,
  };
  const saidAge = saidAt === undefined ? Infinity : ageOf(saidAt);
  if (saidAge >= 0 && saidAge < SILENT_MS) {
    return { next: { ...next, isStuck: false }, shouldOpen: false };
  }
  if (ageOf(next.since) < SILENT_MS) {
    return { next, shouldOpen: false };
  }
  if (isRunning || next.opens >= MAX_OPENS) {
    return { next: { ...next, isStuck: true }, shouldOpen: false };
  }
  return {
    next: { ...next, opens: next.opens + 1, since: at },
    shouldOpen: true,
  };
}

/** Looks once whether Life follows its host, and opens it when it should have but is not running. */
export async function lookAfterLifeApp({
  app,
  now,
  readTarget,
  root = SATELLITE_ROOT,
}: {
  app: LifeApp;
  now: () => Date;
  /** The version Life may install now; none while paused, disconnected or up to date. */
  readTarget: () => string | undefined;
  root?: string;
}): Promise<void> {
  if (readTarget() === undefined) {
    return;
  }
  const isRunning = await app.isRunning().catch((error: unknown) => {
    log("run.error", { ...errorOf(error), step: "satellite.lifeApp" });
    // Unknown is never opened, and still reported once it is overdue.
    return true;
  });
  // All read after that wait: he may have paused or disconnected, or Life spoken, meanwhile.
  const target = readTarget();
  const clientId = readSatelliteToken(root)?.clientId;
  if (target === undefined || clientId === undefined) {
    return;
  }
  const said = readHelperUpdateState(root);
  const { next, shouldOpen } = stepHelperFollow({
    clientId,
    isRunning,
    // Read after the report: one written during the wait must not look like it came from the future.
    now: now(),
    prior: readHelperFollow(root),
    saidAt:
      said?.clientId === clientId && said.target === target
        ? said.at
        : undefined,
    target,
  });
  // Kept before it opens: a collector that ends here has still used one of its tries.
  writeHelperFollow(next, root);
  if (shouldOpen) {
    log("satellite.life_opened", { opens: next.opens, target });
    await app.open();
  }
}
