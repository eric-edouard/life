import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { readJson } from "../../core/files";
import { WINDOWS } from "../../core/platform";
import { SECRETS } from "../../core/secret";
import { powershellCommandOf } from "../../core/windows-powershell";
import { KEY_UNSAVED } from "../platform/backup-target";
import {
  FILE_ATTRIBUTE_ENCRYPTED,
  hasWinFlag,
  readStorageEncryptionStatus,
  storageEncryptionStatusFileOf,
  windowsEfsOps,
} from "../platform/storage-encryption-windows";
import type {
  StoredStorageEncryption,
  WinEfsOps,
} from "../platform/storage-encryption-windows";
import {
  certificateCopyPrefixOf,
  encryptNewInstall,
  exportEncryptionCertificate,
} from "./encrypt-new-install";

let root = "";
let machineDir = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "life-new-install-"));
  machineDir = join(root, "Life");
  mkdirSync(machineDir);
});
afterEach(() => {
  rmSync(root, { force: true, recursive: true });
  rmSync(SECRETS.backupKey, { force: true, recursive: true });
  rmSync(KEY_UNSAVED, { force: true });
});

/** A made-up EFS that says, in order, what was copied and what was encrypted. */
const fakeWindows = () => {
  const steps: string[] = [];
  const encrypted = new Set<string>();
  const inUse = { certificate: "A1" };
  const ops: WinEfsOps = {
    encrypt: (path) => {
      steps.push(path === machineDir ? "folder" : "file");
      encrypted.add(path);
      return true;
    },
    getAttributes: (path) =>
      existsSync(path)
        ? encrypted.has(path)
          ? FILE_ATTRIBUTE_ENCRYPTED
          : 0
        : null,
    probeUnsupported: () => false,
    setAttributes: () => true,
    supportsEncryption: () => true,
  };
  const start = (isNew = true, copies = true) => {
    steps.length = 0;
    encryptNewInstall({
      exportCertificate: (prefix, key) => {
        steps.push(`copy ${key === readFileSync(SECRETS.backupKey, "utf8")}`);
        if (!copies) throw new Error("made-up refusal");
        mkdirSync(dirname(prefix), { recursive: true });
        writeFileSync(`${prefix}${inUse.certificate}.pfx`, "made-up");
      },
      certificateInUse: () => inUse.certificate,
      isNew: () => isNew,
      machineDir,
      ops,
    });
    return [...steps];
  };
  return { encrypted, inUse, ops, start };
};

test("encrypt-new-install: the certificate is copied under the recovery key before the folder is encrypted", () => {
  const { start } = fakeWindows();
  expect(start()).toEqual(["copy true", "folder"]);
  expect(existsSync(KEY_UNSAVED)).toBe(true);
  expect(
    readJson<StoredStorageEncryption>(storageEncryptionStatusFileOf(machineDir))
      ?.status
  ).toEqual({ state: "on" });
  // Started again, set up since: nothing left to do.
  expect(start(false)).toEqual([]);
});

test("encrypt-new-install: no copy, no encryption, and the next start tries again with the same key", () => {
  const { encrypted, start } = fakeWindows();
  expect(start(true, false)).toEqual(["copy true"]);
  expect(encrypted.size).toBe(0);
  const key = readFileSync(SECRETS.backupKey, "utf8");
  expect(start()).toEqual(["copy true", "folder"]);
  expect(readFileSync(SECRETS.backupKey, "utf8")).toBe(key);
});

test("encrypt-new-install: a Windows that never can says so, instead of asking for a backup first", () => {
  const status = (ops: WinEfsOps) =>
    readStorageEncryptionStatus(
      {
        backupOn: false,
        hasBackupKey: true,
        hasVerifiedBackup: false,
        hasVerifiedVoiceBackup: false,
        hasVoiceRecordings: false,
        isKeyUnsaved: true,
      },
      { isWindows: true, machineDir, ops }
    );
  const { ops, start } = fakeWindows();
  start(true, false);
  expect(status(ops)).toEqual({ reason: "no_backup", state: "off" });
  ops.probeUnsupported = () => true;
  start(true, false);
  expect(status(ops)).toEqual({ reason: "unsupported_os", state: "off" });
});

test("encrypt-new-install: an install that holds anything is left to the backup gate, with no key made", () => {
  const { start } = fakeWindows();
  expect(start(false)).toEqual([]);
  expect(existsSync(SECRETS.backupKey)).toBe(false);
});

test("encrypt-new-install: the owner's folder decides what is new: with anything in it, nothing is made", () => {
  const { ops } = fakeWindows();
  let copied = 0;
  encryptNewInstall({
    exportCertificate: () => {
      copied += 1;
    },
    machineDir,
    ops,
  });
  expect(copied).toBe(0);
  expect(existsSync(SECRETS.backupKey)).toBe(false);
});

test("encrypt-new-install: a key that can't be read encrypts nothing and is not replaced", () => {
  mkdirSync(SECRETS.backupKey);
  expect(fakeWindows().start()).toEqual([]);
  expect(existsSync(KEY_UNSAVED)).toBe(false);
});

test("encrypt-new-install: another key, as a restore brings, a renewed certificate or an emptied copy gets its own", () => {
  const { inUse, start } = fakeWindows();
  const copies = join(root, "Life Storage");
  start();
  writeFileSync(SECRETS.backupKey, "made-up-restored-key");
  expect(start(false)).toEqual(["copy true"]);
  inUse.certificate = "B2";
  expect(start(false)).toEqual(["copy true"]);
  expect(readdirSync(copies)).toHaveLength(3);
  for (const name of readdirSync(copies)) writeFileSync(join(copies, name), "");
  expect(start(false)).toEqual(["copy true"]);
  expect(start(false)).toEqual([]);
});

describe.skipIf(!WINDOWS)("on a real Windows disk", () => {
  const opens = (file: string, password: string) =>
    Bun.spawnSync(
      powershellCommandOf(
        "$p = ConvertTo-SecureString $env:P -AsPlainText -Force; if ((Get-PfxData -FilePath $env:F -Password $p -ErrorAction Stop).EndEntityCertificates.HasPrivateKey) { exit 0 } else { exit 1 }"
      ),
      { env: { ...process.env, F: file, P: password } }
    ).exitCode === 0;
  const isEncrypted = (path: string) =>
    hasWinFlag(
      windowsEfsOps().getAttributes(path) ?? 0,
      FILE_ATTRIBUTE_ENCRYPTED
    );

  test("a file written after is encrypted, and only the recovery key opens the plain copy outside", () => {
    // Straight first: its refusal says why, where a start only logs it.
    exportEncryptionCertificate(join(root, "first-"), "made-up");
    encryptNewInstall({ isNew: () => true, machineDir });
    const key = readFileSync(SECRETS.backupKey, "utf8");
    const copies = join(root, "Life Storage");
    const [name = "", ...others] = readdirSync(copies);
    const copy = join(copies, name);
    expect(others).toEqual([]);
    expect(copy).toStartWith(certificateCopyPrefixOf(key, machineDir));
    const later = join(machineDir, "state", "later.txt");
    mkdirSync(dirname(later));
    writeFileSync(later, "made up");
    expect(isEncrypted(later)).toBe(true);
    expect(isEncrypted(copy)).toBe(false);
    expect(opens(copy, key)).toBe(true);
    expect(opens(copy, "another-key")).toBe(false);
    // The next start finds the copy by the certificate Windows says it uses.
    let copied = 0;
    const exportCertificate = () => {
      copied += 1;
    };
    encryptNewInstall({ exportCertificate, machineDir });
    expect(copied).toBe(0);
    rmSync(copy);
    encryptNewInstall({ machineDir });
    expect(readdirSync(copies)).toEqual([name]);
  }, 120_000);

  test("a copy that can't be made throws and leaves nothing behind", () => {
    const folder = join(root, "refused");
    expect(() =>
      exportEncryptionCertificate(join(folder, "encryption-"), "")
    ).toThrow("not copied");
    expect(readdirSync(folder)).toEqual([]);
  }, 120_000);
});
