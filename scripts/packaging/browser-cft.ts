import { existsSync, realpathSync } from "node:fs";
import { cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";

import type { Pin } from "@life/server/src/core/pinned";
import { cachedDownload } from "@life/server/src/core/pinned";
import { execOk } from "@life/server/src/core/proc";
import {
  PINNED_WINDOWS_CFT_FILES,
  verifyLifeBrowserOutcome,
} from "@life/server/src/host/platform/browser-platform";

import { isMachOFile } from "./bundled-tools";

// Pinned Chrome for Testing (CfT) build metadata, Widevine removal, and bottom-up macOS signing helper
// for Life's isolated browser (owner ruling of 30 Dec 2026: self-signed Chrome for Testing).
// Privacy: when invoked by packaging builds, fetches official Chrome for Testing archives from
// `storage.googleapis.com` (build machine IP only, zero user data; SECURITY.md, "What leaves the Mac").

export const CFT_VERSION = "159.0.8154.112";

export type CftPlatform = "mac-arm64" | "mac-x64" | "win64";

/** Verified SHA-256 digests for official Chrome for Testing `159.0.8154.112` archives. */
export const CFT_SHA256: Readonly<Record<CftPlatform, string>> = {
  "mac-arm64":
    "5e17989f49537c43cc79c976d395f59fdae24d3e5c819922fd7ead662d9ad743",
  "mac-x64": "01d22a50096e9d46979845ec0b71ae54c2bc13334a474575ef7c7bd3f6c3a2dd",
  win64: "15213afbf51b58d415731ad42d53fac7e2151b534c4325c2b14c5899e9ca9f31",
};

/** Official Google Chrome for Testing download URL for a pinned platform. */
export function cftDownloadUrlOf(
  platform: CftPlatform,
  version: string = CFT_VERSION
): string {
  return `https://storage.googleapis.com/chrome-for-testing-public/${version}/${platform}/chrome-${platform}.zip`;
}

/** Pinned download descriptor (URL + SHA-256) for `cachedDownload`. */
export function cftPinOf(platform: CftPlatform): Pin {
  return {
    sha256: CFT_SHA256[platform],
    url: cftDownloadUrlOf(platform),
  };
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

export const isFrameworkMainBinary = (filePath: string): boolean => {
  const parts = filePath.split(sep);
  const name = parts.at(-1);
  if (name === undefined || name === "") {
    return false;
  }
  const frameworkDir = `${name}.framework`;
  // Unversioned (`X.framework/X`) or versioned (`X.framework/Versions/<v>/X`).
  return (
    parts.at(-2) === frameworkDir ||
    (parts.at(-3) === "Versions" && parts.at(-4) === frameworkDir)
  );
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

/**
 * Downloads (with SHA-256 pin via `cachedDownload`), unpacks, strips Widevine, and signs Chrome for Testing
 * into `destDir/Google Chrome for Testing.app` for `Life.app/Contents/Helpers/browser`.
 */
export async function stageChromeForTestingMac(options: {
  arch: "amd64" | "arm64";
  buildCache: string;
  destDir: string;
  entitlementsOut: string;
  identity: string;
  run?: SignRunner;
}): Promise<string> {
  const run = options.run ?? ((cmd) => execOk(cmd, { timeout: 600_000 }));
  const platform: CftPlatform =
    options.arch === "arm64" ? "mac-arm64" : "mac-x64";
  const zip = await cachedDownload(cftPinOf(platform), options.buildCache);
  const staging = join(options.destDir, ".cft-staging");
  const appDest = join(options.destDir, "Google Chrome for Testing.app");
  await rm(staging, { force: true, recursive: true });
  await rm(appDest, { force: true, recursive: true });
  await mkdir(staging, { recursive: true });
  try {
    await run(["ditto", "-x", "-k", zip, staging]);
    const unpackedApp = join(
      staging,
      `chrome-${platform}`,
      "Google Chrome for Testing.app"
    );
    if (!existsSync(unpackedApp)) {
      throw new Error(`mac: CfT archive missing ${unpackedApp}`);
    }
    await cp(unpackedApp, appDest, { recursive: true, verbatimSymlinks: true });
    await writeFile(options.entitlementsOut, CFT_ENTITLEMENTS_PLIST);
    await signChromeForTestingMac(
      appDest,
      options.identity,
      options.entitlementsOut,
      run
    );
    return appDest;
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
}

/**
 * Downloads (with SHA-256 pin), unpacks, strips Widevine, and verifies pinned Windows core binaries
 * (`chrome.exe`, `chrome_elf.dll`, `chrome.dll`) against their SHA-256 digests in `destDir` (`resources/browser`).
 */
export async function stageChromeForTestingWindows(
  destDir: string,
  unpack: (pin: Pin, dest: string) => Promise<void>,
  expectedWindowsFiles: Readonly<
    Record<string, string>
  > = PINNED_WINDOWS_CFT_FILES
): Promise<void> {
  const staging = join(destDir, "..", ".cft-win-staging");
  await rm(staging, { force: true, recursive: true });
  await rm(destDir, { force: true, recursive: true });
  try {
    await unpack(cftPinOf("win64"), staging);
    const unpacked = join(staging, "chrome-win64");
    if (!existsSync(unpacked)) {
      throw new Error(`windows: CfT archive missing ${unpacked}`);
    }
    await stripProprietaryComponents(unpacked);
    await cp(unpacked, destDir, { recursive: true });
    const outcome = await verifyLifeBrowserOutcome(
      join(destDir, "chrome.exe"),
      { expectedWindowsFiles, windows: true }
    );
    if (outcome !== "ok") {
      throw new Error(
        `windows: staged CfT failed pinned SHA-256 verification (${outcome})`
      );
    }
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
}
