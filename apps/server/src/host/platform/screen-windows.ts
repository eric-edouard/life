import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { exec } from "../../core/proc";

/** A helper of apps/windows-screen beside `life.exe`; none in a checkout, nor in a package built off Windows. */
export const helperBesideLife = (
  name: "life-listen.exe" | "life-screen.exe"
) => {
  const helper = join(dirname(process.execPath), name);
  return existsSync(helper) ? helper : undefined;
};

export const screenHelperOnWindows = () => helperBesideLife("life-screen.exe");

/**
 * Lifts what a view ended with the whole service left down: stopping the service kills its helper with it, so nothing
 * else would. Bounded and never thrown: a start, a stop and an update go on without it.
 */
export function letGoOfScreenOnWindows(helper = screenHelperOnWindows()) {
  if (helper === undefined) {
    return;
  }
  try {
    const { exitCode } = Bun.spawnSync([helper, "release"], {
      stderr: "ignore",
      stdout: "ignore",
      timeout: 2000,
      windowsHide: true,
    });
    if (exitCode !== 0) {
      throw new Error(`life-screen release: ${exitCode ?? "timeout"}`);
    }
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "windows.screen-release" });
  }
}

/** What `life-screen lock` said (pure): anything but its plain yes or no is no answer. */
export const isWindowsLockedOf = ({
  code,
  stdout,
}: {
  code: number;
  stdout: string;
}) =>
  code === 0 && /^(?:true|false)$/u.test(stdout.trim())
    ? stdout.trim() === "true"
    : null;

/** Whether the session is locked now, or null when Windows gives no answer (never taken for unlocked). */
export const readIsLockedOnWindows = async () => {
  const helper = screenHelperOnWindows();
  return helper === undefined
    ? null
    : isWindowsLockedOf(await exec([helper, "lock"], { timeout: 5000 }));
};
