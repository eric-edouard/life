import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { clock, HOUR } from "@life/server/src/core/clock";
import { sha256Hasher } from "@life/server/src/core/hash";
import { exec, execOk } from "@life/server/src/core/proc";
import { z } from "zod";

import project from "../../apps/ios/project.yml";
import { execSyncResult, startScriptProcess } from "../shared/script-cli";

// The one iOS simulator helper for scripts (`e2e-demo.ts`, `e2e-phone.ts`): build the Debug app, find/create a
// simulator, boot, grant privacy, set appearance, install, launch, open URLs, photograph or record, shut down.
// Every `xcrun simctl` call in non-test scripts lives here (`scripts/gates/script-helpers.test.ts`).

const REPO = join(import.meta.dir, "../..");
// The iPhone app's id, from its one place (`PHONE_BUNDLE_ID`, project.yml).
export const APP_ID: string = z
  .object({
    settings: z.object({ base: z.object({ PHONE_BUNDLE_ID: z.string() }) }),
  })
  .parse(project).settings.base.PHONE_BUNDLE_ID;

/** All trees that feed an iOS app or E2E build: iOS code, wire/E2E fixtures, and Life's bundled fonts. */
const IOS_BUILD_INPUTS = [
  "apps/ios",
  "fixtures/wire",
  "fixtures/e2e",
  "assets/fonts",
];

interface SimulatorDevice {
  deviceTypeIdentifier?: string;
  isAvailable: boolean;
  name: string;
  state: string;
  udid: string;
}

const RuntimesSchema = z.object({
  runtimes: z.array(
    z.object({
      identifier: z.string(),
      isAvailable: z.boolean().optional(),
      platform: z.string(),
      supportedDeviceTypes: z.array(
        z.object({
          identifier: z.string(),
          productFamily: z.string().optional(),
        })
      ),
    })
  ),
});

const SimulatorDeviceSchema = z.object({
  deviceTypeIdentifier: z.string().optional(),
  isAvailable: z.boolean().default(false),
  name: z.string().default(""),
  state: z.string().optional(),
  udid: z.string().optional(),
});

const DevicesSchema = z.object({
  devices: z.record(z.string(), z.array(SimulatorDeviceSchema)),
});

/**
 * Stay on the newest available iOS runtime. Only the hosted phone suite may substitute
 * another iPhone when the stock device type belongs to a different runtime.
 */
export async function createSimulator(
  name: string,
  deviceType?: string,
  run = execOk,
  allowAnyIphone = false
): Promise<string> {
  const { runtimes } = RuntimesSchema.parse(
    JSON.parse(await run(["xcrun", "simctl", "list", "runtimes", "-j"]))
  );
  const newest = runtimes.findLast(
    (r) => r.platform === "iOS" && r.isAvailable !== false
  );
  const type =
    newest?.supportedDeviceTypes.find((d) => d.identifier === deviceType) ??
    (allowAnyIphone || deviceType === undefined || deviceType === ""
      ? newest?.supportedDeviceTypes.findLast(
          (d) => d.productFamily === "iPhone"
        )
      : undefined);
  if (!(newest && type)) {
    throw new Error(`no iOS runtime with ${deviceType ?? "an iPhone"}`);
  }
  return (
    await run([
      "xcrun",
      "simctl",
      "create",
      name,
      type.identifier,
      newest.identifier,
    ])
  ).trim();
}

// A build Mac running several checkouts at once names one phone per job, so their runs never meet on the same phone.
export const PHONE_TEST_NAME = process.env.LIFE_E2E_SIMULATOR ?? "e2e-1";

async function readSimulators(run: typeof execOk): Promise<SimulatorDevice[]> {
  const { devices } = DevicesSchema.parse(
    JSON.parse(await run(["xcrun", "simctl", "list", "devices", "-j"]))
  );
  const all = Object.values(devices).flat();
  const valid: SimulatorDevice[] = [];
  for (const device of all) {
    if (
      device.state === undefined ||
      device.state === "" ||
      device.udid === undefined ||
      device.udid === ""
    ) {
      throw new Error(
        "Cannot determine simulator capacity. Check the device inventory."
      );
    }
    valid.push({
      deviceTypeIdentifier: device.deviceTypeIdentifier,
      isAvailable: device.isAvailable,
      name: device.name,
      state: device.state,
      udid: device.udid,
    });
  }
  if (valid.length === 0) {
    throw new Error(
      "Cannot determine simulator capacity. Check the device inventory."
    );
  }
  return valid;
}

/** Called inside the sim lane. Read only the stock phone's type. Cloning it would shut down an interactive session. */
export async function phoneTestSimulator(run = execOk): Promise<string> {
  const available = (await readSimulators(run)).filter((d) => d.isAvailable);
  const existing = available.find((d) => d.name === PHONE_TEST_NAME);
  if (existing) {
    if (existing.state !== "Shutdown") {
      throw new Error(
        `${PHONE_TEST_NAME} is ${existing.state}. Leave the current session alone.`
      );
    }
    return existing.udid;
  }
  const type = available.find(
    (d) => d.name === "iPhone 18 Pro"
  )?.deviceTypeIdentifier;
  const hosted = process.env.CI === "true";
  if (hosted || (type !== undefined && type !== "")) {
    return await createSimulator(PHONE_TEST_NAME, type, run, hosted);
  }
  throw new Error(
    "No iPhone 18 Pro simulator to identify the test device type"
  );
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
    if (!existsSync(full)) {
      continue;
    }
    hash.update("\0");
    hash.update(readFileSync(full));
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

const MAX_ACTIVE_SIMULATORS = 3;

/** Check again after building. Never adopt a device booted by another session. */
export async function checkSimulatorCapacity(
  udid?: string,
  run = execOk
): Promise<void> {
  if (process.env.CI === "true") {
    return;
  }
  const devices = await readSimulators(run);
  if (udid !== undefined) {
    const target = devices.find((d) => d.udid === udid);
    if (target?.isAvailable !== true || target.state !== "Shutdown") {
      throw new Error(
        `Simulator unavailable or busy (${target?.state ?? "missing"}). Leave the current session alone.`
      );
    }
  }
  const active = devices.filter((d) => d.state !== "Shutdown").length;
  if (active >= MAX_ACTIVE_SIMULATORS) {
    throw new Error(
      `Simulator boot deferred. ${active} active, limit ${MAX_ACTIVE_SIMULATORS}. Reuse your own device or wait for a free slot.`
    );
  }
  await run(["bash", join(REPO, "tools/memory-guard.sh"), "--simulator"]);
}

if (import.meta.main) {
  await checkSimulatorCapacity();
  process.stdout.write("Capacity available for one new simulator.\n");
}

/** A successful explicit boot establishes ownership before the caller can shut it down. */
export async function bootAsync(udid: string, run = execOk) {
  await checkSimulatorCapacity(udid, run);
  return await run(["xcrun", "simctl", "boot", udid]);
}

/** Demo cleanup must never shut down a device it failed to boot. */
export async function removeDemoSimulator(
  udid: string,
  ownsBoot: boolean,
  run = execOk
) {
  if (ownsBoot) {
    await run(["xcrun", "simctl", "shutdown", udid]).catch(() => undefined);
  } else {
    const device = (await readSimulators(run).catch(() => [])).find(
      (d) => d.udid === udid
    );
    if (device?.state !== "Shutdown") {
      return;
    }
  }
  await run(["xcrun", "simctl", "delete", udid]).catch(() => undefined);
}

/** The host PID for the app XCTest launched on this simulator. */
export async function readSimulatorAppPid(
  udid: string,
  bundleId: string,
  signal: AbortSignal
) {
  const list = await execOk(
    ["xcrun", "simctl", "spawn", udid, "launchctl", "list"],
    { signal, group: true, timeout: 10_000 }
  );
  const pid = list
    .split("\n")
    .find((line) => line.includes(`UIKitApplication:${bundleId}[`))
    ?.trim()
    .split(/\s+/u)[0];
  if (pid === undefined || !/^\d+$/u.test(pid)) {
    throw new Error("missing simulator app pid");
  }
  return pid;
}

/** Waits for an already-booting `udid` to finish booting. Cold CI VMs need more headroom than local Macs. */
export const bootStatus = (udid: string) =>
  execOk(["xcrun", "simctl", "bootstatus", udid], {
    timeout: process.env.CI === "true" ? 900_000 : 300_000,
  });

export const install = (udid: string, app: string, timeoutMs?: number) =>
  execOk(["xcrun", "simctl", "install", udid, app], { timeout: timeoutMs });

/** Uninstalls `bundleId` (ignoring if absent) so a second commit starts from a clean app container on the same simulator. */
export const uninstall = (udid: string, bundleId = APP_ID) =>
  exec(["xcrun", "simctl", "uninstall", udid, bundleId]);

/** Starts `bundleId` (default: Life) afresh with `args`. */
export const launch = (
  udid: string,
  args: string[],
  bundleId = APP_ID,
  timeoutMs?: number
) =>
  execOk(
    [
      ...["xcrun", "simctl", "launch", "--terminate-running-process"],
      ...[udid, bundleId, ...args],
    ],
    { timeout: timeoutMs }
  );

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

/**
 * Brings the on-screen keyboard up on `udid` alone: a simulator that has seen the Mac's keyboard keeps its own under the
 * screen. Written in the booted device, read by each app at its launch.
 */
export const showSoftwareKeyboard = (udid: string) =>
  execOk([
    ...["xcrun", "simctl", "spawn", udid, "defaults", "write"],
    ...["com.apple.keyboard.preferences", "AutomaticMinimizationEnabled"],
    ...["-bool", "false"],
  ]);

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
  const parsed = z
    .object({
      devices: z
        .record(
          z.string(),
          z.array(z.object({ name: z.string(), udid: z.string() }))
        )
        .optional(),
    })
    .parse(JSON.parse(stdout.length > 0 ? stdout : "{}"));
  for (const d of Object.values(parsed.devices ?? {}).flat()) {
    if (!d.name.endsWith(` of ${cloneName}`)) {
      continue;
    }
    await exec(["xcrun", "simctl", "--set", "testing", "shutdown", d.udid]);
    await exec(["xcrun", "simctl", "--set", "testing", "delete", d.udid]);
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

const runtimesSchema = z.object({
  runtimes: z.array(
    z.object({
      identifier: z.string(),
      isAvailable: z.boolean().optional(),
      platform: z.string(),
      supportedDeviceTypes: z.array(
        z.object({
          identifier: z.string(),
          productFamily: z.string(),
        })
      ),
    })
  ),
});

/** Returns the newest available iOS runtime and its device type matching `pattern` (or, if `fallbackToAnyIphone`, its newest iPhone). */
export async function findIosRuntimeAndDeviceType(
  pattern: string,
  run: (cmd: string[], opts?: { timeout?: number }) => Promise<string> = execOk,
  fallbackToAnyIphone = false
): Promise<{ deviceType: string; runtime: string } | undefined> {
  const { runtimes } = runtimesSchema.parse(
    JSON.parse(
      await run(["xcrun", "simctl", "list", "runtimes", "-j"], {
        timeout: 30_000,
      })
    )
  );
  const newest = runtimes.findLast(
    (r) => r.platform === "iOS" && r.isAvailable !== false
  );
  const deviceType =
    newest?.supportedDeviceTypes.find((d) => d.identifier.includes(pattern))
      ?.identifier ??
    (fallbackToAnyIphone
      ? newest?.supportedDeviceTypes.findLast(
          (d) => d.productFamily === "iPhone"
        )?.identifier
      : undefined);
  if (newest === undefined || deviceType === undefined) {
    return undefined;
  }
  return { deviceType, runtime: newest.identifier };
}

/** Creates an ephemeral simulator on a known runtime and device type, bounded by `timeoutMs`. */
export async function createSimulatorOn(
  name: string,
  deviceType: string,
  runtime: string,
  timeoutMs = 30_000
): Promise<string> {
  return (
    await execOk(["xcrun", "simctl", "create", name, deviceType, runtime], {
      timeout: timeoutMs,
    })
  ).trim();
}

/** Boots an ephemeral simulator and waits for boot completion using `bootStatus` (900 s CI, 300 s local). */
export async function bootDevice(udid: string): Promise<void> {
  await execOk(["xcrun", "simctl", "boot", udid], { timeout: 60_000 });
  await bootStatus(udid);
}

/** Shuts down and deletes an ephemeral simulator, ignoring errors so cleanup never masks the real cause. */
export async function destroySimulator(udid: string): Promise<void> {
  await exec(["xcrun", "simctl", "shutdown", udid], { timeout: 15_000 }).catch(
    (): undefined => undefined
  );
  await exec(["xcrun", "simctl", "delete", udid], { timeout: 15_000 }).catch(
    (): undefined => undefined
  );
}

/** Synchronous shutdown and delete for signal handlers so an interrupted run leaves nothing booted. */
export function destroySimulatorSync(udid: string): void {
  execSyncResult(["xcrun", "simctl", "shutdown", udid], { timeout: 15_000 });
  execSyncResult(["xcrun", "simctl", "delete", udid], { timeout: 15_000 });
}

const STALE_SIM_MAX_AGE_MS: number = 2 * HOUR;

/** Returns UDIDs of simulators named `<prefix>-<pid>-<ts>` whose owning process is gone or older than `maxAgeMs`. */
export function staleSimulatorUdidsOf(
  devices: Pick<SimulatorDevice, "name" | "udid">[],
  prefix: string,
  isAlive: (pid: number) => boolean,
  nowMs: number = clock().getTime(),
  maxAgeMs: number = STALE_SIM_MAX_AGE_MS
): string[] {
  const escaped = prefix.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const pattern = new RegExp(`^${escaped}-(?<pid>\\d+)-(?<ts>\\d+)$`, "u");
  return devices.flatMap((device) => {
    const groups = pattern.exec(device.name)?.groups;
    const pid = Number(groups?.pid ?? "");
    const createdAt = Number(groups?.ts ?? "");
    if (!(Number.isInteger(pid) && pid > 0 && Number.isFinite(createdAt))) {
      return [];
    }
    return !isAlive(pid) || nowMs - createdAt >= maxAgeMs ? [device.udid] : [];
  });
}

/** Deletes leftover `<prefix>-<pid>-*` simulators whose owning process is gone, leaving every other simulator alone. */
export async function cleanupStaleSimulators(
  prefix: string,
  isAlive: (pid: number) => boolean
): Promise<void> {
  const devices = await readSimulators(execOk).catch(
    (): SimulatorDevice[] => []
  );
  for (const udid of staleSimulatorUdidsOf(devices, prefix, isAlive)) {
    await destroySimulator(udid);
  }
}

/** Returns the newest iOS runtime's device type identifier matching `pattern` (e.g. `iPhone-18-Pro`, `iPhone-Duo`). */
export async function findDeviceType(
  pattern: string,
  run = execOk
): Promise<string | undefined> {
  return (await findIosRuntimeAndDeviceType(pattern, run))?.deviceType;
}

/** Pins the status bar clock, signal bars and battery so repeated screenshots match pixel for pixel. */
export const overrideStatusBar = (udid: string, run = execOk) =>
  run([
    "xcrun",
    "simctl",
    "status_bar",
    udid,
    "override",
    "--time",
    "9:41",
    "--dataNetwork",
    "wifi",
    "--wifiMode",
    "active",
    "--wifiBars",
    "3",
    "--cellularMode",
    "active",
    "--cellularBars",
    "4",
    "--operatorName",
    "",
    "--batteryState",
    "charged",
    "--batteryLevel",
    "100",
  ]);

/** Clears status bar overrides set by `overrideStatusBar`. */
export const clearStatusBar = (udid: string, run = exec) =>
  run(["xcrun", "simctl", "status_bar", udid, "clear"]);
