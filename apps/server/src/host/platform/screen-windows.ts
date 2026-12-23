import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { exec } from "../../core/proc";

/** `life-screen.exe` beside `life.exe` (apps/windows-screen); none in a checkout, nor in a package built off Windows. */
export const screenHelperOnWindows = () => {
  const helper = join(dirname(process.execPath), "life-screen.exe");
  return existsSync(helper) ? helper : undefined;
};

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
