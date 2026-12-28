import { existsSync } from "node:fs";
import { join } from "node:path";

import { MACHINE_DIR } from "../core/platform";
import { parkedStatePath } from "./backups/move-lease";
import { hostPlatform } from "./platform/host-platform";
import { satellitePaths } from "./watcher/satellite-store";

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
  if (existsSync(satellitePaths(join(machineDir, "satellite")).config)) {
    return "helper";
  }
  if (existsSync(parkedStatePath(machineDir))) {
    return "parked";
  }
  return undefined;
}
