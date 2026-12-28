import { existsSync } from "node:fs";
import { join } from "node:path";

import { MACHINE_DIR } from "../../core/platform";
import { hostPlatform } from "./host-platform";

/** The file that marks this Mac as a helper of another one (`watcher/satellite-store.ts` writes it). */
export const satelliteConfigPath = (satelliteRoot: string): string =>
  join(satelliteRoot, "config.json");

/** The file that marks this computer as parked after a move (`backups/move-lease.ts` writes it). */
export const parkedStatePath = (machineDir = MACHINE_DIR): string =>
  join(machineDir, "move-parked.json");

export type NonHostRole = "helper" | "parked";

/**
 * Returns why this Mac must not run host services (`"helper"` or `"parked"`), or `undefined` when it may host.
 * Checks marker file presence using the existing path helpers so Swift (`MacRole.at`) and the server agree even
 * when a marker file is damaged (never starting a host on a damaged marker). Windows hosts are unaffected.
 */
export function nonHostRole(
  machineDir: string = MACHINE_DIR,
  enabled: boolean = hostPlatform.supportsLocalMacPairing
): NonHostRole | undefined {
  if (!enabled) {
    return undefined;
  }
  if (existsSync(satelliteConfigPath(join(machineDir, "satellite")))) {
    return "helper";
  }
  if (existsSync(parkedStatePath(machineDir))) {
    return "parked";
  }
  return undefined;
}
