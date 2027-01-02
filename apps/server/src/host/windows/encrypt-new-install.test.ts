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
  storageEncryptionStatusFileOf,
  windowsEfsOps,
} from "../platform/storage-encryption-windows";
import type {
  StoredStorageEncryption,
  WinEfsOps,
} from "../platform/storage-encryption-windows";
import {
  certificateFileOf,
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
  const start = (hasOwner = false, copies = true) => {
    steps.length = 0;
    encryptNewInstall({
      exportCertificate: (file, key) => {
        steps.push(`copy ${key === readFileSync(SECRETS.backupKey, "utf8")}`);
        if (!copies) throw new Error("made-up refusal");
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, "made-up certificate");
      },
      hasOwner: () => hasOwner,
      machineDir,
      ops,
    });
    return [...steps];
  };
  return { encrypted, ops, start };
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
  expect(start(true)).toEqual([]);
});

test("encrypt-new-install: no copy, no encryption, and the next start tries again with the same key", () => {
  const { encrypted, start } = fakeWindows();
  expect(start(false, false)).toEqual(["copy true"]);
  expect(encrypted.size).toBe(0);
  const key = readFileSync(SECRETS.backupKey, "utf8");
  expect(start()).toEqual(["copy true", "folder"]);
  expect(readFileSync(SECRETS.backupKey, "utf8")).toBe(key);
});

test("encrypt-new-install: an install that has an owner is left to the backup gate, with no key made", () => {
  const { start } = fakeWindows();
  expect(start(true)).toEqual([]);
  expect(existsSync(SECRETS.backupKey)).toBe(false);
});

test("encrypt-new-install: a key that can't be read encrypts nothing and is not replaced", () => {
  mkdirSync(SECRETS.backupKey);
  expect(fakeWindows().start()).toEqual([]);
  expect(existsSync(KEY_UNSAVED)).toBe(false);
});

test("encrypt-new-install: another key, as a restore brings, gets its own copy", () => {
  const { start } = fakeWindows();
  start();
  writeFileSync(SECRETS.backupKey, "made-up-restored-key");
  expect(start(true)).toEqual(["copy true"]);
  expect(readdirSync(join(root, "Life Storage"))).toHaveLength(2);
  expect(start(true)).toEqual([]);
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
    exportEncryptionCertificate(join(root, "first.pfx"), "made-up");
    encryptNewInstall({ hasOwner: () => false, machineDir });
    const key = readFileSync(SECRETS.backupKey, "utf8");
    const copy = certificateFileOf(key, machineDir);
    const later = join(machineDir, "state", "later.txt");
    mkdirSync(dirname(later));
    writeFileSync(later, "made up");
    expect(isEncrypted(later)).toBe(true);
    expect(isEncrypted(copy)).toBe(false);
    expect(readdirSync(dirname(copy))).toHaveLength(1);
    expect(opens(copy, key)).toBe(true);
    expect(opens(copy, "another-key")).toBe(false);
  }, 120_000);

  test("a copy that can't be written throws and leaves nothing behind", () => {
    const file = join(root, "taken", "encryption.pfx");
    mkdirSync(join(root, "taken"));
    mkdirSync(`${file}.probe`);
    expect(() => exportEncryptionCertificate(file, "made-up")).toThrow(
      "not copied"
    );
    expect(existsSync(file)).toBe(false);
  }, 120_000);
});
