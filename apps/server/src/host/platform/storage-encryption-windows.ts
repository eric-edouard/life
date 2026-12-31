import { dlopen, FFIType } from "bun:ffi";
import { existsSync, lstatSync, readdirSync, type Dirent } from "node:fs";
import { join, win32 } from "node:path";

import { clock, MIN } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { MACHINE_DIR, WINDOWS } from "../../core/platform";

// Windows EFS storage encryption on Life's machine folder (`MACHINE_DIR`, `%LOCALAPPDATA%\Life`).
// Runs in a bounded, resumable child process (`life encrypt-storage`) at Windows supervisor startup before any child
// opens SQLite or Git stores, and only once backups are on, at least one backup has been verified, and the recovery key
// is saved.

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
  durationMs: number;
  encryptedBytes: number;
  encryptedFiles: number;
  status: StorageEncryptionStatus;
  totalFiles: number;
}

export interface StorageEncryptionEligibilityInput {
  backupOn: boolean;
  hasVerifiedBackup: boolean;
  isKeyUnsaved: boolean;
}

export interface EncryptCallResult {
  errorCode?: number;
  ok: boolean;
}

export interface WinEfsOps {
  /** Calls `EncryptFileW` on a file or directory; returns `{ ok: false, errorCode }` from `GetLastError()` on failure. */
  encrypt: (path: string) => EncryptCallResult;
  /** Calls `GetFileAttributesW`; returns null on `INVALID_FILE_ATTRIBUTES`. */
  getAttributes: (path: string) => number | null;
  /** Calls `SetFileAttributesW`; returns true on success. */
  setAttributes: (path: string, attrs: number) => boolean;
  /** Checks `FILE_SUPPORTS_ENCRYPTION` via `GetVolumeInformationW` for the volume root (e.g. `C:\`); null if unknown. */
  supportsEncryption: (volumeRoot: string) => boolean | null;
}

export interface WindowsStorageEncryptionResult {
  alreadyEncryptedFiles: number;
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
  ops?: WinEfsOps;
  statusFile?: string;
  /** Optional volume root override for unit tests on non-Windows hosts. */
  volumeRoot?: string;
}

export const FILE_ATTRIBUTE_READONLY = 0x0001;
export const FILE_ATTRIBUTE_SYSTEM = 0x0004;
export const FILE_ATTRIBUTE_REPARSE_POINT = 0x0400;
export const FILE_ATTRIBUTE_ENCRYPTED = 0x4000;

/** Win32 error codes indicating EFS is unsupported or disabled on this Windows edition/policy. */
export const ERROR_ACCESS_DENIED = 5;
export const ERROR_NOT_SUPPORTED = 50;
const ERROR_DIR_EFS_DISALLOWED = 6010;
const ERROR_NO_EFS = 6014;
const ERROR_EFS_DISABLED = 6015;

const UNSUPPORTED_EFS_ERRORS = new Set([
  ERROR_NOT_SUPPORTED,
  ERROR_DIR_EFS_DISALLOWED,
  ERROR_NO_EFS,
  ERROR_EFS_DISABLED,
]);

const INVALID_FILE_ATTRIBUTES = 0xffff_ffff;
const FILE_SUPPORTS_ENCRYPTION = 0x0002_0000;

/** Full-pass bound (30 min) so a large first pass finishes in one go while never hanging forever. */
export const DEFAULT_ENCRYPTION_BUDGET_MS = 30 * MIN;

/** Single-bit flag helpers without bitwise operators (exact for power-of-two Win32 attribute masks). */
export const hasWinFlag = (bits: number, flag: number): boolean =>
  Math.floor(bits / flag) % 2 === 1;

export const addWinFlag = (bits: number, flag: number): number =>
  hasWinFlag(bits, flag) ? bits : bits + flag;

export const clearWinFlag = (bits: number, flag: number): number =>
  hasWinFlag(bits, flag) ? bits - flag : bits;

const isUnsupportedEfsError = (code?: number): boolean =>
  code !== undefined && UNSUPPORTED_EFS_ERRORS.has(code);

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
    GetLastError: {
      args: [],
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
  const readLastWinError = kernel32.symbols.GetLastError;
  cachedOps = {
    encrypt: (path) => {
      if (advapi32.symbols.EncryptFileW(toWidePath(path)) !== 0) {
        return { ok: true };
      }
      return { errorCode: readLastWinError(), ok: false };
    },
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

/**
 * Encrypts a single file in place, temporarily clearing `FILE_ATTRIBUTE_READONLY` (e.g. Git objects) if needed.
 * A crash between clearing and restoring leaves that file writable, which is harmless for Git and Life.
 */
export function encryptSingleFile(
  path: string,
  ops: WinEfsOps
):
  | { kind: "already_encrypted" | "encrypted" | "skipped" }
  | { errorCode?: number; kind: "failed" } {
  const attrs = ops.getAttributes(path);
  if (attrs === null) {
    return { kind: "failed" };
  }
  if (
    hasWinFlag(attrs, FILE_ATTRIBUTE_REPARSE_POINT) ||
    hasWinFlag(attrs, FILE_ATTRIBUTE_SYSTEM)
  ) {
    return { kind: "skipped" };
  }
  if (hasWinFlag(attrs, FILE_ATTRIBUTE_ENCRYPTED)) {
    return { kind: "already_encrypted" };
  }
  const isReadOnly = hasWinFlag(attrs, FILE_ATTRIBUTE_READONLY);
  if (isReadOnly) {
    ops.setAttributes(path, clearWinFlag(attrs, FILE_ATTRIBUTE_READONLY));
  }
  try {
    const res = ops.encrypt(path);
    return res.ok
      ? { kind: "encrypted" }
      : { errorCode: res.errorCode, kind: "failed" };
  } finally {
    if (isReadOnly) {
      const after = ops.getAttributes(path);
      if (after !== null) {
        ops.setAttributes(path, addWinFlag(after, FILE_ATTRIBUTE_READONLY));
      }
    }
  }
}

/** Marks a directory with EFS so newly created files inherit encryption. */
function markDirectoryEncrypted(
  path: string,
  ops: WinEfsOps
): EncryptCallResult {
  const attrs = ops.getAttributes(path);
  if (attrs === null) {
    return { ok: false };
  }
  if (
    hasWinFlag(attrs, FILE_ATTRIBUTE_REPARSE_POINT) ||
    hasWinFlag(attrs, FILE_ATTRIBUTE_ENCRYPTED)
  ) {
    return { ok: true };
  }
  return ops.encrypt(path);
}

/**
 * Fast (<1 ms) root-folder EFS mark called by the Windows supervisor before creating `tray/`, `Logs/`, or `setup.url`
 * so files the supervisor itself creates or holds open are born encrypted. Safe no-op when ineligible; never throws.
 */
export function markWindowsStorageRootIfEligible(
  eligibility: StorageEncryptionEligibilityInput,
  options: { machineDir?: string; ops?: WinEfsOps } = {}
): void {
  if (!WINDOWS && options.ops === undefined) {
    return;
  }
  if (!storageEncryptionEligibilityOf(eligibility).eligible) {
    return;
  }
  const machineDir = options.machineDir ?? MACHINE_DIR;
  if (!existsSync(machineDir)) {
    return;
  }
  try {
    markDirectoryEncrypted(machineDir, options.ops ?? windowsEfsOps());
  } catch {
    // Full pass records and logs any persistent failure.
  }
}

function readEntriesSafe(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function isReparseDir(path: string, ops: WinEfsOps): boolean {
  const attrs = ops.getAttributes(path);
  return attrs !== null && hasWinFlag(attrs, FILE_ATTRIBUTE_REPARSE_POINT);
}

/** Walks `machineDir` iteratively, marking every non-reparse subdirectory first so new files inherit EFS immediately. */
function collectAndMarkDirectories(
  machineDir: string,
  ops: WinEfsOps
): string[] {
  const dirs: string[] = [machineDir];
  const files: string[] = [];
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir === undefined) {
      continue;
    }
    for (const entry of readEntriesSafe(dir)) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory() && !isReparseDir(full, ops)) {
        markDirectoryEncrypted(full, ops);
        dirs.push(full);
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
  }
  return files;
}

interface FileSweepCounts {
  alreadyEncryptedFiles: number;
  budgetExhausted: boolean;
  encryptedBytes: number;
  encryptedFiles: number;
  failedFiles: number;
  plainFiles: number;
  sawUnsupportedError: boolean;
}

function sweepFiles(
  files: readonly string[],
  ops: WinEfsOps,
  started: number,
  budgetMs: number,
  maxFiles?: number
): FileSweepCounts {
  const c: FileSweepCounts = {
    alreadyEncryptedFiles: 0,
    budgetExhausted: false,
    encryptedBytes: 0,
    encryptedFiles: 0,
    failedFiles: 0,
    plainFiles: 0,
    sawUnsupportedError: false,
  };
  for (const file of files) {
    const attrs = ops.getAttributes(file);
    if (attrs === null) {
      c.failedFiles += 1;
      c.plainFiles += 1;
      continue;
    }
    if (
      hasWinFlag(attrs, FILE_ATTRIBUTE_REPARSE_POINT) ||
      hasWinFlag(attrs, FILE_ATTRIBUTE_SYSTEM)
    ) {
      continue;
    }
    if (hasWinFlag(attrs, FILE_ATTRIBUTE_ENCRYPTED)) {
      c.alreadyEncryptedFiles += 1;
      continue;
    }
    const hitCap = maxFiles !== undefined && c.encryptedFiles >= maxFiles;
    if (hitCap || performance.now() - started >= budgetMs) {
      c.budgetExhausted = true;
      c.plainFiles += 1;
      continue;
    }
    const outcome = encryptSingleFile(file, ops);
    if (outcome.kind === "encrypted") {
      c.encryptedFiles += 1;
      c.encryptedBytes += lstatSync(file, { throwIfNoEntry: false })?.size ?? 0;
    } else if (outcome.kind === "already_encrypted") {
      c.alreadyEncryptedFiles += 1;
    } else if (outcome.kind === "failed") {
      c.failedFiles += 1;
      c.plainFiles += 1;
      if (isUnsupportedEfsError(outcome.errorCode)) {
        c.sawUnsupportedError = true;
      }
    }
  }
  return c;
}

function classifySweepStatus(c: FileSweepCounts): StorageEncryptionStatus {
  if (c.plainFiles === 0 && c.failedFiles === 0) {
    return { state: "on" };
  }
  if (
    c.encryptedFiles === 0 &&
    c.alreadyEncryptedFiles === 0 &&
    c.failedFiles > 0 &&
    !c.budgetExhausted
  ) {
    return {
      reason: c.sawUnsupportedError ? "unsupported_os" : "failed",
      state: "off",
    };
  }
  return { plainFiles: c.plainFiles, state: "partial" };
}

function persistStatus(
  statusFile: string,
  record: StoredStorageEncryption
): void {
  try {
    writeJson(statusFile, record);
  } catch (error) {
    log("run.error", {
      ...errorOf(error),
      path: statusFile,
      step: "windows.storage-encryption",
    });
  }
}

/**
 * Resumable, bounded EFS encryption pass over `machineDir`.
 * - Does nothing before backups are on, verified, and the recovery key is saved.
 * - Marks `machineDir` and every subdirectory first so new files inherit EFS immediately.
 * - Skips already-encrypted files, symlinks/junctions, and system files; handles read-only files (Git objects).
 * - Never throws: failures are logged and recorded truthfully (`off` with reason or `partial` with plain file count).
 */
export function runWindowsStorageEncryption(
  options: WindowsStorageEncryptionOptions
): WindowsStorageEncryptionResult {
  const started = performance.now();
  const machineDir = options.machineDir ?? MACHINE_DIR;
  const statusFile =
    options.statusFile ?? storageEncryptionStatusFileOf(machineDir);
  const budgetMs = options.budgetMs ?? DEFAULT_ENCRYPTION_BUDGET_MS;

  const finish = (
    status: StorageEncryptionStatus,
    counts: Partial<FileSweepCounts> & { totalFiles?: number } = {},
    write = true
  ): WindowsStorageEncryptionResult => {
    const durationMs = Math.max(0, Math.round(performance.now() - started));
    const result: WindowsStorageEncryptionResult = {
      alreadyEncryptedFiles: counts.alreadyEncryptedFiles ?? 0,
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
        durationMs: result.durationMs,
        encryptedBytes: result.encryptedBytes,
        encryptedFiles: result.encryptedFiles,
        status: result.status,
        totalFiles: result.totalFiles,
      });
    }
    log("run.end", {
      alreadyEncryptedFiles: result.alreadyEncryptedFiles,
      encryptedBytes: result.encryptedBytes,
      encryptedFiles: result.encryptedFiles,
      failedFiles: result.failedFiles,
      ms: result.durationMs,
      plainFiles: result.plainFiles,
      state: result.status.state,
      step: "windows.storage-encryption",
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
    return finish({ reason: "failed", state: "off" });
  }

  const root = options.volumeRoot ?? volumeRootOf(machineDir);
  if (root !== undefined && ops.supportsEncryption(root) === false) {
    return finish({ reason: "unsupported_filesystem", state: "off" });
  }

  const rootMark = markDirectoryEncrypted(machineDir, ops);
  if (!rootMark.ok) {
    const reason = isUnsupportedEfsError(rootMark.errorCode)
      ? "unsupported_os"
      : "failed";
    return finish({ reason, state: "off" });
  }

  const files = collectAndMarkDirectories(machineDir, ops);
  const counts = sweepFiles(files, ops, started, budgetMs, options.maxFiles);
  return finish(classifySweepStatus(counts), {
    ...counts,
    totalFiles: files.length,
  });
}

/**
 * Encrypts a set of moved-in or restored paths (files or directories) when Windows EFS is active on `machineDir`.
 * Safe no-op on non-Windows or before encryption is enabled; never throws.
 */
export function encryptPathsIfWindowsEncrypted(
  paths: readonly string[],
  options: { machineDir?: string; ops?: WinEfsOps } = {}
): void {
  if (!WINDOWS && options.ops === undefined) {
    return;
  }
  let ops: WinEfsOps;
  try {
    ops = options.ops ?? windowsEfsOps();
  } catch {
    return;
  }
  const rootAttrs = ops.getAttributes(options.machineDir ?? MACHINE_DIR);
  if (rootAttrs === null || !hasWinFlag(rootAttrs, FILE_ATTRIBUTE_ENCRYPTED)) {
    return;
  }
  const stack = [...paths];
  while (stack.length > 0) {
    const target = stack.pop();
    if (target === undefined) {
      continue;
    }
    const info = lstatSync(target, { throwIfNoEntry: false });
    if (!info || info.isSymbolicLink()) {
      continue;
    }
    if (info.isFile()) {
      encryptSingleFile(target, ops);
      continue;
    }
    if (!info.isDirectory() || isReparseDir(target, ops)) {
      continue;
    }
    markDirectoryEncrypted(target, ops);
    for (const entry of readEntriesSafe(target)) {
      if (!entry.isSymbolicLink()) {
        stack.push(join(target, entry.name));
      }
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
  return stored?.status ?? { reason: "pending_restart", state: "off" };
}
