import { lstatSync, statfsSync } from "node:fs";
import { join } from "node:path";

import { realTime } from "../../core/clock";
import { readJson } from "../../core/files";
import { STORAGE_CONTROL_DIR } from "../../core/host-update-dir";
import { MACHINE_DIR } from "../../core/platform";
import {
  readStorageEncryptionStatus,
  storageEncryptionEligibilityOf,
} from "../platform/host-platform";
import { canUseMacStorage, currentBoot } from "../platform/mac-storage";
import {
  encryptionBackupCutoff,
  readStorageEncryptionEligibility,
} from "./storage-encryption-gate";

export const controlRecord = <T>(name: string) =>
  readJson<T>(join(STORAGE_CONTROL_DIR, `${name}.json`));
export interface Failure {
  id: string;
  why: string;
  at?: number;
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
interface Journal {
  id?: string;
  step: number;
}
/** It failed, and the Mac couldn't remove the volume it had made: only Life's next launch does. */
export const isStuck = (
  journal: Journal,
  failure: Failure | undefined,
  now: number
) =>
  journal.step === 0 &&
  failure !== undefined &&
  failure.id === journal.id &&
  now - (failure.at ?? 0) > 30_000;

export function progressOf(step: number) {
  return step === 0 ? ("waiting" as const) : ("encrypting" as const);
}

export function storageFailureOf(
  failure: Failure | undefined,
  available: number
) {
  if (!failure || failure.why === "busy") return {};
  if (failure.why === "space") {
    const missingBytes = (failure.requiredBytes ?? 0) - available;
    return missingBytes > 0
      ? { reason: "space", missingBytes, failed: true }
      : {};
  }
  return { reason: failure.why, failed: true };
}

export function readEncryption() {
  if (!canUseMacStorage())
    return readStorageEncryptionStatus(readStorageEncryptionEligibility());
  const mac = true;
  const failure = controlRecord<Failure>("conversion-failed");
  const journal = controlRecord<Journal>("conversion");
  if (journal)
    return isStuck(journal, failure, realTime())
      ? {
          mac,
          state: "off" as const,
          canEncrypt: false,
          reason: "pending_restart",
          failed: true,
        }
      : { mac, state: progressOf(journal.step) };
  const volume = controlRecord<{ uuid: string }>("volume");
  if (volume) {
    const original = controlRecord<Original>("original");
    if (!original) return { mac, state: "on" as const };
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
