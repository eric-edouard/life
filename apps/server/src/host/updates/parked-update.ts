import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";

import { writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { reportParkedUpdate } from "./host-update-report";
import {
  isParkedPhase,
  readActiveRecoveryTransaction,
} from "./recovery-handshake";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const isWindowsRenameBusy = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "EPERM" || error.code === "EBUSY" || error.code === "EACCES");

/** Concurrent Windows readers briefly block atomic renameSync with EPERM/EBUSY. */
export const writeJsonRetried = (path: string, value: unknown): void => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      writeJson(path, value);
      return;
    } catch (error) {
      if (attempt >= 5 || !isWindowsRenameBusy(error)) {
        throw error;
      }
      Bun.sleepSync(20 * (attempt + 1));
    }
  }
};

/**
 * Life runs again after a parked update (its admission passed): the journal joins its attempt's records, so the next
 * update is offered. Called only once admitted; until then the phone keeps showing that recovery needs attention.
 * An unreadable journal isn't this one's to move.
 */
export function clearParkedUpdate(
  running: string,
  stateDir = LIFE_STATE_DIR
): void {
  const parked = readActiveRecoveryTransaction(stateDir);
  if (!parked || !isParkedPhase(parked.phase) || !UUID.test(parked.id)) {
    return;
  }
  reportParkedUpdate(parked, stateDir);
  const folder = join(stateDir, "host-update");
  if (parked.old === running) {
    // The previous version still runs: that release failed here, so it isn't offered again as if new.
    writeJsonRetried(join(folder, "refused.json"), {
      old: parked.old,
      target: parked.target,
    });
  }
  const attempt = join(folder, parked.id);
  mkdirSync(attempt, { recursive: true });
  renameSync(
    join(folder, "transaction.json"),
    join(attempt, "transaction.json")
  );
}
