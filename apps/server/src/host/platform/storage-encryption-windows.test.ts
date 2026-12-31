import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  closeSync,
  existsSync,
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
import { join } from "node:path";

import { WINDOWS } from "../../core/platform";
import { exec } from "../../core/proc";
import { stage } from "../backups/export";
import { restore } from "../backups/restore";
import {
  addWinFlag,
  encryptPathsIfWindowsEncrypted,
  ERROR_ACCESS_DENIED,
  ERROR_NOT_SUPPORTED,
  FILE_ATTRIBUTE_ENCRYPTED,
  FILE_ATTRIBUTE_READONLY,
  FILE_ATTRIBUTE_REPARSE_POINT,
  FILE_ATTRIBUTE_SYSTEM,
  hasWinFlag,
  markWindowsStorageRootIfEligible,
  readStorageEncryptionStatus,
  runWindowsStorageEncryption,
  storageEncryptionEligibilityOf,
  storageEncryptionStatusFileOf,
  windowsEfsOps,
  type WinEfsOps,
} from "./storage-encryption-windows";

const makeTempDir = (prefix: string) =>
  mkdtempSync(join(tmpdir(), `life-efs-${prefix}-`));

/** In-memory fake Win32 EFS attribute table for cross-platform unit tests. */
function makeFakeEfs(
  options: {
    failCode?: number;
    failEncrypt?: Set<string> | "all" | "root";
    initialAttrs?: Record<string, number>;
    rootDir?: string;
    supportsEncryption?: boolean | null;
  } = {}
) {
  const attrs = new Map<string, number>(
    Object.entries(options.initialAttrs ?? {})
  );
  const encryptedCalls: string[] = [];
  const failResult = () => ({
    errorCode: options.failCode ?? ERROR_ACCESS_DENIED,
    ok: false,
  });
  const ops: WinEfsOps = {
    encrypt: (path) => {
      encryptedCalls.push(path);
      if (options.failEncrypt === "all") {
        return failResult();
      }
      if (options.failEncrypt === "root" && path === options.rootDir) {
        return failResult();
      }
      if (options.failEncrypt instanceof Set && options.failEncrypt.has(path)) {
        return failResult();
      }
      const cur = attrs.get(path) ?? 0;
      // Real Win32 EncryptFileW fails on read-only files unless the caller clears FILE_ATTRIBUTE_READONLY first.
      if (hasWinFlag(cur, FILE_ATTRIBUTE_READONLY)) {
        return { errorCode: ERROR_ACCESS_DENIED, ok: false };
      }
      attrs.set(path, addWinFlag(cur, FILE_ATTRIBUTE_ENCRYPTED));
      return { ok: true };
    },
    getAttributes: (path) => {
      if (!existsSync(path)) {
        return null;
      }
      return attrs.get(path) ?? 0;
    },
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
  test("refuses encryption before backups are on and verified", () => {
    expect(
      storageEncryptionEligibilityOf({
        backupOn: false,
        hasVerifiedBackup: false,
        isKeyUnsaved: false,
      })
    ).toEqual({ eligible: false, reason: "no_backup" });

    expect(
      storageEncryptionEligibilityOf({
        backupOn: true,
        hasVerifiedBackup: false,
        isKeyUnsaved: false,
      })
    ).toEqual({ eligible: false, reason: "no_backup" });
  });

  test("refuses encryption while the recovery key is unsaved", () => {
    expect(
      storageEncryptionEligibilityOf({
        backupOn: true,
        hasVerifiedBackup: true,
        isKeyUnsaved: true,
      })
    ).toEqual({ eligible: false, reason: "key_not_saved" });
  });

  test("enables encryption only once backup is on, verified, and key is saved", () => {
    expect(
      storageEncryptionEligibilityOf({
        backupOn: true,
        hasVerifiedBackup: true,
        isKeyUnsaved: false,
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
        eligibility: {
          backupOn: true,
          hasVerifiedBackup: false,
          isKeyUnsaved: false,
        },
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
        eligibility: {
          backupOn: true,
          hasVerifiedBackup: true,
          isKeyUnsaved: true,
        },
        machineDir: dir,
        ops: fake.ops,
      });
      expect(unsavedKey.status).toEqual({
        reason: "key_not_saved",
        state: "off",
      });
      expect(fake.encryptedCalls).toEqual([]);
      expect(existsSync(storageEncryptionStatusFileOf(dir))).toBe(false);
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
        eligibility: {
          backupOn: true,
          hasVerifiedBackup: true,
          isKeyUnsaved: false,
        },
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

  test("distinguishes unsupported_os (ERROR_NOT_SUPPORTED) from failed (ERROR_ACCESS_DENIED)", () => {
    const dir = makeTempDir("home");
    try {
      writeFileSync(join(dir, "a.txt"), "hello");
      const eligibility = {
        backupOn: true,
        hasVerifiedBackup: true,
        isKeyUnsaved: false,
      };

      const homeFake = makeFakeEfs({
        failCode: ERROR_NOT_SUPPORTED,
        failEncrypt: "root",
        rootDir: dir,
      });
      const homeRes = runWindowsStorageEncryption({
        eligibility,
        machineDir: dir,
        ops: homeFake.ops,
      });
      expect(homeRes.status).toEqual({
        reason: "unsupported_os",
        state: "off",
      });
      expect(
        readStorageEncryptionStatus(eligibility, {
          isWindows: true,
          machineDir: dir,
        })
      ).toEqual({ reason: "unsupported_os", state: "off" });

      const deniedFake = makeFakeEfs({
        failCode: ERROR_ACCESS_DENIED,
        failEncrypt: "root",
        rootDir: dir,
      });
      const deniedRes = runWindowsStorageEncryption({
        eligibility,
        machineDir: dir,
        ops: deniedFake.ops,
      });
      expect(deniedRes.status).toEqual({ reason: "failed", state: "off" });
      expect(
        readStorageEncryptionStatus(eligibility, {
          isWindows: true,
          machineDir: dir,
        })
      ).toEqual({ reason: "failed", state: "off" });
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("markWindowsStorageRootIfEligible marks root only when eligible", () => {
    const dir = makeTempDir("root-mark");
    try {
      const fake = makeFakeEfs();
      markWindowsStorageRootIfEligible(
        { backupOn: false, hasVerifiedBackup: false, isKeyUnsaved: false },
        { machineDir: dir, ops: fake.ops }
      );
      expect(fake.encryptedCalls).toEqual([]);

      markWindowsStorageRootIfEligible(
        { backupOn: true, hasVerifiedBackup: true, isKeyUnsaved: false },
        { machineDir: dir, ops: fake.ops }
      );
      expect(fake.encryptedCalls).toEqual([dir]);
      expect(
        hasWinFlag(fake.attrs.get(dir) ?? 0, FILE_ATTRIBUTE_ENCRYPTED)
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
        eligibility: {
          backupOn: true,
          hasVerifiedBackup: true,
          isKeyUnsaved: false,
        },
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
      const eligibility = {
        backupOn: true,
        hasVerifiedBackup: true,
        isKeyUnsaved: false,
      };

      const first = runWindowsStorageEncryption({
        eligibility,
        machineDir: dir,
        maxFiles: 2,
        ops: fake.ops,
      });
      expect(first.encryptedFiles).toBe(2);
      expect(first.status).toEqual({ plainFiles: 3, state: "partial" });
      expect(
        readStorageEncryptionStatus(eligibility, {
          isWindows: true,
          machineDir: dir,
        })
      ).toEqual({ plainFiles: 3, state: "partial" });

      const second = runWindowsStorageEncryption({
        eligibility,
        machineDir: dir,
        ops: fake.ops,
      });
      expect(second.alreadyEncryptedFiles).toBe(2);
      expect(second.plainFiles).toBe(0);
      expect(second.status).toEqual({ state: "on" });
      expect(
        readStorageEncryptionStatus(eligibility, {
          isWindows: true,
          machineDir: dir,
        })
      ).toEqual({ state: "on" });
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("reports partial with truthful count when one file fails to encrypt", () => {
    const dir = makeTempDir("partial-fail");
    try {
      const okFile = join(dir, "ok.txt");
      const lockedFile = join(dir, "locked.sqlite");
      writeFileSync(okFile, "ok");
      writeFileSync(lockedFile, "locked");
      const fake = makeFakeEfs({ failEncrypt: new Set([lockedFile]) });
      const res = runWindowsStorageEncryption({
        eligibility: {
          backupOn: true,
          hasVerifiedBackup: true,
          isKeyUnsaved: false,
        },
        machineDir: dir,
        ops: fake.ops,
      });
      expect(res.encryptedFiles).toBe(1);
      expect(res.failedFiles).toBe(1);
      expect(res.status).toEqual({ plainFiles: 1, state: "partial" });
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
        eligibility: {
          backupOn: true,
          hasVerifiedBackup: true,
          isKeyUnsaved: false,
        },
        machineDir: dir,
        ops: fake.ops,
      });
      expect(res.status).toEqual({ state: "on" });
      expect(fake.encryptedCalls).not.toContain(outsideFile);
      expect(fake.encryptedCalls).not.toContain(sys);
      expect(
        hasWinFlag(fake.attrs.get(normal) ?? 0, FILE_ATTRIBUTE_ENCRYPTED)
      ).toBe(true);
    } finally {
      rmSync(dir, { force: true, recursive: true });
      rmSync(outside, { force: true, recursive: true });
    }
  });

  test("encryptPathsIfWindowsEncrypted encrypts moved-in files when root is encrypted", () => {
    const dir = makeTempDir("moved");
    try {
      const moved = join(dir, "imported.txt");
      writeFileSync(moved, "plain");
      const fake = makeFakeEfs({
        initialAttrs: {
          [dir]: FILE_ATTRIBUTE_ENCRYPTED,
          [join(dir, "reparse")]: FILE_ATTRIBUTE_REPARSE_POINT,
        },
      });
      encryptPathsIfWindowsEncrypted([moved], {
        machineDir: dir,
        ops: fake.ops,
      });
      expect(
        hasWinFlag(fake.attrs.get(moved) ?? 0, FILE_ATTRIBUTE_ENCRYPTED)
      ).toBe(true);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});

/** Collects every regular file recursively under `root`. */
function listFilesRecursively(root: string): string[] {
  const out: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) {
      continue;
    }
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  }
  return out;
}

describe.skipIf(!WINDOWS)("Windows NTFS EFS integration", () => {
  test("encrypts synthetic Life folder, handles open files truthfully, survives crash/resume, sweeps moved-in files, and keeps restic backups portable", async () => {
    const machineDir = makeTempDir("win-machine");
    const outsideDir = makeTempDir("win-outside");
    const repoDir = makeTempDir("win-restic-repo");
    const restoredPlainDir = makeTempDir("win-restored-plain");
    const restoredEfsMachine = makeTempDir("win-restored-efs");
    const ops = windowsEfsOps();
    const eligibility = {
      backupOn: true,
      hasVerifiedBackup: true,
      isKeyUnsaved: false,
    };
    const isEncrypted = (p: string) => {
      const attrs = ops.getAttributes(p);
      return attrs !== null && hasWinFlag(attrs, FILE_ATTRIBUTE_ENCRYPTED);
    };

    try {
      // 1. Populate synthetic Life folder: SQLite DB, read-only Git object, state JSON, and ~6 MiB synthetic files.
      const dataDir = join(machineDir, "data");
      const stateDir = join(machineDir, "state");
      const archiveDir = join(machineDir, "archive");
      const gitObjDir = join(dataDir, ".git", "objects", "01");
      mkdirSync(gitObjDir, { recursive: true });
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(archiveDir, { recursive: true });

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

      // 2. Before backup verified / key saved: nothing encrypted.
      const gated = runWindowsStorageEncryption({
        eligibility: {
          backupOn: true,
          hasVerifiedBackup: false,
          isKeyUnsaved: false,
        },
        machineDir,
      });
      expect(gated.status).toEqual({ reason: "no_backup", state: "off" });
      expect(isEncrypted(dbPath)).toBe(false);

      // 3. Simulated mid-pass crash after 3 files -> truthful partial status.
      const partial = runWindowsStorageEncryption({
        eligibility,
        machineDir,
        maxFiles: 3,
      });
      expect(partial.status.state).toBe("partial");
      expect(isEncrypted(machineDir)).toBe(true);

      // 4. Open-file proof: hold a plain file open for write while sweeping -> truthful partial (never "on"), then closes and reaches "on".
      const heldPlain = join(outsideDir, "held-open.txt");
      writeFileSync(heldPlain, "held open while sweeping");
      const movedHeld = join(dataDir, "held-open.txt");
      renameSync(heldPlain, movedHeld);
      const fd = openSync(movedHeld, "r+");
      let openSweep: ReturnType<typeof runWindowsStorageEncryption>;
      try {
        openSweep = runWindowsStorageEncryption({ eligibility, machineDir });
      } finally {
        closeSync(fd);
      }
      process.stdout.write(
        `[windows-efs-proof] open-file sweep: state=${openSweep.status.state} plainFiles=${openSweep.plainFiles} failedFiles=${openSweep.failedFiles}\n`
      );
      // Either Win32 refused encrypting the open file (partial, plainFiles=1) or allowed it (encrypted on disk); never report "on" if still plain.
      expect(
        openSweep.status.state === "on"
          ? isEncrypted(movedHeld)
          : openSweep.status.state === "partial" && openSweep.plainFiles >= 1
      ).toBe(true);

      // 5. Resume pass after closing the open handle -> every single file under machineDir is encrypted!
      const resumed = runWindowsStorageEncryption({
        eligibility,
        machineDir,
      });
      expect(resumed.status).toEqual({ state: "on" });
      expect(resumed.plainFiles).toBe(0);
      expect(resumed.failedFiles).toBe(0);

      const totalMs =
        partial.durationMs + openSweep.durationMs + resumed.durationMs;
      const totalBytes =
        partial.encryptedBytes +
        openSweep.encryptedBytes +
        resumed.encryptedBytes;
      process.stdout.write(
        `[windows-efs-proof] first encryption: ${totalBytes} bytes across ${resumed.totalFiles} files in ${totalMs} ms\n`
      );

      for (const file of listFilesRecursively(machineDir)) {
        expect(isEncrypted(file)).toBe(true);
      }

      // Verify a file created in an already-marked folder (e.g. supervisor log/tray/status) is born encrypted even while held open.
      const bornOpen = join(machineDir, "supervisor-open.log");
      const bornFd = openSync(bornOpen, "w");
      try {
        const bornSweep = runWindowsStorageEncryption({
          eligibility,
          machineDir,
        });
        expect(isEncrypted(bornOpen)).toBe(true);
        expect(bornSweep.status).toEqual({ state: "on" });
      } finally {
        closeSync(bornFd);
      }

      // Verify SQLite DB still opens and reads cleanly after EFS encryption.
      const reopened = new Database(dbPath, { readonly: true });
      expect(reopened.query("SELECT body FROM msgs").all()).toEqual([
        { body: "synthetic message 1" },
      ]);
      reopened.close();

      // 6. Moved-in file from outside stays plain on NTFS rename, then sweep encrypts it.
      const outsideFile = join(outsideDir, "moved-in.txt");
      writeFileSync(outsideFile, "moved from outside");
      expect(isEncrypted(outsideFile)).toBe(false);
      const movedDest = join(dataDir, "moved-in.txt");
      renameSync(outsideFile, movedDest);
      expect(isEncrypted(movedDest)).toBe(false);

      const afterMove = runWindowsStorageEncryption({
        eligibility,
        machineDir,
      });
      expect(afterMove.status).toEqual({ state: "on" });
      expect(afterMove.encryptedFiles).toBe(1);
      expect(isEncrypted(movedDest)).toBe(true);

      // 7. Restic backup & restore portability: restic reads decrypted bytes as the user and restores cleanly onto an unencrypted folder.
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

      const restoredFiles = listFilesRecursively(restoredPlainDir);
      const restoredMoved = restoredFiles.find((f) =>
        f.endsWith("moved-in.txt")
      );
      expect(restoredMoved).toBeDefined();
      const restoredMovedPath = restoredMoved ?? "";
      expect(readFileSync(restoredMovedPath, "utf8")).toBe(
        "moved from outside"
      );
      expect(isEncrypted(restoredMovedPath)).toBe(false);

      // 8. Life's own export + restore into an EFS-encrypted machineDir leaves every restored file encrypted.
      const exportDir = makeTempDir("win-export");
      try {
        await stage(exportDir);
        expect(ops.encrypt(restoredEfsMachine).ok).toBe(true);
        const dest = {
          archive: join(restoredEfsMachine, "archive"),
          data: join(restoredEfsMachine, "data"),
          state: join(restoredEfsMachine, "state"),
        };
        await restore(exportDir, dest);
        for (const file of listFilesRecursively(restoredEfsMachine)) {
          expect(isEncrypted(file)).toBe(true);
        }
      } finally {
        rmSync(exportDir, { force: true, recursive: true });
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
      expect(ops.encrypt(dir).ok).toBe(true);
      const total = 100_000;
      const buckets = 100;
      const perBucket = total / buckets;
      for (let b = 0; b < buckets; b += 1) {
        const sub = join(dir, `b${b}`);
        mkdirSync(sub);
        for (let i = 0; i < perBucket; i += 1) {
          writeFileSync(join(sub, `f${i}`), "");
        }
      }
      const sweep = runWindowsStorageEncryption({
        eligibility: {
          backupOn: true,
          hasVerifiedBackup: true,
          isKeyUnsaved: false,
        },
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
