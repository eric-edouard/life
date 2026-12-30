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
/** Maximum allowed `LSMinimumSystemVersion` for the outer `Life.app` host bundle. */
export const OUTER_MACOS_MINIMUM = "14.0";
/** Relative path to the Catalyst entitlements plist. */
export const CATALYST_ENTITLEMENTS_REL = "apps/ios/Catalyst.entitlements";

type Sign = (file: string) => Promise<unknown>;
type SignWith = (entitlementsFile: string, file: string) => Promise<unknown>;

export interface CatalystOptions {
  /** Local-dev opt-in allowing non-ad-hoc signing without a provisioning profile (Keychain writes will fail). */
  allowUnprovisioned?: boolean;
  /** Destination outer `Life.app` bundle path. */
  app: string;
  /** Shared build cache root (for XcodeGen cache, DerivedData, SourcePackages). */
  buildCache: string;
  /** Signing identity (`-` for ad hoc, or Apple Development / Developer ID / SHA-1 fingerprint). */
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
  /** The same window already built unsigned by another job (`app-window.ts`), instead of building it here. */
  window?: string;
}

/** Runs one command and gives its output, or throws. */
type Run = (cmd: string[]) => Promise<string>;

const IOS_SDK_VERSION = /\bmacosx(\d+\.\d+)|\biphoneos(\d+\.\d+)/gu;
const DOTTED_VERSION = /^\d+(?:\.\d+)*$/u;

/** Parses a dotted numeric version string into integer components, or returns `null` if invalid. */
function parseVersion(version: string): number[] | null {
  if (!DOTTED_VERSION.test(version)) {
    return null;
  }
  return version.split(".").map((part) => Number.parseInt(part, 10));
}

/** Compares dotted numeric version strings component-wise (e.g. `26.10 > 26.5`, `14.0.1 > 14.0`). */
export function versionAtLeast(actual: string, minimum: string): boolean {
  const a = parseVersion(actual);
  const b = parseVersion(minimum);
  if (a === null || b === null) {
    return false;
  }
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) {
      return diff > 0;
    }
  }
  return true;
}

/** True when `actual` is strictly newer than `maximum` (or unparseable), using integer-component comparison. */
export function versionExceeds(actual: string, maximum: string): boolean {
  return !versionAtLeast(maximum, actual);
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

/** Extracts the `<dict>...</dict>` body of `<key>Entitlements</key>` from a decoded provisioning profile plist. */
function extractEntitlementsDict(profilePlistXml: string): string | null {
  const startMatch = /<key>Entitlements<\/key>\s*<dict>/u.exec(profilePlistXml);
  if (startMatch === null) {
    return null;
  }
  const bodyStart = startMatch.index + startMatch[0].length;
  let depth = 1;
  const tagPattern = /<(\/?)dict>/gu;
  tagPattern.lastIndex = bodyStart;
  for (
    let m = tagPattern.exec(profilePlistXml);
    m !== null;
    m = tagPattern.exec(profilePlistXml)
  ) {
    depth += m[1] === "/" ? -1 : 1;
    if (depth === 0) {
      return profilePlistXml.slice(bodyStart, m.index);
    }
  }
  return null;
}

/** Lets macOS draw a chat's picture in front of its notification (`ChatMessageNotification.communication`). */
const MESSAGE_PICTURES = "com.apple.developer.usernotifications.communication";

/**
 * Validates that a decoded provisioning profile authorizes `bundleId` and its Data Protection Keychain access group.
 * Checks `TeamIdentifier`, `Entitlements["com.apple.application-identifier"]`, and `Entitlements["keychain-access-groups"]`.
 */
export function validateProvisioningProfile(
  profilePlistXml: string,
  bundleId = CATALYST_BUNDLE_ID
): {
  applicationIdentifier: string;
  grantsMessagePictures: boolean;
  teamId: string;
} {
  const teamId = extractProfileTeamId(profilePlistXml);
  if (teamId === null) {
    throw new Error("Provisioning profile has no TeamIdentifier");
  }
  const entitlements = extractEntitlementsDict(profilePlistXml);
  if (entitlements === null) {
    throw new Error("Provisioning profile has no Entitlements dictionary");
  }
  const expectedAppId = `${teamId}.${bundleId}`;
  const appIdMatch =
    /<key>com\.apple\.application-identifier<\/key>\s*<string>([^<]+)<\/string>/u.exec(
      entitlements
    );
  const actualAppId = appIdMatch?.[1]?.trim();
  if (actualAppId !== expectedAppId) {
    throw new Error(
      `Provisioning profile com.apple.application-identifier is "${actualAppId ?? "(missing)"}", expected "${expectedAppId}"`
    );
  }
  const kcBlock =
    /<key>keychain-access-groups<\/key>\s*<array>([\s\S]*?)<\/array>/u.exec(
      entitlements
    )?.[1];
  const kcGroups =
    kcBlock === undefined
      ? []
      : [...kcBlock.matchAll(/<string>([^<]+)<\/string>/gu)].map((m) =>
          (m[1] ?? "").trim()
        );
  const allowedGroups = new Set([expectedAppId, `${teamId}.*`]);
  if (!kcGroups.some((g) => allowedGroups.has(g))) {
    throw new Error(
      `Provisioning profile keychain-access-groups (${kcGroups.join(", ") || "none"}) does not authorize "${expectedAppId}"`
    );
  }
  return {
    applicationIdentifier: expectedAppId,
    grantsMessagePictures:
      /<key>com\.apple\.developer\.usernotifications\.communication<\/key>\s*<true\s*\/>/u.test(
        entitlements
      ),
    teamId,
  };
}

/**
 * Merges `Catalyst.entitlements` with provisioning-profile Keychain entitlements when a profile is embedded.
 * Without a profile, restricted Keychain entitlements are omitted so AMFI/codesign do not reject the bundle.
 * `grantsMessagePictures` is the profile's own word: macOS refuses to open an app that claims what its profile lacks.
 */
export function buildCatalystEntitlementsXml(
  baseXml: string,
  teamId: string | null,
  grantsMessagePictures: boolean,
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
    ...(grantsMessagePictures
      ? [`    <key>${MESSAGE_PICTURES}</key>`, `    <true/>`]
      : []),
  ].join("\n");
  const idx = baseXml.lastIndexOf("</dict>");
  if (idx === -1) {
    throw new Error("Catalyst.entitlements is missing closing </dict>");
  }
  return `${baseXml.slice(0, idx)}${additions}\n${baseXml.slice(idx)}`;
}

/** Reads a plist key via PlistBuddy. */
async function readPlistKey(
  plistPath: string,
  key: string,
  run: Run = execOk
): Promise<string> {
  return (
    await run(["/usr/libexec/PlistBuddy", "-c", `Print :${key}`, plistPath])
  ).trim();
}

/**
 * Refuses a window that is not this commit's and this version's own: a stale one would be signed and shipped unseen.
 * `build-stamp.txt` is written by the build itself (`apps/ios/project.yml`), with a `+` when its files were changed.
 */
export async function checkWindowBuild(
  window: string,
  { commit, version }: { commit: string; version: string },
  run?: Run
): Promise<void> {
  const contents = join(window, "Contents");
  const stamp = await readFile(
    join(contents, "Resources", "build-stamp.txt"),
    "utf-8"
  ).then(
    (text) => text.trim(),
    () => ""
  );
  if (!(/^[0-9a-f]{7,40}$/u.test(stamp) && commit.startsWith(stamp))) {
    throw new Error(
      `The app window was built from "${stamp || "(no stamp)"}", not ${commit}`
    );
  }
  for (const key of ["CFBundleShortVersionString", "CFBundleVersion"]) {
    const built = await readPlistKey(join(contents, "Info.plist"), key, run);
    if (built !== version) {
      throw new Error(`The app window's ${key} is ${built}, not ${version}`);
    }
  }
}

/**
 * Signs nested frameworks and dylibs inside the embedded Catalyst app, then signs the embedded app bundle itself
 * with Catalyst entitlements (inside-out signing before the outer `Life.app` is signed).
 * Non-ad-hoc signing (`identity !== "-"`) requires a matching provisioning profile unless `allowUnprovisioned` is set.
 */
export async function signEmbeddedCatalystApp(
  embeddedApp: string,
  {
    allowUnprovisioned = false,
    decodeProfile,
    entitlementsFile,
    identity,
    provisioningProfile,
    sign,
    signWith,
  }: {
    allowUnprovisioned?: boolean;
    decodeProfile?: (profilePath: string) => Promise<string>;
    entitlementsFile: string;
    identity: string;
    provisioningProfile?: string;
    sign: Sign;
    signWith: SignWith;
  }
): Promise<void> {
  const isSigned = identity !== "-";
  const hasProfile =
    provisioningProfile !== undefined && provisioningProfile.length > 0;
  let effectiveEntitlements = entitlementsFile;

  if (hasProfile) {
    if (!existsSync(provisioningProfile)) {
      throw new Error(
        `LIFE_CATALYST_PROVISIONING_PROFILE not found: ${provisioningProfile}`
      );
    }
    const decoded = await (decodeProfile
      ? decodeProfile(provisioningProfile)
      : execOk(["security", "cms", "-D", "-i", provisioningProfile]));
    const { grantsMessagePictures, teamId } = validateProvisioningProfile(
      decoded,
      CATALYST_BUNDLE_ID
    );
    const destProfile = join(
      embeddedApp,
      "Contents",
      "embedded.provisionprofile"
    );
    await cp(provisioningProfile, destProfile);
    if (isSigned) {
      const mergedXml = buildCatalystEntitlementsXml(
        await readFile(entitlementsFile, "utf-8"),
        teamId,
        grantsMessagePictures
      );
      effectiveEntitlements = `${entitlementsFile}.provisioned.plist`;
      await writeFile(effectiveEntitlements, mergedXml);
    }
  } else if (
    isSigned &&
    !allowUnprovisioned &&
    process.env.LIFE_ALLOW_UNPROVISIONED_CATALYST !== "1"
  ) {
    throw new Error(
      `Signed Mac Catalyst build (identity "${identity}") requires LIFE_CATALYST_PROVISIONING_PROFILE authorizing ${CATALYST_BUNDLE_ID} and its keychain-access-groups (Data Protection Keychain fails without it); pass --allow-unprovisioned-catalyst (LIFE_ALLOW_UNPROVISIONED_CATALYST=1) only for local dev.`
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
export async function verifyEmbeddedCatalystLayout(
  outerApp: string,
  run?: Run
): Promise<{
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
      readPlistKey(outerPlist, "CFBundleIdentifier", run),
      readPlistKey(outerPlist, "LSMinimumSystemVersion", run),
      readPlistKey(innerPlist, "CFBundleIdentifier", run),
      readPlistKey(innerPlist, "LSMinimumSystemVersion", run),
    ]);
  if (outerBundleId !== "app.life.mac") {
    throw new Error(
      `Outer Life.app CFBundleIdentifier is ${outerBundleId}, expected app.life.mac`
    );
  }
  if (versionExceeds(outerMinOs, OUTER_MACOS_MINIMUM)) {
    throw new Error(
      `Outer Life.app LSMinimumSystemVersion is ${outerMinOs}, must be <= ${OUTER_MACOS_MINIMUM}`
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

/** Builds the Mac Catalyst `Life` app from `apps/ios`, unsigned, and says where it is. */
export async function buildCatalystApp({
  buildCache,
  root,
  version,
}: Pick<CatalystOptions, "buildCache" | "root" | "version">): Promise<string> {
  await checkCatalystToolchain();

  const iosDir = join(root, "apps", "ios");
  const catalystCache = join(buildCache, "catalyst");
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
      `MARKETING_VERSION=${version}`,
      `CURRENT_PROJECT_VERSION=${version}`,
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
  return builtApp;
}

/**
 * Embeds the Mac Catalyst app at `Contents/Helpers/Life.app`, built here or by another job (`opts.window`), and signs
 * it inside-out before the outer `Life.app` is signed.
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
  let builtApp = opts.window;
  if (builtApp === undefined) {
    builtApp = await buildCatalystApp(opts);
  } else {
    const commit = await execOk(["git", "-C", opts.root, "rev-parse", "HEAD"]);
    await checkWindowBuild(builtApp, {
      commit: commit.trim(),
      version: opts.version,
    });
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
    allowUnprovisioned: opts.allowUnprovisioned,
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
