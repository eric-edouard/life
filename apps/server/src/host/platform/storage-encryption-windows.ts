import { dlopen, FFIType } from "bun:ffi";
import { existsSync, lstatSync, readdirSync, type Dirent } from "node:fs";
import { join, win32 } from "node:path";

import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { MACHINE_DIR, WINDOWS } from "../../core/platform";

// Windows EFS storage encryption on Life's machine folder (`MACHINE_DIR`, `%LOCALAPPDATA%\Life`).
// Runs at Windows supervisor startup before any child opens SQLite or Git stores, and only once backups are on,
// at least one backup has been verified, and the owner has saved the recovery key.

export type StorageEncryptionOffReason =
  | "failed"
  | "key_not_saved"
  | "no_backup"
  | "pending_restart"
  | "unsupported_filesystem"
  | "unsupported_os";

export type StorageEncryptionStatus =
  | { state: "on" }
  | { reason: StorageEncryptionOffReason; state: "off" }
  | { plainFiles: number; state: "partial" };

export interface StoredStorageEncryption {
  at: string;
  budgetExhausted?: boolean;
  durationMs?: number;
  encryptedBytes?: number;
  encryptedFiles?: number;
  status: StorageEncryptionStatus;
  totalFiles?: number;
}

export interface StorageEncryptionEligibilityInput {
  backupOn: boolean;
  hasVerifiedBackup: boolean;
  isKeyUnsaved: boolean;
}

export interface WinEfsOps {
  /** Calls `EncryptFileW` on a file or directory; returns true on success. */
  encrypt: (path: string) => boolean;
  /** Calls `GetFileAttributesW`; returns null on `INVALID_FILE_ATTRIBUTES`. */
  getAttributes: (path: string) => number | null;
  /** Calls `SetFileAttributesW`; returns true on success. */
  setAttributes: (path: string, attrs: number) => boolean;
  /** Checks `FILE_SUPPORTS_ENCRYPTION` via `GetVolumeInformationW` for the volume root (e.g. `C:\`); null if unknown. */
  supportsEncryption: (volumeRoot: string) => boolean | null;
}

export interface WindowsStorageEncryptionResult {
  alreadyEncryptedFiles: number;
  budgetExhausted: boolean;
  durationMs: number;
  encryptedBytes: number;
  encryptedFiles: number;
  failedFiles: number;
  plainFiles: number;
  status: StorageEncryptionStatus;
  totalFiles: number;
}

export interface WindowsStorageEncryptionOptions {
  budgetMs?: number;
  eligibility: StorageEncryptionEligibilityInput;
  machineDir?: string;
  /** Optional cap on files encrypted in a single pass (tests use this to simulate a mid-pass crash). */
  maxFiles?: number;
  now?: () => number;
  ops?: WinEfsOps;
  statusFile?: string;
  /** Optional volume root override for unit tests on non-Windows hosts. */
  volumeRoot?: string;
}

export const FILE_ATTRIBUTE_READONLY = 0x0001;
export const FILE_ATTRIBUTE_SYSTEM = 0x0004;
export const FILE_ATTRIBUTE_DIRECTORY = 0x0010;
export const FILE_ATTRIBUTE_REPARSE_POINT = 0x0400;
export const FILE_ATTRIBUTE_ENCRYPTED = 0x4000;

/** Single-bit flag helpers without bitwise operators (exact for power-of-two Win32 attribute masks). */
export const hasWinFlag = (bits: number, flag: number): boolean =>
  Math.floor(bits / flag) % 2 === 1;

export const addWinFlag = (bits: number, flag: number): number =>
  hasWinFlag(bits, flag) ? bits : bits + flag;

export const clearWinFlag = (bits: number, flag: number): number =>
  hasWinFlag(bits, flag) ? bits - flag : bits;

const INVALID_FILE_ATTRIBUTES = 0xffff_ffff;
const FILE_SUPPORTS_ENCRYPTION = 0x0002_0000;

/** Default time budget per supervisor start so encryption never stalls startup indefinitely. */
export const DEFAULT_ENCRYPTION_BUDGET_MS = 15_000;

/** Persisted status file inside `MACHINE_DIR` so status reads (`appAnswer`) stay O(1). */
export const storageEncryptionStatusFileOf = (machineDir = MACHINE_DIR) =>
  join(machineDir, "storage-encryption.json");

/** Pure eligibility gate: no encryption without backups on, a verified backup, and a saved recovery key. */
export function storageEncryptionEligibilityOf(
  input: StorageEncryptionEligibilityInput
):
  | { eligible: true }
  | { eligible: false; reason: "key_not_saved" | "no_backup" } {
  if (!input.backupOn || !input.hasVerifiedBackup) {
    return { eligible: false, reason: "no_backup" };
  }
  if (input.isKeyUnsaved) {
    return { eligible: false, reason: "key_not_saved" };
  }
  return { eligible: true };
}

/** Null-terminated UTF-16LE buffer with extended-length prefix (`\\?\`) for absolute Windows drive paths. */
function toWidePath(path: string, extended = true): Uint16Array {
  const normalized =
    extended && /^[A-Za-z]:\\/u.test(path) && !path.startsWith("\\\\?\\")
      ? `\\\\?\\${path}`
      : path;
  const buf = new Uint16Array(normalized.length + 1);
  for (let i = 0; i < normalized.length; i += 1) {
    buf[i] = normalized.charCodeAt(i);
  }
  return buf;
}

/** Extracts the Windows volume root (e.g. `C:\`) for `GetVolumeInformationW`, or undefined for non-drive paths. */
function volumeRootOf(path: string): string | undefined {
  const { root } = win32.parse(path);
  return /^[A-Za-z]:\\$/u.test(root) ? root : undefined;
}

let cachedOps: WinEfsOps | undefined;

/** Native Win32 EFS operations via `kernel32.dll` and `advapi32.dll`. Windows only. */
export function windowsEfsOps(): WinEfsOps {
  if (cachedOps !== undefined) {
    return cachedOps;
  }
  const kernel32 = dlopen("kernel32.dll", {
    GetFileAttributesW: {
      args: [FFIType.ptr],
      returns: FFIType.u32,
    },
    GetVolumeInformationW: {
      args: [
        FFIType.ptr,
        FFIType.ptr,
        FFIType.u32,
        FFIType.ptr,
        FFIType.ptr,
        FFIType.ptr,
        FFIType.ptr,
        FFIType.u32,
      ],
      returns: FFIType.i32,
    },
    SetFileAttributesW: {
      args: [FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
  });
  const advapi32 = dlopen("advapi32.dll", {
    EncryptFileW: {
      args: [FFIType.ptr],
      returns: FFIType.i32,
    },
  });
  cachedOps = {
    encrypt: (path) => advapi32.symbols.EncryptFileW(toWidePath(path)) !== 0,
    getAttributes: (path) => {
      const attrs = kernel32.symbols.GetFileAttributesW(toWidePath(path));
      return attrs === INVALID_FILE_ATTRIBUTES ? null : attrs;
    },
    setAttributes: (path, attrs) =>
      kernel32.symbols.SetFileAttributesW(toWidePath(path), attrs) !== 0,
    supportsEncryption: (volumeRoot) => {
      const flags = new Uint32Array(1);
      const ok = kernel32.symbols.GetVolumeInformationW(
        toWidePath(volumeRoot, false),
        null,
        0,
        null,
        null,
        flags,
        null,
        0
      );
      return ok === 0
        ? null
        : hasWinFlag(flags[0] ?? 0, FILE_SUPPORTS_ENCRYPTION);
    },
  };
  return cachedOps;
}

/** Encrypts a single file in place, temporarily clearing `FILE_ATTRIBUTE_READONLY` (e.g. Git objects) if needed. */
export function encryptSingleFile(
  path: string,
  ops: WinEfsOps
): "already_encrypted" | "encrypted" | "failed" | "skipped" {
  const attrs = ops.getAttributes(path);
  if (attrs === null) {
    return "failed";
  }
  if (
    hasWinFlag(attrs, FILE_ATTRIBUTE_REPARSE_POINT) ||
    hasWinFlag(attrs, FILE_ATTRIBUTE_SYSTEM)
  ) {
    return "skipped";
  }
  if (hasWinFlag(attrs, FILE_ATTRIBUTE_ENCRYPTED)) {
    return "already_encrypted";
  }
  const isReadOnly = hasWinFlag(attrs, FILE_ATTRIBUTE_READONLY);
  if (isReadOnly) {
    ops.setAttributes(path, clearWinFlag(attrs, FILE_ATTRIBUTE_READONLY));
  }
  try {
    return ops.encrypt(path) ? "encrypted" : "failed";
  } finally {
    if (isReadOnly) {
      const after = ops.getAttributes(path);
      if (after !== null) {
        ops.setAttributes(path, addWinFlag(after, FILE_ATTRIBUTE_READONLY));
      }
    }
  }
}

/** Marks a directory with EFS so newly created files inherit encryption; returns false if marking fails. */
function markDirectoryEncrypted(path: string, ops: WinEfsOps): boolean {
  const attrs = ops.getAttributes(path);
  if (attrs === null) {
    return false;
  }
  if (hasWinFlag(attrs, FILE_ATTRIBUTE_REPARSE_POINT)) {
    return true;
  }
  if (hasWinFlag(attrs, FILE_ATTRIBUTE_ENCRYPTED)) {
    return true;
  }
  return ops.encrypt(path);
}

function persistStatus(
  statusFile: string,
  record: StoredStorageEncryption
): void {
  try {
    writeJson(statusFile, record);
  } catch (error) {
    log("windows.storage-encryption.status-write-failed", {
      ...errorOf(error),
      path: statusFile,
    });
  }
}

/**
 * Resumable, time-bounded EFS encryption pass over `machineDir`.
 * - Does nothing before backups are on, verified, and the recovery key is saved.
 * - Marks `machineDir` and every subdirectory first so new files inherit EFS immediately.
 * - Skips already-encrypted files, symlinks/junctions, and system files; handles read-only files (Git objects).
 * - Never throws: failures are logged and recorded truthfully (`off` with reason or `partial` with plain file count).
 */
export function runWindowsStorageEncryption(
  options: WindowsStorageEncryptionOptions
): WindowsStorageEncryptionResult {
  const now = options.now ?? (() => performance.now());
  const started = now();
  const machineDir = options.machineDir ?? MACHINE_DIR;
  const statusFile =
    options.statusFile ?? storageEncryptionStatusFileOf(machineDir);
  const budgetMs = options.budgetMs ?? DEFAULT_ENCRYPTION_BUDGET_MS;
  const maxFiles = options.maxFiles;

  const finish = (
    status: StorageEncryptionStatus,
    counts: {
      alreadyEncryptedFiles?: number;
      budgetExhausted?: boolean;
      encryptedBytes?: number;
      encryptedFiles?: number;
      failedFiles?: number;
      plainFiles?: number;
      totalFiles?: number;
    } = {},
    write = true
  ): WindowsStorageEncryptionResult => {
    const durationMs = Math.max(0, Math.round(now() - started));
    const result: WindowsStorageEncryptionResult = {
      alreadyEncryptedFiles: counts.alreadyEncryptedFiles ?? 0,
      budgetExhausted: counts.budgetExhausted ?? false,
      durationMs,
      encryptedBytes: counts.encryptedBytes ?? 0,
      encryptedFiles: counts.encryptedFiles ?? 0,
      failedFiles: counts.failedFiles ?? 0,
      plainFiles: counts.plainFiles ?? 0,
      status,
      totalFiles: counts.totalFiles ?? 0,
    };
    if (write) {
      persistStatus(statusFile, {
        at: clock().toISOString(),
        budgetExhausted: result.budgetExhausted,
        durationMs: result.durationMs,
        encryptedBytes: result.encryptedBytes,
        encryptedFiles: result.encryptedFiles,
        status: result.status,
        totalFiles: result.totalFiles,
      });
    }
    log("windows.storage-encryption", {
      alreadyEncryptedFiles: result.alreadyEncryptedFiles,
      budgetExhausted: result.budgetExhausted,
      durationMs: result.durationMs,
      encryptedBytes: result.encryptedBytes,
      encryptedFiles: result.encryptedFiles,
      failedFiles: result.failedFiles,
      plainFiles: result.plainFiles,
      state: result.status.state,
      ...(result.status.state === "off"
        ? { reason: result.status.reason }
        : {}),
    });
    return result;
  };

  if (!WINDOWS && options.ops === undefined) {
    return finish({ reason: "unsupported_os", state: "off" }, {}, false);
  }

  const gate = storageEncryptionEligibilityOf(options.eligibility);
  if (!gate.eligible) {
    // Before backups are verified and the recovery key is saved, touch nothing on disk.
    return finish({ reason: gate.reason, state: "off" }, {}, false);
  }

  if (!existsSync(machineDir)) {
    return finish({ reason: "failed", state: "off" }, {}, false);
  }

  let ops: WinEfsOps;
  try {
    ops = options.ops ?? windowsEfsOps();
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "windows.storage-encryption" });
    return finish({ reason: "unsupported_os", state: "off" });
  }

  const root = options.volumeRoot ?? volumeRootOf(machineDir);
  if (root !== undefined) {
    try {
      if (ops.supportsEncryption(root) === false) {
        return finish({ reason: "unsupported_filesystem", state: "off" });
      }
    } catch {
      // Fall through to EncryptFileW probe.
    }
  }

  if (!markDirectoryEncrypted(machineDir, ops)) {
    return finish({ reason: "unsupported_os", state: "off" });
  }

  // Iterative traversal: mark every subdirectory first so new files inherit EFS even if file encryption stops on budget.
  const dirs: string[] = [machineDir];
  const files: string[] = [];
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir === undefined) {
      continue;
    }
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        const dirAttrs = ops.getAttributes(full);
        if (
          dirAttrs !== null &&
          hasWinFlag(dirAttrs, FILE_ATTRIBUTE_REPARSE_POINT)
        ) {
          continue;
        }
        markDirectoryEncrypted(full, ops);
        dirs.push(full);
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
  }

  let alreadyEncryptedFiles = 0;
  let encryptedFiles = 0;
  let encryptedBytes = 0;
  let failedFiles = 0;
  let plainFiles = 0;
  let budgetExhausted = false;

  for (const file of files) {
    const attrs = ops.getAttributes(file);
    if (attrs === null) {
      failedFiles += 1;
      plainFiles += 1;
      continue;
    }
    if (
      hasWinFlag(attrs, FILE_ATTRIBUTE_REPARSE_POINT) ||
      hasWinFlag(attrs, FILE_ATTRIBUTE_SYSTEM)
    ) {
      continue;
    }
    if (hasWinFlag(attrs, FILE_ATTRIBUTE_ENCRYPTED)) {
      alreadyEncryptedFiles += 1;
      continue;
    }
    const hitCap = maxFiles !== undefined && encryptedFiles >= maxFiles;
    const hitTime = !hitCap && now() - started >= budgetMs;
    if (hitCap || hitTime) {
      budgetExhausted = true;
      plainFiles += 1;
      continue;
    }
    const outcome = encryptSingleFile(file, ops);
    if (outcome === "encrypted") {
      encryptedFiles += 1;
      const size = lstatSync(file, { throwIfNoEntry: false })?.size ?? 0;
      encryptedBytes += size;
    } else if (outcome === "already_encrypted") {
      alreadyEncryptedFiles += 1;
    } else if (outcome === "failed") {
      failedFiles += 1;
      plainFiles += 1;
    }
  }

  let status: StorageEncryptionStatus;
  if (plainFiles === 0 && failedFiles === 0) {
    status = { state: "on" };
  } else if (
    encryptedFiles === 0 &&
    alreadyEncryptedFiles === 0 &&
    failedFiles > 0 &&
    !budgetExhausted
  ) {
    status = { reason: "unsupported_os", state: "off" };
  } else {
    status = { plainFiles, state: "partial" };
  }

  return finish(status, {
    alreadyEncryptedFiles,
    budgetExhausted,
    encryptedBytes,
    encryptedFiles,
    failedFiles,
    plainFiles,
    totalFiles: files.length,
  });
}

/**
 * Encrypts a set of moved-in or restored paths (files or directories) when Windows EFS is active on `machineDir`.
 * Safe no-op on non-Windows or before encryption is enabled; never throws.
 */
export function encryptPathsIfWindowsEncrypted(
  paths: readonly string[],
  options: {
    machineDir?: string;
    ops?: WinEfsOps;
  } = {}
): void {
  if (!WINDOWS && options.ops === undefined) {
    return;
  }
  const machineDir = options.machineDir ?? MACHINE_DIR;
  let ops: WinEfsOps;
  try {
    ops = options.ops ?? windowsEfsOps();
  } catch {
    return;
  }
  const rootAttrs = ops.getAttributes(machineDir);
  if (rootAttrs === null || !hasWinFlag(rootAttrs, FILE_ATTRIBUTE_ENCRYPTED)) {
    return;
  }
  const stack = [...paths];
  while (stack.length > 0) {
    const target = stack.pop();
    if (target === undefined || !existsSync(target)) {
      continue;
    }
    const info = lstatSync(target, { throwIfNoEntry: false });
    if (!info || info.isSymbolicLink()) {
      continue;
    }
    if (info.isDirectory()) {
      const dirAttrs = ops.getAttributes(target);
      if (
        dirAttrs !== null &&
        hasWinFlag(dirAttrs, FILE_ATTRIBUTE_REPARSE_POINT)
      ) {
        continue;
      }
      markDirectoryEncrypted(target, ops);
      let entries: Dirent[];
      try {
        entries = readdirSync(target, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isSymbolicLink()) {
          stack.push(join(target, entry.name));
        }
      }
    } else if (info.isFile()) {
      encryptSingleFile(target, ops);
    }
  }
}

/**
 * O(1) truthful status read for `appAnswer()` (used by Windows setup and Mac `life app`).
 * Never walks the disk and never claims `on` unless the last verified sweep completed with zero plain files.
 */
export function readStorageEncryptionStatus(
  eligibility: StorageEncryptionEligibilityInput,
  options: {
    isWindows?: boolean;
    machineDir?: string;
    statusFile?: string;
  } = {}
): StorageEncryptionStatus {
  const isWin = options.isWindows ?? WINDOWS;
  const machineDir = options.machineDir ?? MACHINE_DIR;
  const statusFile =
    options.statusFile ?? storageEncryptionStatusFileOf(machineDir);

  const stored = readJson<StoredStorageEncryption>(statusFile);
  if (
    stored?.status !== undefined &&
    (stored.status.state === "on" || stored.status.state === "partial")
  ) {
    return stored.status;
  }

  const gate = storageEncryptionEligibilityOf(eligibility);
  if (!gate.eligible) {
    return { reason: gate.reason, state: "off" };
  }

  if (!isWin) {
    return { reason: "unsupported_os", state: "off" };
  }

  if (stored?.status !== undefined) {
    return stored.status;
  }

  return { reason: "pending_restart", state: "off" };
}
