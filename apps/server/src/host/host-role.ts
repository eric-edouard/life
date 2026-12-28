import { join } from "node:path";

import { MACHINE_DIR } from "../core/platform";
import { readParkedState } from "./backups/move-lease";
import { hostPlatform } from "./platform/host-platform";
import { readSatelliteConfig } from "./watcher/satellite-store";

export type NonHostRole = "helper" | "parked";

/**
 * Returns why this Mac must not run host services (`"helper"` or `"parked"`), or `undefined` when it may host.
 * Reuses the existing marker readers (`readSatelliteConfig`, `readParkedState`). Windows hosts are unaffected.
 */
export function nonHostRole(
  machineDir: string = MACHINE_DIR,
  enabled: boolean = hostPlatform.supportsLocalMacPairing
): NonHostRole | undefined {
  if (!enabled) {
    return undefined;
  }
  if (readSatelliteConfig(join(machineDir, "satellite")) !== undefined) {
    return "helper";
  }
  if (readParkedState(machineDir) !== undefined) {
    return "parked";
  }
  return undefined;
}
