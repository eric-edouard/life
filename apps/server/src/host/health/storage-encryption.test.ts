import { expect, test } from "bun:test";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  isStuck,
  originalMatches,
  storageFailureOf,
  progressOf,
} from "./storage-encryption";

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
  expect(progressOf(0)).toBe("waiting");
  expect(progressOf(1)).toBe("encrypting");
  const failure = { id: "tap", why: "space", requiredBytes: 100 };
  expect(storageFailureOf(failure, 60)).toEqual({
    reason: "space",
    missingBytes: 40,
    failed: true,
  });
  expect(storageFailureOf(failure, 100)).toEqual({});
  expect(storageFailureOf({ ...failure, why: "busy" }, 0)).toEqual({});
  expect(storageFailureOf({ ...failure, why: "approval" }, 0)).toEqual({
    reason: "approval",
    failed: true,
  });
});

test("a failed try whose volume couldn't be removed waits for a restart, not for an approval", () => {
  const failure = { id: "tap", why: "approval", at: 1_000_000 };
  const later = 1_031_000;
  expect(isStuck({ id: "tap", step: 0 }, failure, later)).toBe(true);
  // Still being removed, another tap, past making, or nothing failed.
  expect(isStuck({ id: "tap", step: 0 }, failure, 1_010_000)).toBe(false);
  expect(isStuck({ id: "next", step: 0 }, failure, later)).toBe(false);
  expect(isStuck({ id: "tap", step: 1 }, failure, later)).toBe(false);
  expect(isStuck({ id: "tap", step: 0 }, undefined, later)).toBe(false);
});
