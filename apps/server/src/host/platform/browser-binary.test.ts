import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findLifeBrowser, lifeBrowserCandidatesOf } from "../../core/chrome";
import { stagehandExtensionDir, verifyLifeBrowser } from "./browser-binary";

describe("findLifeBrowser", () => {
  test("macOS prefers bundled Helpers/browser CfT, then managed state dir, and ignores unsigned caches", () => {
    const bundled =
      "/Applications/Life.app/Contents/Helpers/browser/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
    const managed =
      "/state/browser/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
    const unsigned =
      "/Users/alex/.cache/browsers/chrome-159/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";

    expect(
      findLifeBrowser({
        codeDir: "/Applications/Life.app/Contents/Resources/life",
        exists: (p) => p === bundled || p === managed,
        stateDir: "/state",
        windows: false,
      })
    ).toBe(bundled);

    expect(
      findLifeBrowser({
        codeDir: "/Applications/Life.app/Contents/Resources/life",
        exists: (p) => p === managed || p === unsigned,
        stateDir: "/state",
        windows: false,
      })
    ).toBe(managed);

    expect(
      findLifeBrowser({
        codeDir: "/Applications/Life.app/Contents/Resources/life",
        exists: (p) => p === unsigned,
        stateDir: "/state",
        windows: false,
      })
    ).toBeUndefined();
  });

  test("Windows prefers bundled browser/chrome.exe, then managed state dir", () => {
    const candidates = lifeBrowserCandidatesOf({
      codeDir: "C:\\LifeApp\\resources",
      stateDir: "C:\\LifeState",
      windows: true,
    });
    expect(candidates).toEqual([
      "C:\\LifeApp\\resources\\browser\\chrome.exe",
      "C:\\LifeState\\browser\\chrome.exe",
    ]);
  });
});

describe("verifyLifeBrowser", () => {
  test("macOS verifies Life Team ID FA22AU429R and CfT bundle identifier with --deep --strict and fails closed", async () => {
    const calls: { args: readonly string[]; file: string }[] = [];
    await verifyLifeBrowser("/state/browser/Google Chrome for Testing.app", {
      run: (file, args) => {
        calls.push({ args, file });
        return 0;
      },
      windows: false,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.file).toBe("/usr/bin/codesign");
    expect(calls[0]?.args.join(" ")).toContain("--deep --strict");
    expect(calls[0]?.args.join(" ")).toContain("FA22AU429R");
    expect(calls[0]?.args.join(" ")).toContain("com.google.chrome.for.testing");

    await expect(
      verifyLifeBrowser("/state/browser/Google Chrome for Testing.app", {
        run: () => 1,
        windows: false,
      })
    ).rejects.toThrow("isn’t signed");

    await expect(
      verifyLifeBrowser("/state/browser/Google Chrome for Testing.app", {
        run: () => null,
        windows: false,
      })
    ).rejects.toThrow("couldn’t finish verifying");
  });

  test("Windows fails closed without pinned hashes and verifies both chrome.exe and chrome.dll", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-cft-win-"));
    const fakeExe = join(dir, "chrome.exe");
    const fakeDll = join(dir, "chrome.dll");
    const exeBytes = Buffer.from("synthetic-chrome-for-testing-exe");
    const dllBytes = Buffer.from("synthetic-chrome-for-testing-dll");
    const exeDigest = createHash("sha256").update(exeBytes).digest("hex");
    const dllDigest = createHash("sha256").update(dllBytes).digest("hex");
    try {
      await writeFile(fakeExe, exeBytes);
      await writeFile(fakeDll, dllBytes);

      // Empty pin map -> fails closed.
      await expect(
        verifyLifeBrowser(fakeExe, { expectedWindowsFiles: {}, windows: true })
      ).rejects.toThrow("isn’t signed");

      // Exact match on both chrome.exe and chrome.dll passes.
      await verifyLifeBrowser(fakeExe, {
        expectedWindowsFiles: {
          "chrome.dll": dllDigest,
          "chrome.exe": exeDigest,
        },
        windows: true,
      });

      // Tampered chrome.dll fails closed even when chrome.exe matches.
      await expect(
        verifyLifeBrowser(fakeExe, {
          expectedWindowsFiles: {
            "chrome.dll": "0".repeat(64),
            "chrome.exe": exeDigest,
          },
          windows: true,
        })
      ).rejects.toThrow("isn’t signed");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});

test("stagehandExtensionDir resolves packaged LIFE_CODE_DIR/assets/stagehand-extension first", () => {
  const packaged = join("/app/Resources/life", "assets", "stagehand-extension");
  expect(
    stagehandExtensionDir(
      (p) => p === join(packaged, "manifest.json"),
      "/app/Resources/life"
    )
  ).toBe(packaged);
});
