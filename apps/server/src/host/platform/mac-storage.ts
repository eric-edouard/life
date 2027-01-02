import { existsSync, readFileSync } from "node:fs";
import { release } from "node:os";

import { z } from "zod";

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

export function storageMountLineOf(uuid: string) {
  if (!z.guid().safeParse(uuid).success) return undefined;
  return `UUID=${uuid} none apfs rw,noauto,nobrowse`;
}

/** Whether macOS shows its own password window for this volume after each restart: Life's line in `fstab` stops it. */
export function asksAtRestart(uuid: string, fstab = "/etc/fstab") {
  const line = storageMountLineOf(uuid);
  if (line === undefined) return false;
  try {
    return !readFileSync(fstab, "utf-8").split("\n").includes(line);
  } catch {
    // Most Macs have no such file. One that can't be read would hide the line, and nothing is asked for a guess.
    return !existsSync(fstab);
  }
}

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
