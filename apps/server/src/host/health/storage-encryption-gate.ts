import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { Dirent } from "node:fs";
import { join } from "node:path";

import { DAY, realTime } from "../../core/clock";
import { readJson } from "../../core/files";
import { readExistingHostId } from "../../core/host-lease";
import { isOn } from "../../core/outputs";
import { MACHINE_DIR } from "../../core/platform";
import { SECRETS } from "../../core/secret";
import { settings } from "../../core/settings";
import { readStore, storeFiles } from "../../voice-server/voice-store";
import { conversationsHeldIn } from "../../voice-server/voice-turns";
import { isRecoveryKeyUnconfirmed } from "../platform/backup-target";
import type { StorageEncryptionEligibilityInput } from "../platform/host-platform";
import { readBackup } from "./backup-status";

// Single recovery-key gate for host storage encryption, used everywhere (`appAnswer`, Windows supervisor, CLI).

export interface VoiceBackupVerification {
  error?: string;
  verifiedAt?: string;
  verifiedHostId?: string;
  verifiedSnapshot?: string;
  verifyError?: string;
}

/** Path where the voice server records its verified restic snapshot status (`voice-server/src/backup/restic.ts`). */
export const voiceBackupStatusFileOf = (machineDir = MACHINE_DIR): string =>
  join(machineDir, "voice", "voice-backup.json");

export const encryptionBackupCutoff = (now: number) => now - 2 * DAY;

export function isBackupVerifiedHere(
  record:
    | {
        error?: string;
        verifiedAt?: string;
        verifiedHostId?: string;
        verifyError?: string;
      }
    | undefined,
  hostId: string | undefined,
  after?: number
): boolean {
  return (
    typeof record?.verifiedAt === "string" &&
    record.verifiedAt.length > 0 &&
    record.verifyError === undefined &&
    (after === undefined ||
      (record.error === undefined &&
        Date.parse(record.verifiedAt) > after &&
        Date.parse(record.verifiedAt) <= realTime())) &&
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

/** Whether `dir` exists and holds any file (recursively), or exists and cannot be read (fail-closed). Missing folder -> false. */
function hasAnyFileInDir(dir: string): boolean {
  if (!existsSync(dir)) {
    return false;
  }
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) {
      continue;
    }
    let entries: Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return true;
    }
    for (const entry of entries) {
      if (entry.isFile()) {
        return true;
      }
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        stack.push(join(current, entry.name));
      }
    }
  }
  return false;
}

/**
 * Whether local voice recordings exist (fail-closed): true if `voice/audio` holds any file (or is unreadable),
 * or if `watch/voice.sqlite` exists and holds conversations or cannot be read. Missing store/folder -> false.
 */
export function hasLocalVoiceRecordings(
  options: { audioDir?: string; watchDir?: string } = {}
): boolean {
  const audioDir = options.audioDir ?? join(MACHINE_DIR, "voice", "audio");
  if (hasAnyFileInDir(audioDir)) {
    return true;
  }
  const storePath = storeFiles(options.watchDir).file;
  if (!existsSync(storePath)) {
    return false;
  }
  try {
    const store = readStore(options.watchDir);
    try {
      return conversationsHeldIn(store).count > 0;
    } finally {
      store.close();
    }
  } catch {
    return true;
  }
}

/** Reads every fact the storage encryption recovery gate requires, from one place. */
export function readStorageEncryptionEligibility(
  options: {
    after?: number;
    backupKeyPath?: string;
    hasVoiceRecordings?: () => boolean;
    machineDir?: string;
    voiceBackupFile?: string;
    watchDir?: string;
  } = {}
): StorageEncryptionEligibilityInput & { hasOldBackup?: boolean } {
  const current = settings();
  const machineDir = options.machineDir ?? MACHINE_DIR;
  const hostId = readExistingHostId(machineDir);
  const backup = readBackup();
  const hasVoiceRecordings = (
    options.hasVoiceRecordings ??
    (() =>
      hasLocalVoiceRecordings({
        audioDir: join(machineDir, "voice", "audio"),
        watchDir: options.watchDir,
      }))
  )();
  const voiceBackup = hasVoiceRecordings
    ? readJson<VoiceBackupVerification>(
        options.voiceBackupFile ?? voiceBackupStatusFileOf(machineDir)
      )
    : undefined;
  const expired = (record: VoiceBackupVerification | undefined) =>
    options.after !== undefined &&
    record?.error === undefined &&
    isBackupVerifiedHere(record, hostId) &&
    Date.parse(record?.verifiedAt ?? "") <= options.after;
  return {
    ...(options.after !== undefined
      ? { hasOldBackup: expired(backup) || expired(voiceBackup) }
      : {}),
    backupOn: isOn("backup") && Boolean(current.backup?.repository),
    hasBackupKey: hasReadableBackupKey(
      current.backup?.password,
      options.backupKeyPath
    ),
    hasVerifiedBackup: isBackupVerifiedHere(backup, hostId, options.after),
    hasVerifiedVoiceBackup: isBackupVerifiedHere(
      voiceBackup,
      hostId,
      options.after
    ),
    hasVoiceRecordings,
    isKeyUnsaved: isRecoveryKeyUnconfirmed(),
  };
}
