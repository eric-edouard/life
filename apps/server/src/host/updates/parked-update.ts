import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";

import { whileBusy, writeJson } from "../../core/files";
import { hostUpdateDirOf } from "../../core/host-update-dir";
import { LIFE_STATE_DIR } from "../../core/paths";
import { reportParkedUpdate } from "./host-update-report";
import {
  isParkedPhase,
  readActiveRecoveryTransaction,
} from "./recovery-handshake";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Concurrent Windows readers briefly block atomic renameSync with EPERM/EBUSY. */
export const writeJsonRetried = (path: string, value: unknown): void =>
  whileBusy(() => writeJson(path, value));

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
  const folder = hostUpdateDirOf(stateDir);
  if (parked.old === running) {
    // The previous version still runs: that release failed here, so it isn't offered again as if new.
    writeJsonRetried(join(folder, "refused.json"), {
      old: parked.old,
      target: parked.target,
    });
  }
  const attempt = join(folder, parked.id);
  mkdirSync(attempt, { recursive: true });
  whileBusy(() =>
    renameSync(
      join(folder, "transaction.json"),
      join(attempt, "transaction.json")
    )
  );
}
