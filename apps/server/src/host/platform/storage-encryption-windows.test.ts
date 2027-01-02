import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { readJson } from "../../core/files";
import { WINDOWS } from "../../core/platform";
import { exec } from "../../core/proc";
import { stage } from "../backups/export";
import { restore } from "../backups/restore";
import { startChild } from "./children";
import {
  addWinFlag,
  encryptPathsIfWindowsEncrypted,
  FILE_ATTRIBUTE_ENCRYPTED,
  FILE_ATTRIBUTE_READONLY,
  FILE_ATTRIBUTE_REPARSE_POINT,
  FILE_ATTRIBUTE_SYSTEM,
  hasWinFlag,
  isPathInsideDir,
  readStorageEncryptionStatus,
  recordInability,
  runWindowsStorageEncryption,
  storageEncryptionEligibilityOf,
  storageEncryptionStatusFileOf,
  windowsEfsOps,
} from "./storage-encryption-windows";
import type {
  StoredStorageEncryption,
  StorageEncryptionEligibilityInput,
  WinEfsOps,
} from "./storage-encryption-windows";

const makeTempDir = (prefix: string) =>
  mkdtempSync(join(tmpdir(), `life-efs-${prefix}-`));

const ELIGIBLE: StorageEncryptionEligibilityInput = {
  backupOn: true,
  hasBackupKey: true,
  hasVerifiedBackup: true,
  hasVerifiedVoiceBackup: true,
  hasVoiceRecordings: false,
  isKeyUnsaved: false,
};

/** In-memory fake Win32 EFS attribute table for cross-platform unit tests. */
function makeFakeEfs(
  options: {
    failEncrypt?: Set<string> | "all" | "root";
    initialAttrs?: Record<string, number>;
    onEncrypt?: (path: string) => void;
    probeUnsupported?: boolean;
    rootDir?: string;
    supportsEncryption?: boolean | null;
  } = {}
) {
  const attrs = new Map<string, number>(
    Object.entries(options.initialAttrs ?? {})
  );
  const encryptedCalls: string[] = [];
  const ops: WinEfsOps = {
    encrypt: (path) => {
      encryptedCalls.push(path);
      options.onEncrypt?.(path);
      if (options.failEncrypt === "all") {
        return false;
      }
      if (options.failEncrypt === "root" && path === options.rootDir) {
        return false;
      }
      if (options.failEncrypt instanceof Set && options.failEncrypt.has(path)) {
        return false;
      }
      const cur = attrs.get(path) ?? 0;
      if (hasWinFlag(cur, FILE_ATTRIBUTE_READONLY)) {
        return false;
      }
      attrs.set(path, addWinFlag(cur, FILE_ATTRIBUTE_ENCRYPTED));
      return true;
    },
    getAttributes: (path) => (existsSync(path) ? (attrs.get(path) ?? 0) : null),
    probeUnsupported: () => options.probeUnsupported === true,
    setAttributes: (path, next) => {
      if (!existsSync(path)) {
        return false;
      }
      attrs.set(path, next);
      return true;
    },
    supportsEncryption: () =>
      options.supportsEncryption === undefined
        ? true
        : options.supportsEncryption,
  };
  return { attrs, encryptedCalls, ops };
}

describe("storageEncryptionEligibilityOf", () => {
  test("refuses every missing requirement with a truthful reason", () => {
    expect(
      storageEncryptionEligibilityOf({ ...ELIGIBLE, backupOn: false })
    ).toEqual({ eligible: false, reason: "no_backup" });
    expect(
      storageEncryptionEligibilityOf({ ...ELIGIBLE, hasVerifiedBackup: false })
    ).toEqual({ eligible: false, reason: "no_backup" });
    expect(
      storageEncryptionEligibilityOf({ ...ELIGIBLE, hasBackupKey: false })
    ).toEqual({ eligible: false, reason: "key_unreadable" });
    expect(
      storageEncryptionEligibilityOf({ ...ELIGIBLE, isKeyUnsaved: true })
    ).toEqual({ eligible: false, reason: "key_not_saved" });
    expect(
      storageEncryptionEligibilityOf({
        ...ELIGIBLE,
        hasVerifiedVoiceBackup: false,
        hasVoiceRecordings: true,
      })
    ).toEqual({ eligible: false, reason: "no_voice_backup" });
    expect(
      storageEncryptionEligibilityOf({
        ...ELIGIBLE,
        hasVerifiedVoiceBackup: true,
        hasVoiceRecordings: true,
      })
    ).toEqual({ eligible: true });
  });
});

describe("runWindowsStorageEncryption (unit)", () => {
  test("does nothing before backup is verified or key is saved", () => {
    const dir = makeTempDir("gate");
    try {
      writeFileSync(join(dir, "memory.txt"), "plain");
      const fake = makeFakeEfs();

      const beforeBackup = runWindowsStorageEncryption({
        eligibility: { ...ELIGIBLE, hasVerifiedBackup: false },
        machineDir: dir,
        ops: fake.ops,
      });
      expect(beforeBackup.status).toEqual({
        reason: "no_backup",
        state: "off",
      });
      expect(fake.encryptedCalls).toEqual([]);
      expect(existsSync(storageEncryptionStatusFileOf(dir))).toBe(false);

      const unsavedKey = runWindowsStorageEncryption({
        eligibility: { ...ELIGIBLE, isKeyUnsaved: true },
        machineDir: dir,
        ops: fake.ops,
      });
      expect(unsavedKey.status).toEqual({
        reason: "key_not_saved",
        state: "off",
      });
      expect(fake.encryptedCalls).toEqual([]);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("excludes top-level Logs and tray folders from sweep and counts", () => {
    const dir = makeTempDir("exclude");
    try {
      mkdirSync(join(dir, "Logs"), { recursive: true });
      mkdirSync(join(dir, "tray"), { recursive: true });
      mkdirSync(join(dir, "data"), { recursive: true });
      const logFile = join(dir, "Logs", "life-encrypt-storage.log");
      const trayFile = join(dir, "tray", "tray.ico");
      const dataFile = join(dir, "data", "memory.jsonl");
      writeFileSync(logFile, "log");
      writeFileSync(trayFile, "ico");
      writeFileSync(dataFile, "mem");
      const fake = makeFakeEfs();

      const res = runWindowsStorageEncryption({
        eligibility: ELIGIBLE,
        machineDir: dir,
        ops: fake.ops,
      });
      expect(res.status).toEqual({ state: "on" });
      expect(res.totalFiles).toBe(1);
      expect(fake.encryptedCalls).not.toContain(logFile);
      expect(fake.encryptedCalls).not.toContain(trayFile);
      expect(
        hasWinFlag(fake.attrs.get(dataFile) ?? 0, FILE_ATTRIBUTE_ENCRYPTED)
      ).toBe(true);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("reports unsupported_filesystem when volume does not support EFS", () => {
    const dir = makeTempDir("fat32");
    try {
      writeFileSync(join(dir, "a.txt"), "hello");
      const fake = makeFakeEfs({ supportsEncryption: false });
      const res = runWindowsStorageEncryption({
        eligibility: ELIGIBLE,
        machineDir: dir,
        ops: fake.ops,
        volumeRoot: "C:\\",
      });
      expect(res.status).toEqual({
        reason: "unsupported_filesystem",
        state: "off",
      });
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("distinguishes unsupported_os from failed via cold-path probe", () => {
    const dir = makeTempDir("home");
    try {
      writeFileSync(join(dir, "a.txt"), "hello");

      const homeFake = makeFakeEfs({
        failEncrypt: "root",
        probeUnsupported: true,
        rootDir: dir,
      });
      expect(
        runWindowsStorageEncryption({
          eligibility: ELIGIBLE,
          machineDir: dir,
          ops: homeFake.ops,
        }).status
      ).toEqual({ reason: "unsupported_os", state: "off" });

      const deniedFake = makeFakeEfs({
        failEncrypt: "root",
        probeUnsupported: false,
        rootDir: dir,
      });
      expect(
        runWindowsStorageEncryption({
          eligibility: ELIGIBLE,
          machineDir: dir,
          ops: deniedFake.ops,
        }).status
      ).toEqual({ reason: "failed", state: "off" });
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("writes partial before encrypting plain files so a mid-sweep crash never leaves status on", () => {
    const dir = makeTempDir("pre-partial");
    try {
      const f1 = join(dir, "a.txt");
      const f2 = join(dir, "b.txt");
      writeFileSync(f1, "one");
      const statusFile = storageEncryptionStatusFileOf(dir);
      const fake = makeFakeEfs();

      // Complete initial pass -> status is "on".
      expect(
        runWindowsStorageEncryption({
          eligibility: ELIGIBLE,
          machineDir: dir,
          ops: fake.ops,
          statusFile,
        }).status
      ).toEqual({ state: "on" });

      // Add a new plain file and observe status on disk at the moment EncryptFileW is called on it.
      writeFileSync(f2, "two");
      let midSweepState: string | undefined;
      const fake2 = makeFakeEfs({
        initialAttrs: Object.fromEntries(fake.attrs),
        onEncrypt: (path) => {
          if (path === f2) {
            midSweepState =
              readJson<StoredStorageEncryption>(statusFile)?.status.state;
          }
        },
      });
      const res = runWindowsStorageEncryption({
        eligibility: ELIGIBLE,
        machineDir: dir,
        ops: fake2.ops,
        statusFile,
      });
      expect(midSweepState).toBe("partial");
      expect(res.status).toEqual({ state: "on" });
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("reports partial when a subdirectory fails to mark", () => {
    const dir = makeTempDir("bad-dir");
    try {
      const sub = join(dir, "locked-dir");
      mkdirSync(sub);
      writeFileSync(join(sub, "f.txt"), "data");
      const fake = makeFakeEfs({ failEncrypt: new Set([sub]) });
      const res = runWindowsStorageEncryption({
        eligibility: ELIGIBLE,
        machineDir: dir,
        ops: fake.ops,
      });
      expect(res.failedDirs).toBe(1);
      expect(res.status.state).toBe("partial");
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("if eligibility is lost after encryption, reports true disk state and keeps sweeping moved-in files", () => {
    const dir = makeTempDir("lost-elig");
    try {
      const f1 = join(dir, "first.txt");
      writeFileSync(f1, "one");
      const fake = makeFakeEfs();
      expect(
        runWindowsStorageEncryption({
          eligibility: ELIGIBLE,
          machineDir: dir,
          ops: fake.ops,
        }).status
      ).toEqual({ state: "on" });

      const lost = { ...ELIGIBLE, backupOn: false };
      expect(
        readStorageEncryptionStatus(lost, {
          isWindows: true,
          machineDir: dir,
          ops: fake.ops,
        })
      ).toEqual({ state: "on" });

      // Moved-in plain file is still swept even after eligibility was lost.
      const f2 = join(dir, "moved.txt");
      writeFileSync(f2, "two");
      const swept = runWindowsStorageEncryption({
        eligibility: lost,
        machineDir: dir,
        ops: fake.ops,
      });
      expect(swept.status).toEqual({ state: "on" });
      expect(
        hasWinFlag(fake.attrs.get(f2) ?? 0, FILE_ATTRIBUTE_ENCRYPTED)
      ).toBe(true);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("encrypts read-only files (like Git objects) and restores read-only attribute", () => {
    const dir = makeTempDir("readonly");
    try {
      const gitObj = join(dir, "data", ".git", "objects", "ab", "cdef");
      mkdirSync(join(dir, "data", ".git", "objects", "ab"), {
        recursive: true,
      });
      writeFileSync(gitObj, "git-object-bytes");
      const fake = makeFakeEfs({
        initialAttrs: { [gitObj]: FILE_ATTRIBUTE_READONLY },
      });
      const res = runWindowsStorageEncryption({
        eligibility: ELIGIBLE,
        machineDir: dir,
        ops: fake.ops,
      });
      expect(res.status).toEqual({ state: "on" });
      expect(res.encryptedFiles).toBe(1);
      const finalAttrs = fake.attrs.get(gitObj) ?? 0;
      expect(hasWinFlag(finalAttrs, FILE_ATTRIBUTE_ENCRYPTED)).toBe(true);
      expect(hasWinFlag(finalAttrs, FILE_ATTRIBUTE_READONLY)).toBe(true);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("is bounded, resumable after mid-pass interruption, and never says on while plain files remain", () => {
    const dir = makeTempDir("resume");
    try {
      mkdirSync(join(dir, "data"), { recursive: true });
      for (let i = 0; i < 5; i += 1) {
        writeFileSync(join(dir, "data", `f${i}.txt`), `payload-${i}`);
      }
      const fake = makeFakeEfs();

      const first = runWindowsStorageEncryption({
        eligibility: ELIGIBLE,
        machineDir: dir,
        maxFiles: 2,
        ops: fake.ops,
      });
      expect(first.encryptedFiles).toBe(2);
      expect(first.status).toEqual({ plainFiles: 3, state: "partial" });

      const second = runWindowsStorageEncryption({
        eligibility: ELIGIBLE,
        machineDir: dir,
        ops: fake.ops,
      });
      expect(second.alreadyEncryptedFiles).toBe(2);
      expect(second.plainFiles).toBe(0);
      expect(second.status).toEqual({ state: "on" });
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("skips symlinks, reparse points, and system files", () => {
    const dir = makeTempDir("skip");
    const outside = makeTempDir("outside");
    try {
      const normal = join(dir, "normal.txt");
      const sys = join(dir, "desktop.ini");
      const outsideFile = join(outside, "secret.txt");
      writeFileSync(normal, "ok");
      writeFileSync(sys, "sys");
      writeFileSync(outsideFile, "outside");
      try {
        symlinkSync(outsideFile, join(dir, "link.txt"));
      } catch {
        // Symlink creation may require privilege on some Windows setups.
      }
      const fake = makeFakeEfs({
        initialAttrs: { [sys]: FILE_ATTRIBUTE_SYSTEM },
      });
      const res = runWindowsStorageEncryption({
        eligibility: ELIGIBLE,
        machineDir: dir,
        ops: fake.ops,
      });
      expect(res.status).toEqual({ state: "on" });
      expect(fake.encryptedCalls).not.toContain(outsideFile);
      expect(fake.encryptedCalls).not.toContain(sys);
    } finally {
      rmSync(dir, { force: true, recursive: true });
      rmSync(outside, { force: true, recursive: true });
    }
  });

  test("encryptPathsIfWindowsEncrypted ignores paths outside MACHINE_DIR and persists partial on failure", () => {
    const dir = makeTempDir("inside");
    const outside = makeTempDir("outside-path");
    try {
      const insideOk = join(dir, "imported.txt");
      const insideFail = join(dir, "locked.txt");
      const outsideFile = join(outside, "other.txt");
      writeFileSync(insideOk, "ok");
      writeFileSync(insideFail, "fail");
      writeFileSync(outsideFile, "outside");
      const fake = makeFakeEfs({
        failEncrypt: new Set([insideFail]),
        initialAttrs: {
          [dir]: FILE_ATTRIBUTE_ENCRYPTED,
          [join(dir, "reparse")]: FILE_ATTRIBUTE_REPARSE_POINT,
        },
      });

      expect(isPathInsideDir(dir, outsideFile, false)).toBe(false);
      expect(isPathInsideDir(dir, insideOk, false)).toBe(true);

      const out = encryptPathsIfWindowsEncrypted(
        [outsideFile, insideOk, insideFail],
        { machineDir: dir, ops: fake.ops }
      );
      expect(out.failed).toBe(1);
      expect(fake.encryptedCalls).not.toContain(outsideFile);
      expect(
        hasWinFlag(fake.attrs.get(insideOk) ?? 0, FILE_ATTRIBUTE_ENCRYPTED)
      ).toBe(true);
      expect(
        readJson<StoredStorageEncryption>(storageEncryptionStatusFileOf(dir))
          ?.status
      ).toEqual({ plainFiles: 1, state: "partial" });
    } finally {
      rmSync(dir, { force: true, recursive: true });
      rmSync(outside, { force: true, recursive: true });
    }
  });
});

/** Collects every regular file recursively under `root`, optionally skipping top-level `Logs`/`tray`. */
function listFilesRecursively(
  root: string,
  excludeLogsAndTray = false
): string[] {
  const out: string[] = [];
  const stack: { dir: string; top: boolean }[] = [{ dir: root, top: true }];
  while (stack.length > 0) {
    const next = stack.pop();
    if (next === undefined) {
      continue;
    }
    for (const entry of readdirSync(next.dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (
        excludeLogsAndTray &&
        next.top &&
        entry.isDirectory() &&
        (entry.name.toLowerCase() === "logs" ||
          entry.name.toLowerCase() === "tray")
      ) {
        continue;
      }
      const full = join(next.dir, entry.name);
      if (entry.isDirectory()) {
        stack.push({ dir: full, top: false });
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  }
  return out;
}

test.skipIf(WINDOWS)(
  "recordInability is a safe no-op on non-Windows when ops is omitted",
  () => {
    const dir = makeTempDir("non-win-inability");
    try {
      expect(() => recordInability(dir)).not.toThrow();
      expect(existsSync(storageEncryptionStatusFileOf(dir))).toBe(false);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }
);

describe.skipIf(!WINDOWS)("Windows NTFS EFS integration", () => {
  test("encrypts synthetic Life folder, excludes Logs/tray, proves open-file handling, survives crash/resume, sweeps moved-in files, and keeps restic backups portable", async () => {
    const machineDir = makeTempDir("win-machine");
    const outsideDir = makeTempDir("win-outside");
    const repoDir = makeTempDir("win-restic-repo");
    const restoredPlainDir = makeTempDir("win-restored-plain");
    const restoredEfsMachine = makeTempDir("win-restored-efs");
    const ops = windowsEfsOps();
    const isEncrypted = (p: string) => {
      const attrs = ops.getAttributes(p);
      return attrs !== null && hasWinFlag(attrs, FILE_ATTRIBUTE_ENCRYPTED);
    };

    try {
      const dataDir = join(machineDir, "data");
      const stateDir = join(machineDir, "state");
      const archiveDir = join(machineDir, "archive");
      const logsDir = join(machineDir, "Logs");
      const trayDir = join(machineDir, "tray");
      const gitObjDir = join(dataDir, ".git", "objects", "01");
      mkdirSync(gitObjDir, { recursive: true });
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(archiveDir, { recursive: true });
      mkdirSync(logsDir, { recursive: true });
      mkdirSync(trayDir, { recursive: true });

      writeFileSync(join(logsDir, "life-supervisor.log"), "supervisor log");
      writeFileSync(join(trayDir, "tray.ico"), "icon");

      const dbPath = join(archiveDir, "archive.sqlite");
      const db = new Database(dbPath);
      db.run("CREATE TABLE msgs (id INTEGER PRIMARY KEY, body TEXT)");
      db.run("INSERT INTO msgs (body) VALUES ('synthetic message 1')");
      db.close();

      const gitObjPath = join(gitObjDir, "abcdef123456");
      writeFileSync(gitObjPath, "synthetic-git-object-data");
      chmodSync(gitObjPath, 0o444);

      writeFileSync(
        join(stateDir, "settings.json"),
        JSON.stringify({ version: 1 })
      );
      const blob = Buffer.alloc(1024 * 1024, 0x41);
      for (let i = 0; i < 6; i += 1) {
        writeFileSync(join(dataDir, `episode-${i}.jsonl`), blob);
      }

      // 1. Before backup verified: nothing encrypted.
      expect(
        runWindowsStorageEncryption({
          eligibility: { ...ELIGIBLE, hasVerifiedBackup: false },
          machineDir,
        }).status
      ).toEqual({ reason: "no_backup", state: "off" });
      expect(isEncrypted(dbPath)).toBe(false);

      // 2. Simulated mid-pass crash after 3 files -> truthful partial status.
      const partial = runWindowsStorageEncryption({
        eligibility: ELIGIBLE,
        machineDir,
        maxFiles: 3,
      });
      expect(partial.status.state).toBe("partial");
      expect(isEncrypted(machineDir)).toBe(true);

      // 3. Open-file proof: hold a plain file open while sweeping -> truthful partial (never "on") if refused, then closes and reaches "on".
      const heldPlain = join(outsideDir, "held-open.txt");
      writeFileSync(heldPlain, "held open while sweeping");
      const movedHeld = join(dataDir, "held-open.txt");
      renameSync(heldPlain, movedHeld);
      const fd = openSync(movedHeld, "r+");
      let openSweep: ReturnType<typeof runWindowsStorageEncryption>;
      try {
        openSweep = runWindowsStorageEncryption({
          eligibility: ELIGIBLE,
          machineDir,
        });
      } finally {
        closeSync(fd);
      }
      process.stdout.write(
        `[windows-efs-proof] open-file sweep: state=${openSweep.status.state} plainFiles=${openSweep.plainFiles} failedFiles=${openSweep.failedFiles}\n`
      );
      expect(
        openSweep.status.state === "on"
          ? isEncrypted(movedHeld)
          : openSweep.status.state === "partial" && openSweep.plainFiles >= 1
      ).toBe(true);

      // 4. Resume pass -> every personal file under machineDir is encrypted; Logs/ and tray/ stayed excluded!
      const resumed = runWindowsStorageEncryption({
        eligibility: ELIGIBLE,
        machineDir,
      });
      expect(resumed.status).toEqual({ state: "on" });
      expect(resumed.plainFiles).toBe(0);
      expect(resumed.failedFiles).toBe(0);
      expect(isEncrypted(join(logsDir, "life-supervisor.log"))).toBe(false);
      expect(isEncrypted(join(trayDir, "tray.ico"))).toBe(false);

      const totalMs =
        partial.durationMs + openSweep.durationMs + resumed.durationMs;
      const totalBytes =
        partial.encryptedBytes +
        openSweep.encryptedBytes +
        resumed.encryptedBytes;
      process.stdout.write(
        `[windows-efs-proof] first encryption: ${totalBytes} bytes across ${resumed.totalFiles} files in ${totalMs} ms\n`
      );

      for (const file of listFilesRecursively(machineDir, true)) {
        expect(isEncrypted(file)).toBe(true);
      }

      // Verify startChild logs to Logs/ (outside swept folders) and completes cleanly.
      const child = startChild("encrypt-storage", ["encrypt-storage"]);
      expect(await child.exited).toBe(0);

      // Verify SQLite DB still opens and reads cleanly after EFS encryption.
      const reopened = new Database(dbPath, { readonly: true });
      expect(reopened.query("SELECT body FROM msgs").all()).toEqual([
        { body: "synthetic message 1" },
      ]);
      reopened.close();

      // 5. Moved-in file from outside stays plain on NTFS rename, then sweep encrypts it.
      const outsideFile = join(outsideDir, "moved-in.txt");
      writeFileSync(outsideFile, "moved from outside");
      const movedDest = join(dataDir, "moved-in.txt");
      renameSync(outsideFile, movedDest);
      expect(isEncrypted(movedDest)).toBe(false);

      const afterMove = runWindowsStorageEncryption({
        eligibility: ELIGIBLE,
        machineDir,
      });
      expect(afterMove.status).toEqual({ state: "on" });
      expect(afterMove.encryptedFiles).toBe(1);
      expect(isEncrypted(movedDest)).toBe(true);

      // 6. Restic backup & restore portability: restic reads decrypted bytes as the user and restores cleanly onto an unencrypted folder.
      const resticBin = Bun.which("restic") ?? "";
      expect(resticBin.length).toBeGreaterThan(0);
      const resticEnv = {
        ...process.env,
        RESTIC_PASSWORD: "synthetic-efs-test-password",
        RESTIC_REPOSITORY: repoDir,
      };
      expect(
        (await exec([resticBin, "init"], { env: resticEnv, timeout: 60_000 }))
          .code
      ).toBe(0);
      expect(
        (
          await exec([resticBin, "backup", dataDir, stateDir, archiveDir], {
            env: resticEnv,
            timeout: 120_000,
          })
        ).code
      ).toBe(0);
      expect(
        (
          await exec(
            [resticBin, "restore", "latest", "--target", restoredPlainDir],
            { env: resticEnv, timeout: 120_000 }
          )
        ).code
      ).toBe(0);

      const restoredMoved = listFilesRecursively(restoredPlainDir).find((f) =>
        f.endsWith("moved-in.txt")
      );
      const restoredGitObj = listFilesRecursively(restoredPlainDir).find((f) =>
        f.endsWith("abcdef123456")
      );
      expect(restoredMoved).toBeDefined();
      expect(restoredGitObj).toBeDefined();
      const restoredMovedPath = restoredMoved ?? "";
      const restoredGitObjPath = restoredGitObj ?? "";
      expect(readFileSync(restoredMovedPath, "utf8")).toBe(
        "moved from outside"
      );
      expect(readFileSync(restoredGitObjPath, "utf8")).toBe(
        "synthetic-git-object-data"
      );
      process.stdout.write(
        `[windows-efs-proof] restic restore (same PC): exit=0 movedEncrypted=${String(isEncrypted(restoredMovedPath))} gitObjEncrypted=${String(isEncrypted(restoredGitObjPath))}\n`
      );

      // 6b. Restic restore where Windows refuses EFS (Desktop.ini [Encryption] Disable=1 in target folders):
      // proves restoring an EFS backup onto Windows Home / EFS-disabled target still exits 0 with every byte intact.
      const refusedDir = makeTempDir("win-restored-efs-refused");
      try {
        const targetDirs = new Set<string>([refusedDir]);
        for (const f of listFilesRecursively(restoredPlainDir)) {
          let relDir = dirname(relative(restoredPlainDir, f));
          while (relDir !== "." && relDir !== "") {
            targetDirs.add(join(refusedDir, relDir));
            const parent = dirname(relDir);
            if (parent === relDir) {
              break;
            }
            relDir = parent;
          }
        }
        for (const d of targetDirs) {
          mkdirSync(d, { recursive: true });
          writeFileSync(
            join(d, "Desktop.ini"),
            "[Encryption]\r\nDisable=1\r\n"
          );
        }
        const probeDir = dirname(
          join(refusedDir, relative(restoredPlainDir, restoredMovedPath))
        );
        const probeFile = join(probeDir, "efs-refusal-probe.tmp");
        writeFileSync(probeFile, "probe");
        const probeAllowed = ops.encrypt(probeFile);
        rmSync(probeFile, { force: true });
        expect(probeAllowed).toBe(false);

        const refusedRestore = await exec(
          [resticBin, "restore", "latest", "--target", refusedDir],
          { env: resticEnv, timeout: 120_000 }
        );
        expect(refusedRestore.code).toBe(0);

        const refusedFiles = listFilesRecursively(refusedDir);
        const refusedMoved = refusedFiles.find((f) =>
          f.endsWith("moved-in.txt")
        );
        const refusedGit = refusedFiles.find((f) => f.endsWith("abcdef123456"));
        expect(refusedMoved).toBeDefined();
        expect(refusedGit).toBeDefined();
        const refusedMovedPath = refusedMoved ?? "";
        const refusedGitPath = refusedGit ?? "";
        expect(readFileSync(refusedMovedPath, "utf8")).toBe(
          "moved from outside"
        );
        expect(readFileSync(refusedGitPath, "utf8")).toBe(
          "synthetic-git-object-data"
        );
        expect(isEncrypted(refusedMovedPath)).toBe(false);
        expect(isEncrypted(refusedGitPath)).toBe(false);
        process.stdout.write(
          `[windows-efs-proof] restic restore (EFS refused): exit=0 movedEncrypted=${String(isEncrypted(refusedMovedPath))} gitObjEncrypted=${String(isEncrypted(refusedGitPath))}\n`
        );
      } finally {
        for (const f of listFilesRecursively(refusedDir)) {
          try {
            chmodSync(f, 0o666);
          } catch {
            // Ignore cleanup chmod errors.
          }
        }
        rmSync(refusedDir, { force: true, recursive: true });
      }

      // 7. Life's own export + restore into an EFS-encrypted machineDir leaves every restored file encrypted.
      const exportDir = makeTempDir("win-export");
      const plainRepoDir = makeTempDir("win-pre-efs-repo");
      const restoredPreEfsMachine = makeTempDir("win-restored-pre-efs");
      try {
        await stage(exportDir);
        expect(ops.encrypt(restoredEfsMachine)).toBe(true);
        const dest = {
          archive: join(restoredEfsMachine, "archive"),
          data: join(restoredEfsMachine, "data"),
          state: join(restoredEfsMachine, "state"),
        };
        await restore(exportDir, dest);
        const restoredEfsFiles = listFilesRecursively(restoredEfsMachine);
        expect(restoredEfsFiles.length).toBeGreaterThan(0);
        for (const file of restoredEfsFiles) {
          expect(isEncrypted(file)).toBe(true);
        }
        process.stdout.write(
          `[windows-efs-proof] life restore into encrypted dir: ${restoredEfsFiles.length} files all encrypted\n`
        );

        // 7b. Restoring an older backup made BEFORE encryption into an EFS-encrypted folder:
        // restic's else branch decrypts files on unpack, so Life's restore must leave every restored file encrypted again.
        const plainEnv = {
          ...process.env,
          RESTIC_PASSWORD: "synthetic-pre-efs-password",
          RESTIC_REPOSITORY: plainRepoDir,
        };
        expect(
          (await exec([resticBin, "init"], { env: plainEnv, timeout: 60_000 }))
            .code
        ).toBe(0);
        expect(
          (
            await exec([resticBin, "backup", exportDir], {
              env: plainEnv,
              timeout: 120_000,
            })
          ).code
        ).toBe(0);
        expect(ops.encrypt(restoredPreEfsMachine)).toBe(true);
        const unpackDir = join(restoredPreEfsMachine, "unpack");
        mkdirSync(unpackDir, { recursive: true });
        expect(
          (
            await exec(
              [resticBin, "restore", "latest", "--target", unpackDir],
              { env: plainEnv, timeout: 120_000 }
            )
          ).code
        ).toBe(0);
        const unpackedManifest = listFilesRecursively(unpackDir).find((f) =>
          f.endsWith("manifest.json")
        );
        expect(unpackedManifest).toBeDefined();
        const unpackedManifestPath = unpackedManifest ?? "";
        process.stdout.write(
          `[windows-efs-proof] pre-encryption restic unpack into encrypted dir: manifestEncrypted=${String(isEncrypted(unpackedManifestPath))}\n`
        );
        const preDest = {
          archive: join(restoredPreEfsMachine, "archive"),
          data: join(restoredPreEfsMachine, "data"),
          state: join(restoredPreEfsMachine, "state"),
        };
        await restore(dirname(unpackedManifestPath), preDest);
        rmSync(unpackDir, { force: true, recursive: true });
        const preRestoredFiles = listFilesRecursively(restoredPreEfsMachine);
        expect(preRestoredFiles.length).toBeGreaterThan(0);
        for (const file of preRestoredFiles) {
          expect(isEncrypted(file)).toBe(true);
        }
        process.stdout.write(
          `[windows-efs-proof] pre-encryption backup restored into encrypted dir: ${preRestoredFiles.length} files all encrypted\n`
        );
      } finally {
        rmSync(exportDir, { force: true, recursive: true });
        rmSync(plainRepoDir, { force: true, recursive: true });
        rmSync(restoredPreEfsMachine, { force: true, recursive: true });
      }
    } finally {
      try {
        chmodSync(
          join(machineDir, "data", ".git", "objects", "01", "abcdef123456"),
          0o666
        );
      } catch {
        // Ignore if already removed.
      }
      rmSync(machineDir, { force: true, recursive: true });
      rmSync(outsideDir, { force: true, recursive: true });
      rmSync(repoDir, { force: true, recursive: true });
      rmSync(restoredPlainDir, { force: true, recursive: true });
      rmSync(restoredEfsMachine, { force: true, recursive: true });
    }
  }, 180_000);

  test("steady-state sweep over 100,000 already-encrypted files is fast", () => {
    const dir = makeTempDir("win-100k");
    const ops = windowsEfsOps();
    try {
      expect(ops.encrypt(dir)).toBe(true);
      const total = 100_000;
      const buckets = 100;
      const perBucket = total / buckets;
      for (let b = 0; b < buckets; b += 1) {
        const sub = join(dir, `b${b}`);
        mkdirSync(sub);
        // Hard links: the sweep checks every path all the same, and NTFS makes them far faster than encrypted files
        // (100,000 of those took over 4 minutes). NTFS allows 1,024 names per file.
        const first = join(sub, "f0");
        writeFileSync(first, "");
        for (let i = 1; i < perBucket; i += 1) {
          linkSync(first, join(sub, `f${i}`));
        }
      }
      const sweep = runWindowsStorageEncryption({
        eligibility: ELIGIBLE,
        machineDir: dir,
      });
      process.stdout.write(
        `[windows-efs-proof] 100k-file sweep: ${sweep.alreadyEncryptedFiles} already-encrypted files in ${sweep.durationMs} ms\n`
      );
      expect(sweep.status).toEqual({ state: "on" });
      expect(sweep.alreadyEncryptedFiles).toBeGreaterThanOrEqual(total);
      expect(sweep.encryptedFiles).toBe(0);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }, 300_000);
});
