import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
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
  FILE_ATTRIBUTE_ENCRYPTED,
  FILE_ATTRIBUTE_READONLY,
  FILE_ATTRIBUTE_REPARSE_POINT,
  FILE_ATTRIBUTE_SYSTEM,
  hasWinFlag,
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
  const ops: WinEfsOps = {
    encrypt: (path) => {
      encryptedCalls.push(path);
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
      // Real Win32 EncryptFileW fails on read-only files unless the caller clears FILE_ATTRIBUTE_READONLY first.
      if (hasWinFlag(cur, FILE_ATTRIBUTE_READONLY)) {
        return false;
      }
      attrs.set(path, addWinFlag(cur, FILE_ATTRIBUTE_ENCRYPTED));
      return true;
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
      const file = join(dir, "memory.txt");
      writeFileSync(file, "plain");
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
        ops: {
          ...fake.ops,
          supportsEncryption: () => false,
        },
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

  test("reports unsupported_os when EFS is refused (e.g. Windows Home) and never throws", () => {
    const dir = makeTempDir("home");
    try {
      writeFileSync(join(dir, "a.txt"), "hello");
      const fake = makeFakeEfs({ failEncrypt: "root", rootDir: dir });
      const res = runWindowsStorageEncryption({
        eligibility: {
          backupOn: true,
          hasVerifiedBackup: true,
          isKeyUnsaved: false,
        },
        machineDir: dir,
        ops: fake.ops,
      });
      expect(res.status).toEqual({ reason: "unsupported_os", state: "off" });
      expect(
        readStorageEncryptionStatus(
          { backupOn: true, hasVerifiedBackup: true, isKeyUnsaved: false },
          { isWindows: true, machineDir: dir }
        )
      ).toEqual({ reason: "unsupported_os", state: "off" });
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

      // First pass: interrupted after 2 files.
      const first = runWindowsStorageEncryption({
        eligibility,
        machineDir: dir,
        maxFiles: 2,
        ops: fake.ops,
      });
      expect(first.budgetExhausted).toBe(true);
      expect(first.encryptedFiles).toBe(2);
      expect(first.status).toEqual({ plainFiles: 3, state: "partial" });
      expect(
        readStorageEncryptionStatus(eligibility, {
          isWindows: true,
          machineDir: dir,
        })
      ).toEqual({ plainFiles: 3, state: "partial" });

      // Second pass: resumes, skips the 2 encrypted files, encrypts the remaining 3 (+ status file if plain).
      const second = runWindowsStorageEncryption({
        eligibility,
        machineDir: dir,
        ops: fake.ops,
      });
      expect(second.budgetExhausted).toBe(false);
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
        // Symlink creation may require privilege on some Windows setups; skip symlink assertion if disallowed.
      }
      const fake = makeFakeEfs({
        initialAttrs: {
          [sys]: FILE_ATTRIBUTE_SYSTEM,
        },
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
  test("encrypts synthetic Life folder, survives mid-pass crash/resume, sweeps moved-in files, and keeps restic backups portable", async () => {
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
      // 1. Populate synthetic Life folder: SQLite DB, read-only Git object, state JSON, and ~6 MB synthetic files.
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
      const blob = Buffer.alloc(1024 * 1024, 0x41); // 1 MiB each -> 6 MiB total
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
      expect(partial.budgetExhausted).toBe(true);
      expect(isEncrypted(machineDir)).toBe(true);

      // 4. Resume pass -> every single file under machineDir (including read-only Git object and status file) is encrypted!
      const resumed = runWindowsStorageEncryption({
        eligibility,
        machineDir,
      });
      expect(resumed.status).toEqual({ state: "on" });
      expect(resumed.plainFiles).toBe(0);
      expect(resumed.failedFiles).toBe(0);

      const totalMs = partial.durationMs + resumed.durationMs;
      const totalBytes = partial.encryptedBytes + resumed.encryptedBytes;
      process.stdout.write(
        `[windows-efs-proof] first encryption: ${totalBytes} bytes across ${resumed.totalFiles} files in ${totalMs} ms\n`
      );

      for (const file of listFilesRecursively(machineDir)) {
        expect(isEncrypted(file)).toBe(true);
      }

      // Verify SQLite DB still opens and reads cleanly after EFS encryption.
      const reopened = new Database(dbPath, { readonly: true });
      expect(reopened.query("SELECT body FROM msgs").all()).toEqual([
        { body: "synthetic message 1" },
      ]);
      reopened.close();

      // 5. Moved-in file from outside stays plain on NTFS rename, then sweep encrypts it.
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

      const restoredFiles = listFilesRecursively(restoredPlainDir);
      const restoredMoved = restoredFiles.find((f) =>
        f.endsWith("moved-in.txt")
      );
      expect(restoredMoved).toBeDefined();
      const restoredMovedPath = restoredMoved ?? "";
      expect(readFileSync(restoredMovedPath, "utf8")).toBe(
        "moved from outside"
      );
      // Restored onto an unencrypted directory (simulating another computer): plain and readable.
      expect(isEncrypted(restoredMovedPath)).toBe(false);

      // 7. Life's own export + restore into an EFS-encrypted machineDir leaves every restored file encrypted.
      const exportDir = makeTempDir("win-export");
      try {
        await stage(exportDir);
        // Mark destination machineDir encrypted first.
        expect(ops.encrypt(restoredEfsMachine)).toBe(true);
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
      // Clear read-only on git object so rmSync succeeds on Windows.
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
});
