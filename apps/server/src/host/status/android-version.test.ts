import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOUR } from "../../core/clock";
import type { FileLink } from "./android-version";
import { androidVersion } from "./android-version";

const fileOf = (version: string) =>
  `https://github.com/eric-edouard/life/releases/download/v${version}/Life.apk`;

test("a paired computer learns the newest Android version once its file is out, at most hourly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "android-"));
  const at = Date.parse("2026-01-02T00:00:00Z");
  const asked: string[] = [];
  let release: string | undefined = fileOf("1.2.0");
  let hasFile = true;
  const link: FileLink = (url) => {
    asked.push(url);
    if (url.includes("/latest/")) return Promise.resolve(release);
    if (url.endsWith(".unchanged")) return Promise.resolve(undefined);
    return Promise.resolve(hasFile ? "https://files.example/x" : undefined);
  };
  const read = async (hours: number, from = link) => {
    androidVersion(dir, at + hours * HOUR, from);
    await Bun.sleep(5);
    return androidVersion(dir, at + hours * HOUR + 1, from);
  };
  try {
    expect(androidVersion(dir, at, link)).toBeUndefined();
    await Bun.sleep(5);
    expect(await read(0.5)).toBe("1.2.0");
    expect(asked).toEqual([
      "https://github.com/eric-edouard/life/releases/latest/download/Life.apk",
      `${fileOf("1.2.0")}.unchanged`,
      fileOf("1.2.0"),
    ]);
    expect(await read(1, () => Promise.reject(new Error("offline")))).toBe(
      "1.2.0"
    );
    // The desktops are out, the phone's file not yet.
    release = fileOf("1.3.0");
    hasFile = false;
    expect(await read(2)).toBeUndefined();
    hasFile = true;
    expect(await read(3)).toBe("1.3.0");
    for (const other of [
      "https://files.example/v9.9.9/Life.apk",
      `${fileOf("9.9.9")}?x`,
      undefined,
    ]) {
      release = other;
      rmSync(join(dir, "android-version.json"));
      expect(await read(4)).toBeUndefined();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a release that ships the host alone never offers the Android app it carries as new", async () => {
  const at = Date.parse("2026-01-02T00:00:00Z");
  const newestOf = async (carried: string[], fresh: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "android-"));
    const there = new Set([
      ...[...carried, ...fresh].map(fileOf),
      ...carried.map((version) => `${fileOf(version)}.unchanged`),
    ]);
    let requests = 0;
    const link: FileLink = (url) => {
      requests += 1;
      if (url.includes("/latest/")) {
        return Promise.resolve(fileOf(carried[0] ?? ""));
      }
      return Promise.resolve(
        there.has(url) ? "https://files.example/x" : undefined
      );
    };
    try {
      androidVersion(dir, at, link);
      await Bun.sleep(5);
      return { requests, version: androidVersion(dir, at + 1, link) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  // 1.10.0 was never published.
  expect((await newestOf(["1.12.0", "1.11.0"], ["1.9.0"])).version).toBe(
    "1.9.0"
  );
  expect((await newestOf(["2.0.0"], ["1.9.0"])).version).toBeUndefined();
  const endless = Array.from({ length: 60 }, (_, i) => `1.${59 - i}.0`);
  const far = await newestOf(endless, []);
  expect(far.version).toBeUndefined();
  expect(far.requests).toBeLessThan(25);
});
