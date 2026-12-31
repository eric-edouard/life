import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";

import { readJson } from "../../core/files";
import { STORAGE_CONTROL_DIR } from "../../core/host-update-dir";
import { LIFE_STATE_DIR } from "../../core/paths";
import {
  APP_FOLDERS,
  APP_MACHINE_DIR,
  MACHINE_DIR,
  WINDOWS,
} from "../../core/platform";
import { isMoveInProgress, isMoveParked } from "../backups/move-lease";
import {
  readStorageEncryptionStatus,
  storageEncryptionEligibilityOf,
} from "../platform/storage-encryption-windows";
import { readStorageEncryptionEligibility } from "./storage-encryption-gate";

export const controlRecord = <T>(name: string) =>
  readJson<T>(join(STORAGE_CONTROL_DIR, name + ".json"));
export const canUseMacStorage = () =>
  process.platform === "darwin" &&
  LIFE_STATE_DIR === APP_FOLDERS.state &&
  MACHINE_DIR === APP_MACHINE_DIR &&
  !isMoveParked() &&
  !isMoveInProgress();
export interface Failure {
  id: string;
  why: string;
  missingBytes?: number;
}
interface Original {
  boot: string;
  opened?: string;
  name: string;
  inode: string;
  uuid: string;
  swappedAt: number;
  bytes: number;
}
export function originalMatches(folder: string, saved: Original, uuid: string) {
  try {
    const path = folder + " Before Encryption";
    const original = lstatSync(path, { bigint: true });
    return (
      saved.uuid === uuid &&
      saved.name === "Life Before Encryption" &&
      saved.inode === String(original.ino) &&
      original.isDirectory() &&
      original.dev === lstatSync(join(folder, ".."), { bigint: true }).dev &&
      Number.isSafeInteger(saved.swappedAt) &&
      saved.swappedAt > 0 &&
      saved.opened !== undefined &&
      saved.boot !== saved.opened
    );
  } catch {
    return false;
  }
}
export function readEncryption() {
  if (WINDOWS || !canUseMacStorage())
    return readStorageEncryptionStatus(readStorageEncryptionEligibility());
  const mac = true;
  const failure = controlRecord<Failure>("conversion-failed");
  const pending = controlRecord<{ id: string; at: number; swappedAt?: number }>(
    "request"
  );
  if (
    existsSync(join(STORAGE_CONTROL_DIR, "conversion.json")) ||
    (pending &&
      pending.swappedAt === undefined &&
      pending.id !== failure?.id &&
      Date.now() - pending.at < 15_000)
  )
    return { mac, state: "encrypting" as const };
  const volume = controlRecord<{ uuid: string }>("volume");
  if (volume) {
    const original = controlRecord<Original>("original");
    if (!original) return { mac, state: "on" as const };
    const gate = readStorageEncryptionEligibility({
      after: original.swappedAt,
    });
    const canDelete =
      originalMatches(MACHINE_DIR, original, volume.uuid) &&
      storageEncryptionEligibilityOf(gate).eligible;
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
  const gate = storageEncryptionEligibilityOf(
    readStorageEncryptionEligibility({ after: Date.now() - 86_400_000 })
  );
  return {
    mac,
    state: "off" as const,
    canEncrypt: gate.eligible,
    reason: gate.eligible ? failure?.why : gate.reason,
    missingBytes: failure?.missingBytes,
  };
}
