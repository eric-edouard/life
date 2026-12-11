import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hasher } from "@life/server/src/core/hash";
import { exec, execOk } from "@life/server/src/core/proc";
import project from "../../apps/ios/project.yml";
import { startScriptProcess } from "../shared/script-cli";

// The one iOS simulator helper for scripts (`e2e-demo.ts`, `e2e-phone.ts`): build the Debug app, find/create/clone a
// simulator, boot, grant privacy, set appearance, install, launch, open URLs, photograph or record, shut down.
// Every `xcrun simctl` call in non-test scripts lives here (`scripts/gates/script-helpers.test.ts`).

const REPO = join(import.meta.dir, "../..");
// The iPhone app's id, from its one place (`PHONE_BUNDLE_ID`, project.yml).
export const APP_ID: string = project.settings.base.PHONE_BUNDLE_ID;

/** All trees that feed an iOS app or E2E build: iOS code, wire/E2E fixtures, and Life's bundled fonts. */
const IOS_BUILD_INPUTS = [
  "apps/ios",
  "fixtures/wire",
  "fixtures/e2e",
  "assets/fonts",
];

export interface SimulatorDevice {
  isAvailable: boolean;
  name: string;
  state: string;
  udid: string;
}

/** Lists every available simulator across runtimes. */
export async function listSimulators(): Promise<SimulatorDevice[]> {
  const { devices } = JSON.parse(
    await execOk(["xcrun", "simctl", "list", "devices", "-j"])
  ) as { devices: Record<string, SimulatorDevice[]> };
  return Object.values(devices).flat();
}

/** The simulator named `name`, if one exists and is available. */
export async function findSimulator(name: string) {
  return (await listSimulators()).find((d) => d.name === name && d.isAvailable);
}

/**
 * A new simulator named `name` on the newest iOS runtime, of `deviceType` (else its first iPhone): an older runtime may
 * be a beta that lacks the SDK's APIs, and the app dies.
 */
export async function createSimulator(name: string, deviceType?: string) {
  const { runtimes } = JSON.parse(
    await execOk(["xcrun", "simctl", "list", "runtimes", "-j"])
  ) as {
    runtimes: {
      identifier: string;
      platform: string;
      supportedDeviceTypes: { identifier: string; productFamily: string }[];
    }[];
  };
  const newest = runtimes.filter((r) => r.platform === "iOS").at(-1);
  const type = newest?.supportedDeviceTypes.find((d) =>
    deviceType ? d.identifier === deviceType : d.productFamily === "iPhone"
  );
  if (!(newest && type)) {
    throw new Error(`no iOS runtime with ${deviceType ?? "an iPhone"}`);
  }
  return (
    await execOk([
      "xcrun",
      "simctl",
      "create",
      name,
      type.identifier,
      newest.identifier,
    ])
  ).trim();
}

/** Clones `sourceName` to `cloneName` if `cloneName` does not already exist; returns its device record. */
export async function cloneSimulator(
  sourceName: string,
  cloneName: string
): Promise<SimulatorDevice> {
  const all = await listSimulators();
  const have = all.find((d) => d.name === cloneName);
  if (have) {
    return have;
  }
  const source = all.find((d) => d.name === sourceName);
  if (!source) {
    throw new Error(`no ${sourceName} simulator`);
  }
  // A clone needs its source shut down.
  await shutdown(source.udid);
  const udid = (
    await execOk(["xcrun", "simctl", "clone", source.udid, cloneName])
  ).trim();
  return { isAvailable: true, name: cloneName, state: "Shutdown", udid };
}

/**
 * What the iOS app/E2E build reads, as git sees it in this checkout (tracked index, uncommitted diff, and untracked
 * file contents across iOS sources, fixtures, and bundled fonts).
 */
export async function sourceStamp() {
  const git = (args: string[]) =>
    execOk(["git", ...args, "--", ...IOS_BUILD_INPUTS], { cwd: REPO });
  const untracked = (
    await git(["ls-files", "--others", "--exclude-standard", "-z"])
  )
    .split("\0")
    .filter(Boolean);
  const hash = sha256Hasher()
    .update(await git(["ls-files", "--stage"]))
    .update("\0")
    .update(await git(["diff", "--binary"]))
    .update("\0")
    .update(untracked.join("\0"));
  for (const rel of untracked) {
    const full = join(REPO, rel);
    if (existsSync(full)) {
      hash.update("\0");
      hash.update(readFileSync(full));
    }
  }
  return hash.digest("hex");
}

/**
 * Builds the Debug app for `udid` into `derivedData`; returns the app's path. A build of the same sources (`sourceStamp`,
 * kept beside it) is reused.
 */
export async function buildApp(udid: string, derivedData: string) {
  const app = join(
    derivedData,
    "Build/Products/Debug-iphonesimulator/Life.app"
  );
  const stampFile = join(derivedData, ".source-stamp");
  const stamp = await sourceStamp();
  if (
    existsSync(app) &&
    existsSync(stampFile) &&
    readFileSync(stampFile, "utf8") === stamp
  ) {
    return app;
  }
  await execOk(["bun", "run", "ios:project"], { cwd: REPO });
  await execOk(
    [
      "xcodebuild",
      ...["-project", "apps/ios/Life.xcodeproj"],
      ...["-scheme", "Life", "-configuration", "Debug"],
      ...["-destination", `id=${udid}`, "-derivedDataPath", derivedData],
      "-skipPackagePluginValidation",
      "build",
      "-quiet",
    ],
    { cwd: REPO, timeout: 30 * 60_000 }
  );
  writeFileSync(stampFile, stamp);
  return app;
}

/** Boots `udid`; `-b` does nothing when it runs already, and waits out one still shutting down. */
export const boot = (udid: string) =>
  execOk(["xcrun", "simctl", "bootstatus", udid, "-b"], { timeout: 300_000 });

/** Starts booting `udid` without blocking until boot finishes. */
export const bootAsync = (udid: string) =>
  exec(["xcrun", "simctl", "boot", udid]);

/** Waits for an already-booting `udid` to finish booting. */
export const bootStatus = (udid: string) =>
  execOk(["xcrun", "simctl", "bootstatus", udid], { timeout: 300_000 });

export const install = (udid: string, app: string) =>
  execOk(["xcrun", "simctl", "install", udid, app]);

/** Starts `bundleId` (default: Life) afresh with `args`. */
export const launch = (udid: string, args: string[], bundleId = APP_ID) =>
  execOk([
    ...["xcrun", "simctl", "launch", "--terminate-running-process"],
    ...[udid, bundleId, ...args],
  ]);

/** Launches `bundleId` in front without terminating a running instance (e.g. `com.apple.Preferences`). */
export const launchForeground = (udid: string, bundleId: string) =>
  execOk(["xcrun", "simctl", "launch", udid, bundleId]);

/** Opens a deep link or URL on `udid`. */
export const openUrl = (udid: string, url: string) =>
  execOk(["xcrun", "simctl", "openurl", udid, url]);

/** Grants all privacy permissions to `bundleId` (default: Life). */
export const grantAllPrivacy = (udid: string, bundleId = APP_ID) =>
  exec(["xcrun", "simctl", "privacy", udid, "grant", "all", bundleId]);

/** Sets simulator appearance (`dark` or `light`). */
export const setAppearance = (udid: string, appearance: "dark" | "light") =>
  exec(["xcrun", "simctl", "ui", udid, "appearance", appearance]);

/** Removes leftover xcodebuild `--set testing` clones of `cloneName`. */
export async function cleanTestingClones(cloneName: string) {
  const { stdout } = await exec([
    "xcrun",
    "simctl",
    "--set",
    "testing",
    "list",
    "devices",
    "-j",
  ]);
  const parsed = JSON.parse(stdout.length > 0 ? stdout : "{}") as {
    devices?: Record<string, { name: string; udid: string }[]>;
  };
  for (const d of Object.values(parsed.devices ?? {}).flat()) {
    if (d.name.endsWith(` of ${cloneName}`)) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential shutdown before delete
      await exec(["xcrun", "simctl", "--set", "testing", "shutdown", d.udid]);
      await exec(["xcrun", "simctl", "--set", "testing", "delete", d.udid]);
    }
  }
}

/** Starts recording video from `udid` to `outPath`; caller kills the returned handle with SIGINT. */
export const recordVideo = (udid: string, outPath: string) =>
  startScriptProcess(
    ["xcrun", "simctl", "io", udid, "recordVideo", "--force", outPath],
    {}
  );

/**
 * A screenshot of one display, named by simctl (`primary`; the iPhone Duo closed shows on it): agent-device's screenshot
 * fails on a phone with two.
 */
export const screenshot = (udid: string, display: string, path: string) =>
  execOk([
    "xcrun",
    "simctl",
    "io",
    udid,
    "screenshot",
    `--display=${display}`,
    path,
  ]);

export const shutdown = (udid: string) =>
  exec(["xcrun", "simctl", "shutdown", udid]);

export const remove = (udid: string) =>
  exec(["xcrun", "simctl", "delete", udid]);
