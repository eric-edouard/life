import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SECOND } from "../../core/clock";
import { held } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { untilAnswers } from "../../core/proc";

// The profile of a browser that keeps nothing: a folder of its own in the temporary one, deleted once its browser is
// stopped. What a Life that was stopped or crashed left goes at the gateway's next start (`forgetLeftProfiles`).

/** `sign-in` too: what site sign-ins left before they marked theirs. */
const PROFILE = /^life-(?:browser|sign-?in)-/u;
/** In a profile, the pid of the Life that made it, read as a lock (`held`). */
const MADE_BY = "life.pid";

/** A new throwaway profile, marked as this process's. */
export function makeThrowawayProfile(use: "browser" | "signin"): string {
  const profile = mkdtempSync(join(tmpdir(), `life-${use}-`));
  writeFileSync(join(profile, MADE_BY), String(process.pid));
  return profile;
}

/**
 * Deletes a profile whose browser was stopped. The browser's last processes let go of its files a moment after it, so it is
 * asked again for 10 s; what still can't go is logged and left to `forgetLeftProfiles`, never its user's failure.
 */
export async function deleteThrowawayProfile(profile: string): Promise<void> {
  try {
    // First, so that a later look takes this profile for a left one.
    rmSync(join(profile, MADE_BY), { force: true });
    await untilAnswers(
      async () => {
        await rm(profile, { force: true, recursive: true });
        return true;
      },
      "The browser's folder",
      10 * SECOND,
      250
    );
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "throwaway-profile.delete" });
  }
}

/** Deletes each profile whose Life is gone: its browser closed with Life's end of the pipe. Never throws. */
export async function forgetLeftProfiles(parent = tmpdir()): Promise<void> {
  try {
    const profiles = (await readdir(parent))
      .filter((name) => PROFILE.test(name))
      .map((name) => join(parent, name))
      .filter((profile) => held(join(profile, MADE_BY)) === null);
    for (const profile of profiles) {
      await deleteThrowawayProfile(profile);
    }
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "throwaway-profile.left" });
  }
}

/** Stops a browser: asked first, killed when it is still there after 5 s. */
export async function stopBrowser(
  browser: ChildProcess,
  exited: Promise<void>
): Promise<void> {
  for (const how of ["SIGTERM", "SIGKILL"] as const) {
    browser.kill(how);
    const isGone = await Promise.race([
      exited.then(() => true),
      Bun.sleep(5 * SECOND).then(() => false),
    ]);
    if (isGone) {
      return;
    }
  }
}
