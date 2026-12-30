import { readdir } from "node:fs/promises";
import { join, sep } from "node:path";

import { execOk } from "@life/server/src/core/proc";

// Pinned Chrome for Testing (CfT) build metadata and bottom-up macOS signing helper for Life's isolated browser
// (owner ruling of 30 Dec 2026: self-signed Chrome for Testing).
// Privacy: build-time fetch of official Chrome for Testing archives from `storage.googleapis.com` carries no user data
// (build machine IP only; SECURITY.md, "What leaves the Mac"). Off: do not run packaging builds.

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
 * Computes deterministic bottom-up macOS signing order for a Chrome for Testing `.app` bundle:
 * deepest libraries (`.dylib`/`.so`) first, then nested helper `.app` bundles, then `.framework` bundles,
 * then the outer `.app` bundle last so `codesign --verify --deep --strict` succeeds.
 */
export function macSignOrderOf(
  appBundlePath: string,
  entries: readonly string[]
): string[] {
  const libs = entries
    .filter((p) => p.endsWith(".dylib") || p.endsWith(".so"))
    .toSorted((a, b) => depthOf(b) - depthOf(a) || a.localeCompare(b));
  const nestedApps = entries
    .filter((p) => p !== appBundlePath && p.endsWith(".app"))
    .toSorted((a, b) => depthOf(b) - depthOf(a) || a.localeCompare(b));
  const frameworks = entries
    .filter((p) => p.endsWith(".framework"))
    .toSorted((a, b) => depthOf(b) - depthOf(a) || a.localeCompare(b));
  return [...libs, ...nestedApps, ...frameworks, appBundlePath];
}

export type SignRunner = (cmd: string[]) => Promise<string>;

/** Recursively signs a Chrome for Testing `.app` bundle with Life's identity and verifies `--deep --strict`. */
export async function signChromeForTestingMac(
  appBundlePath: string,
  identity: string,
  entitlementsPath: string,
  run: SignRunner = (cmd) => execOk(cmd, { timeout: 300_000 })
): Promise<void> {
  const rawEntries = await readdir(appBundlePath, {
    recursive: true,
    withFileTypes: true,
  });
  const paths = rawEntries.map((entry) => join(entry.parentPath, entry.name));
  const ordered = macSignOrderOf(appBundlePath, paths);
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
