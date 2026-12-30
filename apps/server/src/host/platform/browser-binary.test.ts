import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import {
  findLifeBrowser,
  lifeBrowserCandidatesOf,
  stagehandExtensionDir,
  verifyLifeBrowser,
} from "./browser-binary";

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
  test("macOS verifies Life Team ID FA22AU429R with --deep --strict and fails closed on non-zero or timeout", async () => {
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

  test("Windows verifies Authenticode signature and passes executable via env", async () => {
    let seenPath: string | undefined;
    await verifyLifeBrowser("C:\\LifeState\\browser\\chrome.exe", {
      run: (_file, _args, env) => {
        seenPath = env?.LIFE_BROWSER_PATH;
        return 0;
      },
      windows: true,
    });
    expect(seenPath).toBe("C:\\LifeState\\browser\\chrome.exe");

    await expect(
      verifyLifeBrowser("C:\\LifeState\\browser\\chrome.exe", {
        run: () => 1,
        windows: true,
      })
    ).rejects.toThrow("isn’t signed");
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
