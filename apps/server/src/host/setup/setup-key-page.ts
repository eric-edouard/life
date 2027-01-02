import { isPhoneDueRecoveryKey } from "../connector/oauth-store";
import {
  isBackupKeyUnsaved,
  isKeyWaitingForPairing,
} from "../platform/backup-target";
import { readSetupCursor } from "./setup-cursor";

/**
 * Whether setup must show the backup's key for him to save: never while a phone is about to keep it by itself. A backup
 * that landed after Windows' setup ended waits for no phone (the Mac window keeps its own end: `Setup.isKeyLeftBehind`).
 */
export const mustSetupShowKey = (machineDir?: string): boolean =>
  isBackupKeyUnsaved() &&
  !isPhoneDueRecoveryKey() &&
  (!isKeyWaitingForPairing() || readSetupCursor(machineDir) === "done");
