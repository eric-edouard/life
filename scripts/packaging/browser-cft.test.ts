import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CFT_ENTITLEMENTS_PLIST,
  CFT_VERSION,
  cftDownloadUrlOf,
  cftPinOf,
  macSignOrderOf,
  stageChromeForTestingWindows,
  stripProprietaryComponents,
} from "./browser-cft";

test("cftDownloadUrlOf produces pinned official Chrome for Testing URLs", () => {
  expect(cftDownloadUrlOf("mac-arm64")).toBe(
    `https://storage.googleapis.com/chrome-for-testing-public/${CFT_VERSION}/mac-arm64/chrome-mac-arm64.zip`
  );
  expect(cftDownloadUrlOf("win64")).toBe(
    `https://storage.googleapis.com/chrome-for-testing-public/${CFT_VERSION}/win64/chrome-win64.zip`
  );
});

test("macSignOrderOf signs deepest dylibs and standalone helpers, nested helper apps, frameworks, then outer app last", () => {
  const app = "/dist/Google Chrome for Testing.app";
  const framework = `${app}/Contents/Frameworks/Google Chrome for Testing Framework.framework`;
  const helperApp = `${framework}/Versions/159/Helpers/Google Chrome for Testing Helper.app`;
  const crashpad = `${framework}/Versions/159/Helpers/chrome_crashpad_handler`;
  const dylib = `${framework}/Versions/159/Libraries/libEGL.dylib`;
  const order = macSignOrderOf({
    appBundlePath: app,
    binaries: [dylib, crashpad],
    frameworks: [framework],
    nestedApps: [helperApp],
  });
  expect(order).toEqual([crashpad, dylib, helperApp, framework, app]);
});

test("stripProprietaryComponents removes WidevineCdm before signing", async () => {
  const root = await mkdtemp(join(tmpdir(), "life-cft-strip-"));
  const widevine = join(
    root,
    "Contents",
    "Frameworks",
    "Google Chrome for Testing Framework.framework",
    "Versions",
    "159",
    "Libraries",
    "WidevineCdm"
  );
  try {
    await mkdir(widevine, { recursive: true });
    await writeFile(join(widevine, "LICENSE"), "proprietary");
    expect(existsSync(widevine)).toBe(true);
    const removed = await stripProprietaryComponents(root);
    expect(removed).toEqual([widevine]);
    expect(existsSync(widevine)).toBe(false);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("CFT_ENTITLEMENTS_PLIST includes required Chromium hardened-runtime entitlements", () => {
  expect(CFT_ENTITLEMENTS_PLIST).toContain("com.apple.security.cs.allow-jit");
  expect(CFT_ENTITLEMENTS_PLIST).toContain(
    "com.apple.security.cs.allow-unsigned-executable-memory"
  );
  expect(CFT_ENTITLEMENTS_PLIST).toContain(
    "com.apple.security.cs.disable-library-validation"
  );
});

test("cftPinOf returns pinned SHA-256 digests for all three platforms", () => {
  for (const platform of ["mac-arm64", "mac-x64", "win64"] as const) {
    const pin = cftPinOf(platform);
    expect(pin.url).toBe(cftDownloadUrlOf(platform));
    expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/u);
  }
});

test("stageChromeForTestingWindows unpacks, strips Widevine, and verifies chrome.exe + chrome.dll", async () => {
  const root = await mkdtemp(join(tmpdir(), "life-cft-win-stage-"));
  const dest = join(root, "browser");
  try {
    await stageChromeForTestingWindows(dest, async (_pin, staging) => {
      const unpacked = join(staging, "chrome-win64");
      await mkdir(join(unpacked, "WidevineCdm"), { recursive: true });
      await writeFile(join(unpacked, "WidevineCdm", "LICENSE"), "proprietary");
      await writeFile(join(unpacked, "chrome.exe"), "exe");
      await writeFile(join(unpacked, "chrome.dll"), "dll");
    });
    expect(existsSync(join(dest, "chrome.exe"))).toBe(true);
    expect(existsSync(join(dest, "chrome.dll"))).toBe(true);
    expect(existsSync(join(dest, "WidevineCdm"))).toBe(false);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
