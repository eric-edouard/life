import { existsSync, realpathSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { basename, join, sep } from "node:path";

import { execOk } from "@life/server/src/core/proc";

import { isMachOFile } from "./bundled-tools";

// Pinned Chrome for Testing (CfT) build metadata, Widevine removal, and bottom-up macOS signing helper
// for Life's isolated browser (owner ruling of 30 Dec 2026: self-signed Chrome for Testing).
// Privacy: when invoked by packaging builds, fetches official Chrome for Testing archives from
// `storage.googleapis.com` (build machine IP only, zero user data; SECURITY.md, "What leaves the Mac").

export const CFT_VERSION = "159.0.8154.112";

export type CftPlatform = "mac-arm64" | "mac-x64" | "win64";

/** Official Google Chrome for Testing download URL for a pinned platform. */
export function cftDownloadUrlOf(
  platform: CftPlatform,
  version: string = CFT_VERSION
): string {
  return `https://storage.googleapis.com/chrome-for-testing-public/${version}/${platform}/chrome-${platform}.zip`;
}

/** Minimal hardened-runtime entitlements required for Chromium V8 JIT and renderer processes on macOS. */
export const CFT_ENTITLEMENTS_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-jit</key>
  <true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
  <true/>
  <key>com.apple.security.cs.disable-library-validation</key>
  <true/>
</dict>
</plist>
`;

const depthOf = (path: string): number => path.split(sep).length;

/**
 * Strips proprietary Widevine CDM directories from an unpacked Chrome for Testing bundle before signing.
 * Widevine's license prohibits redistribution without a separate Google agreement.
 */
export async function stripProprietaryComponents(
  bundleRoot: string
): Promise<string[]> {
  const entries = await readdir(bundleRoot, {
    recursive: true,
    withFileTypes: true,
  });
  const removed: string[] = [];
  for (const entry of entries) {
    if (
      entry.isDirectory() &&
      !entry.isSymbolicLink() &&
      entry.name === "WidevineCdm"
    ) {
      const target = join(entry.parentPath, entry.name);
      if (existsSync(target)) {
        await rm(target, { force: true, recursive: true });
        removed.push(target);
      }
    }
  }
  return removed;
}

export interface MacSignInputs {
  appBundlePath: string;
  /** Standalone Mach-O executables and `.dylib`/`.so` libraries (excluding bundle main binaries signed with their `.app`). */
  binaries: readonly string[];
  frameworks: readonly string[];
  nestedApps: readonly string[];
}

/**
 * Computes deterministic bottom-up macOS signing order for a Chrome for Testing `.app` bundle:
 * deepest standalone Mach-O binaries & libraries first (including `chrome_crashpad_handler`,
 * `app_mode_loader`, `web_app_shortcut_copier`), then nested helper `.app` bundles, then `.framework`
 * bundles, then the outer `.app` bundle last so notarization and `codesign --verify --deep --strict` pass.
 */
export function macSignOrderOf(inputs: MacSignInputs): string[] {
  const byDepthDesc = (a: string, b: string) =>
    depthOf(b) - depthOf(a) || a.localeCompare(b);
  return [
    ...new Set(inputs.binaries).values().toArray().toSorted(byDepthDesc),
    ...new Set(inputs.nestedApps.filter((p) => p !== inputs.appBundlePath))
      .values()
      .toArray()
      .toSorted(byDepthDesc),
    ...new Set(inputs.frameworks).values().toArray().toSorted(byDepthDesc),
    inputs.appBundlePath,
  ];
}

export type SignRunner = (cmd: string[]) => Promise<string>;

const isAppMainBinary = (filePath: string): boolean => {
  const parts = filePath.split(sep);
  const macOsIdx = parts.lastIndexOf("MacOS");
  if (macOsIdx < 2 || macOsIdx !== parts.length - 2) {
    return false;
  }
  return (
    parts[macOsIdx - 1] === "Contents" &&
    (parts[macOsIdx - 2] ?? "").endsWith(".app")
  );
};

const isFrameworkMainBinary = (filePath: string): boolean => {
  const name = basename(filePath);
  const parent = basename(join(filePath, ".."));
  return filePath.includes(".framework") && `${name}.framework` === parent;
};

/**
 * Strips Widevine, recursively signs every non-symlink Mach-O executable, library, nested helper `.app`,
 * `.framework`, and outer `.app` with Life's identity, and verifies `--deep --strict`.
 */
export async function signChromeForTestingMac(
  appBundlePath: string,
  identity: string,
  entitlementsPath: string,
  run: SignRunner = (cmd) => execOk(cmd, { timeout: 300_000 })
): Promise<void> {
  await stripProprietaryComponents(appBundlePath);

  const rawEntries = await readdir(appBundlePath, {
    recursive: true,
    withFileTypes: true,
  });
  const binaries: string[] = [];
  const nestedApps: string[] = [];
  const frameworks: string[] = [];
  const seenRealPaths = new Set<string>();

  for (const entry of rawEntries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const fullPath = join(entry.parentPath, entry.name);
    let realPath: string;
    try {
      realPath = realpathSync(fullPath);
    } catch {
      continue;
    }
    if (seenRealPaths.has(realPath)) {
      continue;
    }
    seenRealPaths.add(realPath);
    if (entry.isDirectory()) {
      if (
        entry.name.endsWith(".app") &&
        realPath !== realpathSync(appBundlePath)
      ) {
        nestedApps.push(realPath);
      } else if (entry.name.endsWith(".framework")) {
        frameworks.push(realPath);
      }
      continue;
    }
    if (entry.isFile()) {
      if (
        entry.name.endsWith(".dylib") ||
        entry.name.endsWith(".so") ||
        (!(isAppMainBinary(realPath) || isFrameworkMainBinary(realPath)) &&
          (await isMachOFile(realPath)))
      ) {
        binaries.push(realPath);
      }
    }
  }

  const ordered = macSignOrderOf({
    appBundlePath,
    binaries,
    frameworks,
    nestedApps,
  });
  const hardened =
    identity === "-" ? [] : ["--options", "runtime", "--timestamp"];
  for (const target of ordered) {
    await run([
      "codesign",
      "--force",
      "--sign",
      identity,
      ...hardened,
      "--entitlements",
      entitlementsPath,
      target,
    ]);
  }
  await run(["codesign", "--verify", "--deep", "--strict", appBundlePath]);
}
