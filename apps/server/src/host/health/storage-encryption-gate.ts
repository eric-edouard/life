import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readJson } from "../../core/files";
import { readExistingHostId } from "../../core/host-lease";
import { isOn } from "../../core/outputs";
import { MACHINE_DIR } from "../../core/platform";
import { SECRETS } from "../../core/secret";
import { settings } from "../../core/settings";
import { readStore, storeFiles } from "../../voice-server/voice-store";
import { conversationsHeldIn } from "../../voice-server/voice-turns";
import { isBackupKeyUnsaved } from "../platform/backup-target";
import type { StorageEncryptionEligibilityInput } from "../platform/storage-encryption-windows";
import { readBackup } from "./backup-status";

// Single recovery-key gate for host storage encryption, used everywhere (`appAnswer`, Windows supervisor, CLI).

export interface VoiceBackupVerification {
  verifiedAt?: string;
  verifiedHostId?: string;
  verifiedSnapshot?: string;
  verifyError?: string;
}

/** Path where the voice server records its verified restic snapshot status (`voice-server/src/backup/restic.ts`). */
export const voiceBackupStatusFileOf = (machineDir = MACHINE_DIR): string =>
  join(machineDir, "voice", "voice-backup.json");

function isBackupVerifiedHere(
  record:
    | {
        verifiedAt?: string;
        verifiedHostId?: string;
        verifyError?: string;
      }
    | undefined,
  hostId: string | undefined
): boolean {
  return (
    typeof record?.verifiedAt === "string" &&
    record.verifiedAt.length > 0 &&
    record.verifyError === undefined &&
    hostId !== undefined &&
    record.verifiedHostId === hostId
  );
}

function hasReadableBackupKey(
  command?: string,
  keyPath = SECRETS.backupKey
): boolean {
  if (typeof command === "string" && command.length > 0) {
    return true;
  }
  if (!existsSync(keyPath)) {
    return false;
  }
  try {
    return readFileSync(keyPath, "utf8").trim().length > 0;
  } catch {
    return false;
  }
}

function hasLocalVoiceRecordings(): boolean {
  try {
    if (!existsSync(storeFiles().file)) {
      return false;
    }
    const store = readStore();
    try {
      return conversationsHeldIn(store).count > 0;
    } finally {
      store.close();
    }
  } catch {
    return false;
  }
}

/** Reads every fact the storage encryption recovery gate requires, from one place. */
export function readStorageEncryptionEligibility(
  options: {
    backupKeyPath?: string;
    hasVoiceRecordings?: () => boolean;
    machineDir?: string;
    voiceBackupFile?: string;
  } = {}
): StorageEncryptionEligibilityInput {
  const current = settings();
  const machineDir = options.machineDir ?? MACHINE_DIR;
  const hostId = readExistingHostId(machineDir);
  const backup = readBackup();
  const hasVoiceRecordings = (
    options.hasVoiceRecordings ?? hasLocalVoiceRecordings
  )();
  const voiceBackup = hasVoiceRecordings
    ? readJson<VoiceBackupVerification>(
        options.voiceBackupFile ?? voiceBackupStatusFileOf(machineDir)
      )
    : undefined;
  return {
    backupOn: isOn("backup") && Boolean(current.backup?.repository),
    hasBackupKey: hasReadableBackupKey(
      current.backup?.password,
      options.backupKeyPath
    ),
    hasVerifiedBackup: isBackupVerifiedHere(backup, hostId),
    hasVerifiedVoiceBackup: isBackupVerifiedHere(voiceBackup, hostId),
    hasVoiceRecordings,
    isKeyUnsaved: isBackupKeyUnsaved(),
  };
}
