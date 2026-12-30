import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  deleteThrowawayProfile,
  forgetLeftProfiles,
  makeThrowawayProfile,
} from "./throwaway-profile";

test("what a gone Life left is deleted; a browser in use and other folders stay", async () => {
  const parent = mkdtempSync(join(tmpdir(), "life-throwaway-"));
  try {
    const gone = Bun.spawn([process.execPath, "--version"], {
      stdout: "ignore",
    });
    await gone.exited;
    const profile = (name: string, madeBy: number) => {
      const dir = join(parent, name);
      mkdirSync(dir);
      writeFileSync(join(dir, "life.pid"), String(madeBy));
      return dir;
    };
    const left = [
      profile("life-signin-one", gone.pid),
      profile("life-browser-two", gone.pid),
    ];
    const kept = [
      profile("life-signin-ours", process.pid),
      profile("life-browser-ours", process.pid),
      profile("another-folder", gone.pid),
    ];

    await forgetLeftProfiles(parent);

    expect(left.filter((dir) => existsSync(dir))).toEqual([]);
    expect(kept.filter((dir) => existsSync(dir))).toEqual(kept);
  } finally {
    await rm(parent, { force: true, recursive: true });
  }
});

test("a new profile is marked as this process's, and goes whole", async () => {
  const profile = makeThrowawayProfile("browser");
  expect(await Bun.file(join(profile, "life.pid")).text()).toBe(
    String(process.pid)
  );
  await deleteThrowawayProfile(profile);
  expect(existsSync(profile)).toBe(false);
});
