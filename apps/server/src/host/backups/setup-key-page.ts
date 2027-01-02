import { isPhoneDueRecoveryKey } from "../connector/oauth-store";
import {
  isBackupKeyUnsaved,
  isKeyWaitingForPairing,
} from "../platform/backup-target";

/** Whether setup must show the backup's key for him to save: never while a phone is about to keep it by itself. */
export const mustSetupShowKey = (): boolean =>
  isBackupKeyUnsaved() && !isKeyWaitingForPairing() && !isPhoneDueRecoveryKey();
