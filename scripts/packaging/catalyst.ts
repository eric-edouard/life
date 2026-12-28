import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { exec, execOk } from "@life/server/src/core/proc";

/** Path of the embedded Mac Catalyst client inside Life.app (matches `AppLauncher.swift`). */
export const CATALYST_EMBED_REL = "Contents/Helpers/Life.app";
/** Bundle identifier of the embedded Mac Catalyst client (matches `apps/ios/project.yml`). */
export const CATALYST_BUNDLE_ID = "com.ericedouard.life.desktop";
/** Minimum macOS version of the embedded Mac Catalyst client (matches `apps/ios/project.yml` & `AppLauncher.swift`). */
export const CATALYST_MACOS_MINIMUM = "26.5";
/** Relative path to the Catalyst entitlements plist. */
export const CATALYST_ENTITLEMENTS_REL = "apps/ios/Catalyst.entitlements";

type Sign = (file: string) => Promise<unknown>;
type SignWith = (entitlementsFile: string, file: string) => Promise<unknown>;

export interface CatalystOptions {
  /** Destination outer `Life.app` bundle path. */
  app: string;
  /** Shared build cache root (for XcodeGen cache, DerivedData, SourcePackages). */
  buildCache: string;
  /** Signing identity (`-` for ad hoc, or Apple Development / Developer ID). */
  identity: string;
  /** Scratch directory for staged entitlements (same output dir `app.ts` uses). */
  out: string;
  /** Optional path to a `.provisionprofile` for the Catalyst bundle ID. */
  provisioningProfile?: string;
  /** Repository root. */
  root: string;
  /** Signs a single Mach-O or nested bundle without custom entitlements. */
  sign: Sign;
  /** Signs a bundle with an explicit entitlements plist. */
  signWith: SignWith;
  /** Explicit opt-out for older Xcode or non-Catalyst environments. */
  skip?: boolean;
  /** Marketing and bundle version passed to `xcodebuild`. */
  version: string;
}

const IOS_SDK_VERSION = /\bmacosx(\d+\.\d+)|\biphoneos(\d+\.\d+)/gu;

/** Compares dotted major.minor version strings (e.g. `26.5` vs `26.3`). */
export function versionAtLeast(actual: string, minimum: string): boolean {
  const parse = (v: string) =>
    v.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const a = parse(actual);
  const b = parse(minimum);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) {
      return diff > 0;
    }
  }
  return true;
}

/** Verifies `xcodegen` and an Xcode SDK >= `CATALYST_MACOS_MINIMUM` are present before attempting a Catalyst build. */
export async function checkCatalystToolchain(): Promise<void> {
  const xcodegen = await exec(["which", "xcodegen"]);
  if (xcodegen.code !== 0) {
    throw new Error(
      "Mac Catalyst build requires xcodegen; install xcodegen or pass --skip-catalyst (LIFE_SKIP_CATALYST=1)."
    );
  }
  const sdks = await exec(["xcodebuild", "-showsdks"]);
  if (sdks.code !== 0) {
    throw new Error(
      "Mac Catalyst build requires Xcode (`xcodebuild -showsdks` failed); pass --skip-catalyst (LIFE_SKIP_CATALYST=1)."
    );
  }
  const versions = [...sdks.stdout.matchAll(IOS_SDK_VERSION)]
    .map((m) => m[1] ?? m[2] ?? "")
    .filter(Boolean);
  if (!versions.some((v) => versionAtLeast(v, CATALYST_MACOS_MINIMUM))) {
    throw new Error(
      `Mac Catalyst build requires an Xcode SDK >= ${CATALYST_MACOS_MINIMUM} (found: ${versions.join(", ") || "none"}); pass --skip-catalyst (LIFE_SKIP_CATALYST=1).`
    );
  }
}

/** Extracts `TeamIdentifier` from a decoded provisioning profile XML plist. */
export function extractProfileTeamId(profilePlistXml: string): string | null {
  const match =
    /<key>TeamIdentifier<\/key>\s*<array>\s*<string>([^<]+)<\/string>/u.exec(
      profilePlistXml
    );
  const team = match?.[1]?.trim();
  return team !== undefined && team.length > 0 ? team : null;
}

/**
 * Merges `Catalyst.entitlements` with provisioning-profile Keychain entitlements when a profile is embedded.
 * Without a profile, restricted Keychain entitlements are omitted so AMFI/codesign do not reject the bundle.
 */
export function buildCatalystEntitlementsXml(
  baseXml: string,
  teamId: string | null,
  bundleId = CATALYST_BUNDLE_ID
): string {
  if (teamId === null) {
    return baseXml;
  }
  const additions = [
    `    <key>com.apple.application-identifier</key>`,
    `    <string>${teamId}.${bundleId}</string>`,
    `    <key>com.apple.developer.team-identifier</key>`,
    `    <string>${teamId}</string>`,
    `    <key>keychain-access-groups</key>`,
    `    <array>`,
    `        <string>${teamId}.${bundleId}</string>`,
    `    </array>`,
  ].join("\n");
  const idx = baseXml.lastIndexOf("</dict>");
  if (idx === -1) {
    throw new Error("Catalyst.entitlements is missing closing </dict>");
  }
  return `${baseXml.slice(0, idx)}${additions}\n${baseXml.slice(idx)}`;
}

/** Reads a plist key via PlistBuddy. */
async function readPlistKey(plistPath: string, key: string): Promise<string> {
  return (
    await execOk(["/usr/libexec/PlistBuddy", "-c", `Print :${key}`, plistPath])
  ).trim();
}

/**
 * Signs nested frameworks and dylibs inside the embedded Catalyst app, then signs the embedded app bundle itself
 * with Catalyst entitlements (inside-out signing before the outer `Life.app` is signed).
 */
export async function signEmbeddedCatalystApp(
  embeddedApp: string,
  {
    entitlementsFile,
    identity,
    provisioningProfile,
    sign,
    signWith,
  }: {
    entitlementsFile: string;
    identity: string;
    provisioningProfile?: string;
    sign: Sign;
    signWith: SignWith;
  }
): Promise<void> {
  let effectiveEntitlements = entitlementsFile;
  if (provisioningProfile !== undefined && provisioningProfile.length > 0) {
    if (!existsSync(provisioningProfile)) {
      throw new Error(
        `LIFE_CATALYST_PROVISIONING_PROFILE not found: ${provisioningProfile}`
      );
    }
    const destProfile = join(
      embeddedApp,
      "Contents",
      "embedded.provisionprofile"
    );
    await cp(provisioningProfile, destProfile);
    if (identity !== "-") {
      const decoded = await execOk([
        "security",
        "cms",
        "-D",
        "-i",
        provisioningProfile,
      ]);
      const teamId = extractProfileTeamId(decoded);
      if (teamId === null) {
        throw new Error(
          `Provisioning profile has no TeamIdentifier: ${provisioningProfile}`
        );
      }
      const mergedXml = buildCatalystEntitlementsXml(
        await readFile(entitlementsFile, "utf-8"),
        teamId
      );
      effectiveEntitlements = `${entitlementsFile}.provisioned.plist`;
      await writeFile(effectiveEntitlements, mergedXml);
    }
  } else if (identity.startsWith("Developer ID Application")) {
    process.stderr.write(
      `catalyst: no LIFE_CATALYST_PROVISIONING_PROFILE set — signing without a provisioning profile; Data Protection Keychain writes require a Developer ID provisioning profile for ${CATALYST_BUNDLE_ID}.\n`
    );
  }

  const frameworksDir = join(embeddedApp, "Contents", "Frameworks");
  if (existsSync(frameworksDir)) {
    const entries = await readdir(frameworksDir, { withFileTypes: true });
    for (const entry of entries) {
      const target = join(frameworksDir, entry.name);
      if (entry.isDirectory() && entry.name.endsWith(".framework")) {
        await sign(target);
      } else if (entry.isFile() && entry.name.endsWith(".dylib")) {
        await sign(target);
      }
    }
  }

  await signWith(effectiveEntitlements, embeddedApp);
}

/** Verifies outer and inner bundle IDs and minimum macOS versions match the M09b / M02 contract. */
export async function verifyEmbeddedCatalystLayout(outerApp: string): Promise<{
  innerBundleId: string;
  innerMinOs: string;
  outerBundleId: string;
  outerMinOs: string;
}> {
  const outerPlist = join(outerApp, "Contents", "Info.plist");
  const innerApp = join(outerApp, CATALYST_EMBED_REL);
  const innerPlist = join(innerApp, "Contents", "Info.plist");
  if (!existsSync(innerPlist)) {
    throw new Error(
      `Embedded Catalyst app missing Info.plist at ${innerPlist}`
    );
  }
  const [outerBundleId, outerMinOs, innerBundleId, innerMinOs] =
    await Promise.all([
      readPlistKey(outerPlist, "CFBundleIdentifier"),
      readPlistKey(outerPlist, "LSMinimumSystemVersion"),
      readPlistKey(innerPlist, "CFBundleIdentifier"),
      readPlistKey(innerPlist, "LSMinimumSystemVersion"),
    ]);
  if (outerBundleId !== "app.life.mac") {
    throw new Error(
      `Outer Life.app CFBundleIdentifier is ${outerBundleId}, expected app.life.mac`
    );
  }
  if (innerBundleId !== CATALYST_BUNDLE_ID) {
    throw new Error(
      `Embedded Catalyst CFBundleIdentifier is ${innerBundleId}, expected ${CATALYST_BUNDLE_ID}`
    );
  }
  if (innerMinOs !== CATALYST_MACOS_MINIMUM) {
    throw new Error(
      `Embedded Catalyst LSMinimumSystemVersion is ${innerMinOs}, expected ${CATALYST_MACOS_MINIMUM}`
    );
  }
  return { innerBundleId, innerMinOs, outerBundleId, outerMinOs };
}

/**
 * Builds the Mac Catalyst `Life` app from `apps/ios`, embeds it at `Contents/Helpers/Life.app`,
 * verifies its metadata, and signs it inside-out before the outer `Life.app` is signed.
 */
export async function buildAndEmbedCatalystApp(
  opts: CatalystOptions
): Promise<boolean> {
  if (opts.skip === true || process.env.LIFE_SKIP_CATALYST === "1") {
    process.stdout.write(
      "catalyst: skipped (--skip-catalyst / LIFE_SKIP_CATALYST=1); Life.app will fall back to native window.\n"
    );
    return false;
  }
  await checkCatalystToolchain();

  const iosDir = join(opts.root, "apps", "ios");
  const catalystCache = join(opts.buildCache, "catalyst");
  const xcodegenCache = join(catalystCache, "xcodegen-cache");
  const derivedData = join(catalystCache, "DerivedData");
  const sourcePackages = join(catalystCache, "SourcePackages");
  await mkdir(catalystCache, { recursive: true });

  if (!existsSync(join(iosDir, "Life.xcodeproj", "project.pbxproj"))) {
    await rm(xcodegenCache, { force: true });
  }
  await execOk(
    [
      "xcodegen",
      "generate",
      "--quiet",
      "--use-cache",
      "--cache-path",
      xcodegenCache,
    ],
    { cwd: iosDir, timeout: 300_000 }
  );

  await execOk(
    [
      "xcodebuild",
      "-project",
      "Life.xcodeproj",
      "-scheme",
      "Life",
      "-configuration",
      "Release",
      "-destination",
      "generic/platform=macOS,variant=Mac Catalyst",
      "-derivedDataPath",
      derivedData,
      "-clonedSourcePackagesDirPath",
      sourcePackages,
      "-jobs",
      "8",
      "-skipPackagePluginValidation",
      "-skipPackageUpdates",
      "-onlyUsePackageVersionsFromResolvedFile",
      "-quiet",
      "build",
      "CODE_SIGNING_ALLOWED=NO",
      "ARCHS=arm64",
      "ONLY_ACTIVE_ARCH=YES",
      "COMPILER_INDEX_STORE_ENABLE=NO",
      "TOOLCHAINS=com.apple.dt.toolchain.XcodeDefault",
      `MARKETING_VERSION=${opts.version}`,
      `CURRENT_PROJECT_VERSION=${opts.version}`,
    ],
    { cwd: iosDir, timeout: 1_800_000 }
  );

  const builtApp = join(
    derivedData,
    "Build",
    "Products",
    "Release-maccatalyst",
    "Life.app"
  );
  if (!existsSync(builtApp)) {
    throw new Error(`Catalyst build produced no app at ${builtApp}`);
  }

  const embeddedApp = join(opts.app, CATALYST_EMBED_REL);
  await rm(embeddedApp, { force: true, recursive: true });
  await mkdir(resolve(embeddedApp, ".."), { recursive: true });
  await execOk(["ditto", "--norsrc", builtApp, embeddedApp]);

  // Ensure LSMinimumSystemVersion is pinned to 26.5 on the embedded Catalyst bundle.
  const embeddedPlist = join(embeddedApp, "Contents", "Info.plist");
  const existingMinOs = await exec([
    "/usr/libexec/PlistBuddy",
    "-c",
    "Print :LSMinimumSystemVersion",
    embeddedPlist,
  ]);
  if (existingMinOs.code !== 0) {
    await execOk([
      "/usr/libexec/PlistBuddy",
      "-c",
      `Add :LSMinimumSystemVersion string ${CATALYST_MACOS_MINIMUM}`,
      embeddedPlist,
    ]);
  } else if (existingMinOs.stdout.trim() !== CATALYST_MACOS_MINIMUM) {
    await execOk([
      "/usr/libexec/PlistBuddy",
      "-c",
      `Set :LSMinimumSystemVersion ${CATALYST_MACOS_MINIMUM}`,
      embeddedPlist,
    ]);
  }

  const stagedEntitlements = join(opts.out, "catalyst.entitlements.plist");
  await cp(join(opts.root, CATALYST_ENTITLEMENTS_REL), stagedEntitlements);

  await signEmbeddedCatalystApp(embeddedApp, {
    entitlementsFile: stagedEntitlements,
    identity: opts.identity,
    provisioningProfile:
      opts.provisioningProfile ??
      process.env.LIFE_CATALYST_PROVISIONING_PROFILE,
    sign: opts.sign,
    signWith: opts.signWith,
  });

  await execOk(["codesign", "--verify", "--deep", "--strict", embeddedApp]);
  return true;
}
