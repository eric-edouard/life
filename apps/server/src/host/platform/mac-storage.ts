import { existsSync } from "node:fs";
import { release } from "node:os";

import { LIFE_STATE_DIR } from "../../core/paths";
import {
  APP_FOLDERS,
  APP_MACHINE_DIR,
  MACHINE_DIR,
  MOVE_PARKED_FILE,
  isMoveSuppressedOnDisk,
  isMac,
} from "../../core/platform";

export const canUseMacStorage = () =>
  isMac &&
  LIFE_STATE_DIR === APP_FOLDERS.state &&
  MACHINE_DIR === APP_MACHINE_DIR &&
  !existsSync(MOVE_PARKED_FILE) &&
  !isMoveSuppressedOnDisk();

/** Before macOS 26 (Darwin 25), macOS asks for an administrator at every mount, even with Life's fstab line. */
export const canMountUnattended = (darwin = release()) =>
  Number.parseInt(darwin, 10) >= 25;

// A server process cannot outlive this boot. Read only once, and only after a swap.
let boot: string | undefined;
export function currentBoot() {
  if (boot !== undefined) return boot;
  const result = Bun.spawnSync(
    ["/usr/sbin/sysctl", "-n", "kern.bootsessionuuid"],
    { timeout: 1000, stderr: "ignore" }
  );
  if (result.success) boot = result.stdout.toString().trim().toUpperCase();
  return boot;
}
