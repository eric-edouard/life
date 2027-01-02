import { expect, test } from "bun:test";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import conversion from "../../../../../fixtures/storage-conversion.json";
import {
  asksAtRestart,
  canMountUnattended,
  storageMountLineOf,
} from "../platform/mac-storage";
import {
  cannotEncryptOf,
  originalMatches,
  storageFailureOf,
  conversionProgressOf,
} from "./storage-encryption";

test("only a computer that can never encrypt says so, each with what it needs", () => {
  expect(cannotEncryptOf("unsupported_os", "Mac")).toContain("macOS 26");
  expect(cannotEncryptOf("unsupported_os", "PC")).toContain("Windows Pro");
  expect(cannotEncryptOf("unsupported_filesystem", "PC")).toContain("NTFS");
  for (const reason of [undefined, "no_backup", "failed", "space"])
    expect(cannotEncryptOf(reason, "PC")).toBeUndefined();
});

test("macOS asks at a restart until Life’s whole line for this volume is in fstab", () => {
  const home = mkdtempSync(join(tmpdir(), "storage-line-"));
  const fstab = join(home, "fstab");
  const uuid = crypto.randomUUID();
  const line = storageMountLineOf(uuid) ?? "";
  try {
    expect(asksAtRestart(uuid, fstab)).toBe(true);
    for (const other of [
      `# ${line}`,
      `${line},ro`,
      storageMountLineOf(crypto.randomUUID()),
    ]) {
      writeFileSync(fstab, `${other}\n`);
      expect(asksAtRestart(uuid, fstab)).toBe(true);
    }
    writeFileSync(fstab, `LABEL=Other none apfs ro\n${line}\n`);
    expect(asksAtRestart(uuid, fstab)).toBe(false);
    expect(asksAtRestart("unknown", fstab)).toBe(false);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("the server offers only the recorded original on this later boot and mounted device, outside updates", () => {
  const home = mkdtempSync(join(tmpdir(), "storage-original-"));
  try {
    const folder = join(home, "Life");
    const path = join(home, "Life Before Encryption");
    mkdirSync(folder);
    mkdirSync(path);
    const saved = {
      boot: "before",
      opened: "after",
      device: lstatSync(folder).dev,
      uuid: crypto.randomUUID(),
      bytes: 123,
      name: "Life Before Encryption",
      inode: String(lstatSync(path, { bigint: true }).ino),
      swappedAt: 123,
    };
    const matches = (change: Partial<typeof saved> = {}) =>
      originalMatches(
        folder,
        { ...saved, ...change },
        saved.uuid,
        "after",
        "current"
      );
    expect(matches()).toBe(true);
    for (const change of [
      { boot: "after" },
      { opened: "old" },
      { device: -1 },
      { uuid: crypto.randomUUID() },
      { name: "elsewhere" },
      { inode: "other" },
      { swappedAt: 0 },
    ])
      expect(matches(change)).toBe(false);
    for (const phase of [undefined, "available"])
      expect(originalMatches(folder, saved, saved.uuid, "after", phase)).toBe(
        true
      );
    for (const phase of [
      "manual",
      "installing",
      "checking",
      "waiting",
      "downloading",
    ])
      expect(originalMatches(folder, saved, saved.uuid, "after", phase)).toBe(
        false
      );
    expect(
      originalMatches(folder, saved, saved.uuid, undefined, "current")
    ).toBe(false);
    const moved = join(home, "moved");
    renameSync(path, moved);
    expect(matches()).toBe(false);
    symlinkSync(moved, path);
    expect(matches()).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("approval precedes encryption and temporary reasons disappear", () => {
  expect(conversionProgressOf(conversion.journal)).toEqual({
    state: "waiting",
  });
  expect(conversionProgressOf({ step: 1 })).toEqual({ state: "encrypting" });
  expect(conversionProgressOf(conversion.leftover)).toEqual({
    state: "off",
    canEncrypt: false,
    reason: "pending_restart",
    failed: true,
  });
  const failure = { id: "tap", why: "space", requiredBytes: 100 };
  expect(storageFailureOf(failure, 60)).toEqual({
    reason: "space",
    missingBytes: 40,
    failed: true,
  });
  expect(storageFailureOf(failure, 100)).toEqual({});
  // Another program held the folder after he approved: Life stopped and came back, so the sheet says it.
  expect(storageFailureOf({ ...failure, why: "busy" }, 0)).toEqual({
    reason: "busy",
    failed: true,
  });
  expect(storageFailureOf({ ...failure, why: "approval" }, 0)).toEqual({
    reason: "approval",
    failed: true,
  });
});

test("only a macOS that mounts without asking can encrypt", () => {
  // Darwin 24 is macOS 15, 25 is macOS 26.
  expect(
    ["23.6.0", "24.6.0", "25.0.0", "27.2.0"].map((v) => canMountUnattended(v))
  ).toEqual([false, false, true, true]);
});
