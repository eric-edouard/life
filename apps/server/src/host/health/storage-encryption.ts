import { lstatSync, statfsSync } from "node:fs";
import { join } from "node:path";

import { realTime } from "../../core/clock";
import { readJson } from "../../core/files";
import { STORAGE_CONTROL_DIR } from "../../core/host-update-dir";
import { MACHINE_DIR } from "../../core/platform";
import {
  hostPlatform,
  readStorageEncryptionStatus,
  storageEncryptionEligibilityOf,
} from "../platform/host-platform";
import {
  asksAtRestart,
  canMountUnattended,
  canUseMacStorage,
  currentBoot,
} from "../platform/mac-storage";
import {
  encryptionBackupCutoff,
  readStorageEncryptionEligibility,
} from "./storage-encryption-gate";

export const controlRecord = <T>(name: string) =>
  readJson<T>(join(STORAGE_CONTROL_DIR, `${name}.json`));
export interface Failure {
  id: string;
  why: string;
  requiredBytes?: number;
}
interface Original {
  boot: string;
  opened?: string;
  device?: number;
  name: string;
  inode: string;
  uuid: string;
  swappedAt: number;
  bytes: number;
}
export function originalMatches(
  folder: string,
  saved: Original,
  uuid: string,
  boot: string | undefined,
  phase: string | undefined
) {
  try {
    const path = `${folder} Before Encryption`;
    const original = lstatSync(path, { bigint: true });
    return (
      boot !== undefined &&
      saved.opened === boot &&
      // No status yet means no update. The Mac checks again for a running one before it deletes.
      (phase === undefined ||
        [
          "current",
          "available",
          "desktop",
          "updated",
          "rolledBack",
          "failed",
        ].includes(phase)) &&
      saved.device === lstatSync(folder).dev &&
      saved.uuid === uuid &&
      saved.name === "Life Before Encryption" &&
      saved.inode === String(original.ino) &&
      original.isDirectory() &&
      original.dev === lstatSync(join(folder, ".."), { bigint: true }).dev &&
      Number.isSafeInteger(saved.swappedAt) &&
      saved.swappedAt > 0 &&
      saved.boot !== saved.opened
    );
  } catch {
    return false;
  }
}
export function conversionProgressOf(journal: {
  step: number;
  isLeftover?: boolean;
}) {
  // It failed, and the Mac couldn't remove the volume it had made: only Life's next launch does.
  if (journal.isLeftover === true)
    return {
      state: "off" as const,
      canEncrypt: false,
      reason: "pending_restart",
      failed: true,
    };
  return {
    state: journal.step === 0 ? ("waiting" as const) : ("encrypting" as const),
  };
}

export function storageFailureOf(
  failure: Failure | undefined,
  available: number
) {
  if (!failure) return {};
  if (failure.why === "space") {
    const missingBytes = (failure.requiredBytes ?? 0) - available;
    return missingBytes > 0
      ? { reason: "space", missingBytes, failed: true }
      : {};
  }
  return { reason: failure.why, failed: true };
}

/** Why this computer can never encrypt Life's files, in the words every app and setup shows. Undefined when it can. */
export const cannotEncryptOf = (
  reason: string | undefined,
  computer: "Mac" | "PC"
) =>
  reason === "unsupported_filesystem"
    ? "Windows can’t encrypt Life’s files on this drive. It needs an NTFS drive."
    : reason === "unsupported_os"
      ? computer === "PC"
        ? "Windows can’t encrypt Life’s files on this computer. It needs Windows Pro, with file encryption allowed."
        : "Your Mac needs macOS 26 or later to encrypt Life’s files."
      : undefined;

const withWhy = <T extends { state: string }>(
  status: T & { reason?: string }
) => {
  const cannotEncrypt = cannotEncryptOf(
    status.reason,
    hostPlatform.computerWord
  );
  return cannotEncrypt === undefined ? status : { ...status, cannotEncrypt };
};

export function readEncryption() {
  if (!canUseMacStorage())
    return withWhy(
      readStorageEncryptionStatus(readStorageEncryptionEligibility())
    );
  if (!canMountUnattended())
    return withWhy({ reason: "unsupported_os", state: "off" as const });
  const mac = true;
  const failure = controlRecord<Failure>("conversion-failed");
  const journal =
    controlRecord<Parameters<typeof conversionProgressOf>[0]>("conversion");
  if (journal) return { mac, ...conversionProgressOf(journal) };
  const volume = controlRecord<{ uuid: string }>("volume");
  if (volume) {
    const original = controlRecord<Original>("original");
    const asks = asksAtRestart(volume.uuid) ? { asksAtRestart: true } : {};
    if (!original) return { mac, state: "on" as const, ...asks };
    const gate = readStorageEncryptionEligibility({
      after: original.swappedAt,
    });
    const canDelete =
      originalMatches(
        MACHINE_DIR,
        original,
        volume.uuid,
        currentBoot(),
        controlRecord<{ phase: string }>("host-update/status")?.phase
      ) && storageEncryptionEligibilityOf(gate).eligible;
    return {
      mac,
      state: "on" as const,
      ...asks,
      originalBytes: original.bytes,
      canDelete,
      ...(canDelete
        ? { swappedAt: original.swappedAt, hasVoice: gate.hasVoiceRecordings }
        : {}),
    };
  }
  const facts = readStorageEncryptionEligibility({
    after: encryptionBackupCutoff(realTime()),
  });
  const gate = storageEncryptionEligibilityOf(facts);
  const state = "off" as const;
  if (!gate.eligible) {
    const reason =
      facts.backupOn &&
      (gate.reason === "no_backup" || gate.reason === "no_voice_backup")
        ? facts.hasOldBackup === true
          ? "old_backup"
          : "unverified"
        : gate.reason;
    return { mac, state, canEncrypt: false, reason };
  }
  const disk = failure?.why === "space" ? statfsSync(MACHINE_DIR) : undefined;
  return {
    mac,
    state,
    canEncrypt: true,
    ...storageFailureOf(failure, disk ? disk.bavail * disk.bsize : 0),
  };
}
