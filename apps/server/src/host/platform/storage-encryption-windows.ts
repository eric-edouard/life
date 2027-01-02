import { dlopen, FFIType } from "bun:ffi";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import type { Dirent } from "node:fs";
import { isAbsolute, join, relative, resolve, sep, win32 } from "node:path";

import { clock, MIN, SECOND } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { MACHINE_DIR, WINDOWS } from "../../core/platform";
import { powershellCommandOf } from "../../core/windows-powershell";

// Windows EFS storage encryption on Life's machine folder (`MACHINE_DIR`, `%LOCALAPPDATA%\Life`).
// Runs in a bounded, resumable child process (`life encrypt-storage`) at Windows supervisor startup before any child
// opens SQLite or Git stores, and only once backups are on, verified on this computer, and the recovery key is saved.

export type StorageEncryptionOffReason =
  | "failed"
  | "key_not_saved"
  | "key_unreadable"
  | "no_backup"
  | "no_voice_backup"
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
  hasBackupKey: boolean;
  hasVerifiedBackup: boolean;
  hasVerifiedVoiceBackup: boolean;
  hasVoiceRecordings: boolean;
  isKeyUnsaved: boolean;
}

export interface WinEfsOps {
  /** Calls `EncryptFileW` on a file or directory; returns true on success. */
  encrypt: (path: string) => boolean;
  /** Calls `GetFileAttributesW`; returns null on `INVALID_FILE_ATTRIBUTES`. */
  getAttributes: (path: string) => number | null;
  /** Cold-path probe called only when EFS fails: returns true iff Windows reports EFS unsupported (Home/policy). */
  probeUnsupported: (machineDir: string) => boolean;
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
  failedDirs: number;
  failedFiles: number;
  plainFiles: number;
  status: StorageEncryptionStatus;
  totalFiles: number;
}

export interface WindowsStorageEncryptionOptions {
  budgetMs?: number;
  eligibility: StorageEncryptionEligibilityInput;
  /** A new install with nothing of the owner's in it yet needs no backup first (`encryptNewInstall`). */
  isNewInstall?: boolean;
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

const INVALID_FILE_ATTRIBUTES = 0xffff_ffff;
const FILE_SUPPORTS_ENCRYPTION = 0x0002_0000;

/** Full-pass bound (30 min) so a large first pass finishes in one go while never hanging forever. */
export const DEFAULT_ENCRYPTION_BUDGET_MS = 30 * MIN;

/** Top-level non-personal folders under `MACHINE_DIR` excluded from EFS sweep and counts (logs stay outside per plan). */
const EXCLUDED_TOP_LEVEL_DIRS = new Set(["logs", "tray"]);

/** Single-bit flag helpers without bitwise operators (exact for power-of-two Win32 attribute masks). */
export const hasWinFlag = (bits: number, flag: number): boolean =>
  Math.floor(bits / flag) % 2 === 1;

export const addWinFlag = (bits: number, flag: number): number =>
  hasWinFlag(bits, flag) ? bits : bits + flag;

export const clearWinFlag = (bits: number, flag: number): number =>
  hasWinFlag(bits, flag) ? bits - flag : bits;

/** Persisted status file inside `MACHINE_DIR` so status reads (`appAnswer`) stay O(1). */
export const storageEncryptionStatusFileOf = (machineDir = MACHINE_DIR) =>
  join(machineDir, "storage-encryption.json");

/** Pure eligibility gate: no encryption without verified backup on this host, readable+saved key, and verified voice backup when recordings exist. */
export function storageEncryptionEligibilityOf(
  input: StorageEncryptionEligibilityInput
):
  | { eligible: true }
  | {
      eligible: false;
      reason:
        | "key_not_saved"
        | "key_unreadable"
        | "no_backup"
        | "no_voice_backup";
    } {
  if (!input.backupOn || !input.hasVerifiedBackup) {
    return { eligible: false, reason: "no_backup" };
  }
  if (!input.hasBackupKey) {
    return { eligible: false, reason: "key_unreadable" };
  }
  if (input.isKeyUnsaved) {
    return { eligible: false, reason: "key_not_saved" };
  }
  if (input.hasVoiceRecordings && !input.hasVerifiedVoiceBackup) {
    return { eligible: false, reason: "no_voice_backup" };
  }
  return { eligible: true };
}

/** Whether `target` resolves inside `root` (or equals `root`). Case-insensitive on Windows. */
export function isPathInsideDir(
  root: string,
  target: string,
  windows = WINDOWS
): boolean {
  const r = windows ? win32.resolve(root).toLowerCase() : resolve(root);
  const t = windows ? win32.resolve(target).toLowerCase() : resolve(target);
  const rel = windows ? win32.relative(r, t) : relative(r, t);
  if (rel === "") {
    return true;
  }
  const slash = windows ? "\\" : sep;
  return !(
    rel === ".." ||
    rel.startsWith(`..${slash}`) ||
    (windows ? win32.isAbsolute(rel) : isAbsolute(rel))
  );
}

/** Null-terminated UTF-16LE buffer with `win32.normalize` and extended-length `\\?\` prefix for absolute Windows drive paths. */
function toWidePath(path: string, extended = true): Uint16Array {
  const norm = extended ? win32.normalize(path) : path;
  const prefixed =
    extended && /^[A-Za-z]:\\/u.test(norm) && !norm.startsWith("\\\\?\\")
      ? `\\\\?\\${norm}`
      : norm;
  const buf = new Uint16Array(prefixed.length + 1);
  for (let i = 0; i < prefixed.length; i += 1) {
    buf[i] = prefixed.charCodeAt(i);
  }
  return buf;
}

/** Extracts the Windows volume root (e.g. `C:\`) for `GetVolumeInformationW`, or undefined for non-drive paths. */
function volumeRootOf(path: string): string | undefined {
  const { root } = win32.parse(win32.normalize(path));
  return /^[A-Za-z]:\\$/u.test(root) ? root : undefined;
}

/**
 * Cold-path atomic probe run only when `EncryptFileW` fails: tries `[IO.File]::Encrypt` on a temporary file in PowerShell
 * and inspects the exception's HResult/Win32 code (50, 6010, 6014, 6015 = EFS unsupported/disabled on this Windows edition).
 */
function probeEfsUnsupportedOnWindows(machineDir: string): boolean {
  const script = [
    "$p = Join-Path $env:LIFE_EFS_PROBE_DIR ('efs-probe-' + [guid]::NewGuid().ToString('N') + '.tmp')",
    "try {",
    "  [IO.File]::WriteAllText($p, '')",
    "  [IO.File]::Encrypt($p)",
    "  exit 1",
    "} catch {",
    "  $code = $_.Exception.HResult -band 0xFFFF",
    "  if ($code -in @(50, 6010, 6014, 6015)) { exit 0 }",
    "  exit 1",
    "} finally {",
    "  Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue",
    "}",
  ].join("\n");
  try {
    const out = Bun.spawnSync(powershellCommandOf(script), {
      env: { ...process.env, LIFE_EFS_PROBE_DIR: machineDir },
      stderr: "ignore",
      stdin: "ignore",
      stdout: "ignore",
      timeout: 15 * SECOND,
      windowsHide: true,
    });
    return out.exitCode === 0;
  } catch {
    return false;
  }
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
    probeUnsupported: probeEfsUnsupportedOnWindows,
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

/** Marks a directory with EFS so newly created files inherit encryption. */
function markDirectoryEncrypted(path: string, ops: WinEfsOps): boolean {
  const attrs = ops.getAttributes(path);
  if (attrs === null) {
    return false;
  }
  if (
    hasWinFlag(attrs, FILE_ATTRIBUTE_REPARSE_POINT) ||
    hasWinFlag(attrs, FILE_ATTRIBUTE_ENCRYPTED)
  ) {
    return true;
  }
  return ops.encrypt(path);
}

/** Whether `machineDir` already carries `FILE_ATTRIBUTE_ENCRYPTED` on disk. */
export function isRootAlreadyEncrypted(
  machineDir = MACHINE_DIR,
  ops?: WinEfsOps
): boolean {
  if (!WINDOWS && ops === undefined) {
    return false;
  }
  try {
    const attrs = (ops ?? windowsEfsOps()).getAttributes(machineDir);
    return attrs !== null && hasWinFlag(attrs, FILE_ATTRIBUTE_ENCRYPTED);
  } catch {
    return false;
  }
}

function isReparseDir(path: string, ops: WinEfsOps): boolean {
  const attrs = ops.getAttributes(path);
  return attrs !== null && hasWinFlag(attrs, FILE_ATTRIBUTE_REPARSE_POINT);
}

/** Walks `machineDir` iteratively, skipping top-level `Logs`/`tray` and counting any unreadable or unmarkable folders. */
function collectAndMarkDirectories(
  machineDir: string,
  ops: WinEfsOps
): { failedDirs: number; files: string[] } {
  const dirs: { dir: string; topLevel: boolean }[] = [
    { dir: machineDir, topLevel: true },
  ];
  const files: string[] = [];
  let failedDirs = 0;
  while (dirs.length > 0) {
    const next = dirs.pop();
    if (next === undefined) {
      continue;
    }
    let entries: Dirent[];
    try {
      entries = readdirSync(next.dir, { withFileTypes: true });
    } catch {
      failedDirs += 1;
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (
        next.topLevel &&
        entry.isDirectory() &&
        EXCLUDED_TOP_LEVEL_DIRS.has(entry.name.toLowerCase())
      ) {
        continue;
      }
      const full = join(next.dir, entry.name);
      if (entry.isDirectory() && !isReparseDir(full, ops)) {
        if (!markDirectoryEncrypted(full, ops)) {
          failedDirs += 1;
        }
        dirs.push({ dir: full, topLevel: false });
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
  }
  return { failedDirs, files };
}

interface FileSweepCounts {
  alreadyEncryptedFiles: number;
  budgetExhausted: boolean;
  encryptedBytes: number;
  encryptedFiles: number;
  failedFiles: number;
  plainFiles: number;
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

function sweepFiles(
  files: readonly string[],
  ops: WinEfsOps,
  started: number,
  budgetMs: number,
  onFirstPlain: () => void,
  maxFiles?: number
): FileSweepCounts {
  const c: FileSweepCounts = {
    alreadyEncryptedFiles: 0,
    budgetExhausted: false,
    encryptedBytes: 0,
    encryptedFiles: 0,
    failedFiles: 0,
    plainFiles: 0,
  };
  let markedInProgress = false;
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
    if (!markedInProgress) {
      markedInProgress = true;
      onFirstPlain();
    }
    const hitCap = maxFiles !== undefined && c.encryptedFiles >= maxFiles;
    if (hitCap || performance.now() - started >= budgetMs) {
      c.budgetExhausted = true;
      c.plainFiles += 1;
      continue;
    }
    const outcome = encryptSingleFile(file, ops);
    if (outcome === "encrypted") {
      c.encryptedFiles += 1;
      c.encryptedBytes += lstatSync(file, { throwIfNoEntry: false })?.size ?? 0;
    } else if (outcome === "already_encrypted") {
      c.alreadyEncryptedFiles += 1;
    } else if (outcome === "failed") {
      c.failedFiles += 1;
      c.plainFiles += 1;
    }
  }
  return c;
}

function classifySweepStatus(
  c: FileSweepCounts,
  failedDirs: number,
  probeUnsupported: () => boolean
): StorageEncryptionStatus {
  if (c.plainFiles === 0 && c.failedFiles === 0 && failedDirs === 0) {
    return { state: "on" };
  }
  if (
    c.encryptedFiles === 0 &&
    c.alreadyEncryptedFiles === 0 &&
    c.failedFiles > 0 &&
    !c.budgetExhausted
  ) {
    return {
      reason: probeUnsupported() ? "unsupported_os" : "failed",
      state: "off",
    };
  }
  return { plainFiles: Math.max(c.plainFiles, failedDirs), state: "partial" };
}

/**
 * Resumable, bounded EFS encryption pass over `machineDir`.
 * - Never starts encrypting an ineligible install; if already encrypted on disk, still sweeps moved-in plain files.
 * - Excludes `Logs\` and `tray\`; writes `partial` before encrypting plain files so a crash never leaves `on`.
 * - Counts unreadable/unmarkable folders and failed files as not `on`; never throws.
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
    counts: Partial<FileSweepCounts> & {
      failedDirs?: number;
      totalFiles?: number;
    } = {},
    write = true
  ): WindowsStorageEncryptionResult => {
    const durationMs = Math.max(0, Math.round(performance.now() - started));
    const result: WindowsStorageEncryptionResult = {
      alreadyEncryptedFiles: counts.alreadyEncryptedFiles ?? 0,
      durationMs,
      encryptedBytes: counts.encryptedBytes ?? 0,
      encryptedFiles: counts.encryptedFiles ?? 0,
      failedDirs: counts.failedDirs ?? 0,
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
      failedDirs: result.failedDirs,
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

  const gate = storageEncryptionEligibilityOf(options.eligibility);
  const alreadyEncrypted = isRootAlreadyEncrypted(machineDir, ops);
  if (!gate.eligible && !alreadyEncrypted && options.isNewInstall !== true) {
    return finish({ reason: gate.reason, state: "off" }, {}, false);
  }

  const root = options.volumeRoot ?? volumeRootOf(machineDir);
  if (root !== undefined && ops.supportsEncryption(root) === false) {
    return finish({ reason: "unsupported_filesystem", state: "off" });
  }

  if (!markDirectoryEncrypted(machineDir, ops)) {
    const reason = ops.probeUnsupported(machineDir)
      ? "unsupported_os"
      : "failed";
    return finish({ reason, state: "off" });
  }

  const { failedDirs, files } = collectAndMarkDirectories(machineDir, ops);
  const markPartialInProgress = () => {
    persistStatus(statusFile, {
      at: clock().toISOString(),
      durationMs: Math.max(0, Math.round(performance.now() - started)),
      encryptedBytes: 0,
      encryptedFiles: 0,
      status: { plainFiles: Math.max(1, files.length), state: "partial" },
      totalFiles: files.length,
    });
  };
  const counts = sweepFiles(
    files,
    ops,
    started,
    budgetMs,
    markPartialInProgress,
    options.maxFiles
  );
  const status = classifySweepStatus(counts, failedDirs, () =>
    ops.probeUnsupported(machineDir)
  );
  return finish(status, { ...counts, failedDirs, totalFiles: files.length });
}

/**
 * Encrypts moved-in or restored paths inside `machineDir` when Windows EFS is active on `machineDir`.
 * Ignores paths outside `machineDir`; records `partial` if any file or folder fails so status never stays `on`.
 */
export function encryptPathsIfWindowsEncrypted(
  paths: readonly string[],
  options: { machineDir?: string; ops?: WinEfsOps; statusFile?: string } = {}
): { failed: number } {
  if (!WINDOWS && options.ops === undefined) {
    return { failed: 0 };
  }
  const machineDir = options.machineDir ?? MACHINE_DIR;
  let ops: WinEfsOps;
  try {
    ops = options.ops ?? windowsEfsOps();
  } catch {
    return { failed: 0 };
  }
  if (!isRootAlreadyEncrypted(machineDir, ops)) {
    return { failed: 0 };
  }
  const useWinPaths = WINDOWS || /^[A-Za-z]:\\/u.test(machineDir);
  const stack = paths.filter((p) =>
    isPathInsideDir(machineDir, p, useWinPaths)
  );
  let failed = 0;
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
      if (encryptSingleFile(target, ops) === "failed") {
        failed += 1;
      }
      continue;
    }
    if (!info.isDirectory() || isReparseDir(target, ops)) {
      continue;
    }
    if (!markDirectoryEncrypted(target, ops)) {
      failed += 1;
    }
    try {
      for (const entry of readdirSync(target, { withFileTypes: true })) {
        if (!entry.isSymbolicLink()) {
          stack.push(join(target, entry.name));
        }
      }
    } catch {
      failed += 1;
    }
  }
  if (failed > 0) {
    persistStatus(
      options.statusFile ?? storageEncryptionStatusFileOf(machineDir),
      {
        at: clock().toISOString(),
        durationMs: 0,
        encryptedBytes: 0,
        encryptedFiles: 0,
        status: { plainFiles: failed, state: "partial" },
        totalFiles: failed,
      }
    );
  }
  return { failed };
}

/** Why Windows can never encrypt here, or undefined when it can. Asks Windows itself, so only after it failed. */
const inabilityOf = (
  machineDir: string,
  ops: WinEfsOps,
  root = volumeRootOf(machineDir)
): "unsupported_filesystem" | "unsupported_os" | undefined =>
  root !== undefined && ops.supportsEncryption(root) === false
    ? "unsupported_filesystem"
    : ops.probeUnsupported(machineDir)
      ? "unsupported_os"
      : undefined;

/** Keeps why a new install could not be encrypted, when Windows never can: setup and Settings say so. */
export function recordInability(
  machineDir = MACHINE_DIR,
  ops?: WinEfsOps
): void {
  if (!WINDOWS && !ops) return;
  const reason = inabilityOf(machineDir, ops ?? windowsEfsOps());
  if (reason === undefined) return;
  persistStatus(storageEncryptionStatusFileOf(machineDir), {
    at: clock().toISOString(),
    durationMs: 0,
    encryptedBytes: 0,
    encryptedFiles: 0,
    status: { reason, state: "off" },
    totalFiles: 0,
  });
}

/**
 * O(1) truthful status read for `appAnswer()` (used by Windows setup and Mac `life app`).
 * Checks eligibility first; if already encrypted on disk when eligibility is later lost, still reports true disk state.
 */
export function readStorageEncryptionStatus(
  eligibility: StorageEncryptionEligibilityInput,
  options: {
    isWindows?: boolean;
    machineDir?: string;
    ops?: WinEfsOps;
    statusFile?: string;
  } = {}
): StorageEncryptionStatus {
  const isWin = options.isWindows ?? WINDOWS;
  const machineDir = options.machineDir ?? MACHINE_DIR;
  const statusFile =
    options.statusFile ?? storageEncryptionStatusFileOf(machineDir);
  const stored = readJson<StoredStorageEncryption>(statusFile);
  const gate = storageEncryptionEligibilityOf(eligibility);

  if (!gate.eligible) {
    // If already encrypted on disk before eligibility was lost, report the true disk state rather than claiming off.
    if (
      isWin &&
      stored?.status !== undefined &&
      (stored.status.state === "on" || stored.status.state === "partial") &&
      isRootAlreadyEncrypted(machineDir, options.ops)
    ) {
      return stored.status;
    }
    // A backup would not help there: never ask for one first.
    if (
      isWin &&
      stored?.status.state === "off" &&
      stored.status.reason.startsWith("unsupported_")
    ) {
      return stored.status;
    }
    return { reason: gate.reason, state: "off" };
  }
  if (!isWin) {
    return { reason: "unsupported_os", state: "off" };
  }
  return stored?.status ?? { reason: "pending_restart", state: "off" };
}
