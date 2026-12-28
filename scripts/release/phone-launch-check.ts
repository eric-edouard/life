import { existsSync } from "node:fs";
import { cp, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";

import { exec, execOk, TimedOut } from "@life/server/src/core/proc";

import {
  bootSimulatorBounded,
  createSimulatorOn,
  destroySimulator,
  destroySimulatorSync,
  findIosRuntimeAndDeviceType,
  installBounded,
  launchBounded,
} from "../e2e/simulator";
import {
  parseScriptArgs,
  timedStep,
  withScratchDir,
} from "../shared/script-cli";

// Verifies that the optimised (Release) iPhone app opens paired on made-up data and stays open under a 1 MB
// main-thread stack (matching real iPhone hardware, unlike simulators' default 8 MB).
// Note: this builds for arm64 iOS Simulator with DEBUG compilation conditions enabled so the E2E launch arguments
// compile in, so it catches Release-optimised SwiftUI stack blowups and launch crashes, not device-only signing or
// arm64 device binary issues.

const MAIN_STACK_BYTES = 1024 * 1024;
const DEVICE_TYPE_PATTERN = "iPhone-Duo";
const LAUNCH_FAILED_EXIT = 65;
const LAUNCH_UNAVAILABLE_EXIT = 75;
const STAY_OPEN_MS = 9000;
const POLL_MS = 250;
const SIM_BUILD_LIMIT = 1_200_000;
const CODESIGN_LIMIT = 60_000;
const MH_MAGIC_64 = 0xfeed_facf;
const LC_MAIN = 0x8000_0028;
const MACH_HEADER_64_SIZE = 32;
const E2E_SCENARIO = "apps/ios/LifeE2E/scenarios/OP1.json";
const E2E_CLOCK = "2026-11-18T10:00:00Z";
const E2E_PAIRED = "a";
const STOP_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

/** The optimised app died at launch or never reached the paired screen: the commit's fault. */
class LaunchCheckFailed extends Error {}

/** No usable simulator runtime or device was available to run the launch check: the release waits. */
class LaunchCheckUnavailable extends Error {}

/** Patches LC_MAIN's stacksize field in a 64-bit little-endian Mach-O executable to `stackBytes`. */
const patchMainStackSize = (
  binary: Uint8Array,
  stackBytes: number
): Uint8Array => {
  if (binary.byteLength < MACH_HEADER_64_SIZE) {
    throw new Error("Mach-O binary is truncated");
  }
  const copy = new Uint8Array(binary);
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== MH_MAGIC_64) {
    throw new Error(
      `Expected 64-bit Mach-O magic 0x${MH_MAGIC_64.toString(16)}, got 0x${magic.toString(16)}`
    );
  }
  const ncmds = view.getUint32(16, true);
  let offset = MACH_HEADER_64_SIZE;
  for (let i = 0; i < ncmds; i += 1) {
    if (offset + 8 > copy.byteLength) {
      throw new Error("Mach-O load commands exceed binary size");
    }
    const cmd = view.getUint32(offset, true);
    const cmdsize = view.getUint32(offset + 4, true);
    if (cmdsize < 8 || offset + cmdsize > copy.byteLength) {
      throw new Error(`Invalid Mach-O load command size ${cmdsize}`);
    }
    if (cmd === LC_MAIN) {
      if (cmdsize < 24) {
        throw new Error(`LC_MAIN load command too small (${cmdsize})`);
      }
      view.setBigUint64(offset + 16, BigInt(stackBytes), true);
      return copy;
    }
    offset += cmdsize;
  }
  throw new Error("Mach-O binary has no LC_MAIN load command");
};

const resolveLaunchRuntime = async (
  lookup: typeof findIosRuntimeAndDeviceType = findIosRuntimeAndDeviceType
): Promise<{ deviceType: string; runtime: string }> => {
  let found: { deviceType: string; runtime: string } | undefined;
  try {
    found = await lookup(DEVICE_TYPE_PATTERN);
  } catch (error) {
    throw new LaunchCheckUnavailable(
      `could not list iOS Simulator runtimes: ${String(error)}`,
      { cause: error }
    );
  }
  if (found === undefined) {
    throw new LaunchCheckUnavailable(
      `no available iOS Simulator runtime with ${DEVICE_TYPE_PATTERN}`
    );
  }
  return found;
};

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const parseLaunchedPid = (output: string): number => {
  const token = output.trim().split(/\s+/u).at(-1) ?? "";
  const pid = Number(token);
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new LaunchCheckFailed(
      `could not read launched pid from: ${output.trim()}`
    );
  }
  return pid;
};

const countCalls = async (callsPath: string): Promise<number> => {
  const file = Bun.file(callsPath);
  if (!(await file.exists())) {
    return 0;
  }
  return (await file.text()).split("\n").filter((line) => line.trim() !== "")
    .length;
};

const waitForPairedLaunch = async ({
  callsPath,
  isAlive = isProcessAlive,
  pid,
  pollMs = POLL_MS,
  stayOpenMs = STAY_OPEN_MS,
}: {
  callsPath: string;
  isAlive?: (pid: number) => boolean;
  pid: number;
  pollMs?: number;
  stayOpenMs?: number;
}): Promise<number> => {
  const startedAt = performance.now();
  for (;;) {
    const elapsed = performance.now() - startedAt;
    if (!isAlive(pid)) {
      throw new LaunchCheckFailed(
        `Life (pid ${pid}) died after ${(elapsed / 1000).toFixed(1)}s under ${MAIN_STACK_BYTES / 1024}K main-thread stack`
      );
    }
    const remaining = stayOpenMs - elapsed;
    if (remaining <= 0) {
      break;
    }
    await Bun.sleep(Math.min(pollMs, remaining));
  }
  const calls = await countCalls(callsPath);
  if (calls < 1) {
    throw new LaunchCheckFailed(
      `Life (pid ${pid}) stayed open ${(stayOpenMs / 1000).toFixed(1)}s under ${MAIN_STACK_BYTES / 1024}K stack but made 0 calls to fake Life`
    );
  }
  return calls;
};

const simBuildCommand = (simDerived: string, packages: string): string[] => [
  "xcodebuild",
  "-project",
  "Life.xcodeproj",
  "-scheme",
  "Life",
  "-configuration",
  "Release",
  "-destination",
  "generic/platform=iOS Simulator",
  "-derivedDataPath",
  simDerived,
  "-clonedSourcePackagesDirPath",
  packages,
  "-skipPackagePluginValidation",
  "ARCHS=arm64",
  "SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) DEBUG",
  "COMPILER_INDEX_STORE_ENABLE=NO",
  "SWIFT_TREAT_WARNINGS_AS_ERRORS=NO",
  "-quiet",
  "build",
];

const simBuildFailureOf = (stdout: string, stderr: string): string => {
  const errors = `${stdout}\n${stderr}`
    .split("\n")
    .filter((line) => /\berror:/.test(line) && !line.includes("xcodebuild["))
    .slice(0, 10);
  return [
    "xcodebuild Release simulator build failed",
    ...errors,
    stderr.trim().slice(-400),
  ].join("\n");
};

interface PhoneLaunchCheckOptions {
  derived: string;
  ios: string;
  packages: string;
}

/**
 * Compiles Release for iOS Simulator (sharing `packages`), patches LC_MAIN to 1 MB, launches paired on made-up data
 * on an ephemeral iPhone Duo simulator, and requires the process to stay open and call fake Life.
 */
const verifyPhoneLaunch = async ({
  derived,
  ios,
  packages,
}: PhoneLaunchCheckOptions): Promise<number> => {
  const { deviceType, runtime } = await resolveLaunchRuntime();
  const simDerived = join(derived, "launch-sim");
  await mkdir(simDerived, { recursive: true });
  if (!existsSync(join(ios, "Life.xcodeproj/project.pbxproj"))) {
    await timedStep("xcodegen (launch gate)", () =>
      execOk(["xcodegen", "generate", "--use-cache", "--quiet"], { cwd: ios })
    );
  }
  await timedStep("build Release simulator (launch gate)", async () => {
    const r = await exec(simBuildCommand(simDerived, packages), {
      cwd: ios,
      timeout: SIM_BUILD_LIMIT,
    });
    if (r.code !== 0) {
      throw new (r.timedOut ? TimedOut : Error)(
        simBuildFailureOf(r.stdout, r.stderr)
      );
    }
  });

  const builtApp = join(
    simDerived,
    "Build/Products/Release-iphonesimulator/Life.app"
  );
  if (!existsSync(builtApp)) {
    throw new Error(`Expected simulator app at ${builtApp}`);
  }

  return await withScratchDir("life-launch-gate-", async (scratch) => {
    const appCopy = join(scratch, "Life.app");
    const e2eDir = join(scratch, "e2e");
    await cp(builtApp, appCopy, { recursive: true });
    await mkdir(e2eDir, { recursive: true });

    const binaryPath = join(appCopy, "Life");
    const patched = patchMainStackSize(
      await Bun.file(binaryPath).bytes(),
      MAIN_STACK_BYTES
    );
    await Bun.write(binaryPath, patched);
    await execOk(
      [
        "/usr/bin/codesign",
        "-f",
        "-s",
        "-",
        "--preserve-metadata=entitlements,identifier",
        appCopy,
      ],
      { timeout: CODESIGN_LIMIT }
    );
    const bundleId = (
      await execOk(
        [
          "/usr/bin/plutil",
          "-extract",
          "CFBundleIdentifier",
          "raw",
          "-o",
          "-",
          join(appCopy, "Info.plist"),
        ],
        { timeout: 15_000 }
      )
    ).trim();

    let udid: string;
    try {
      udid = await createSimulatorOn(
        `life-launch-gate-${process.pid}-${Date.now()}`,
        deviceType,
        runtime
      );
    } catch (error) {
      throw new LaunchCheckUnavailable(
        `could not create ephemeral simulator: ${String(error)}`,
        { cause: error }
      );
    }

    const cleanup = { done: false };
    const onSignal = (signal: NodeJS.Signals): void => {
      if (!cleanup.done) {
        cleanup.done = true;
        destroySimulatorSync(udid);
      }
      for (const s of STOP_SIGNALS) {
        process.off(s, onSignal);
      }
      process.kill(process.pid, signal);
    };
    for (const s of STOP_SIGNALS) {
      process.on(s, onSignal);
    }

    try {
      await timedStep("boot & install (launch gate)", async () => {
        try {
          await bootSimulatorBounded(udid);
          await installBounded(udid, appCopy);
        } catch (error) {
          throw new LaunchCheckUnavailable(
            `simulator boot or install failed: ${String(error)}`,
            { cause: error }
          );
        }
      });

      const repoRoot = resolve(ios, "../..");
      const launchArgs = [
        "-e2eScenario",
        join(repoRoot, E2E_SCENARIO),
        "-e2eFixtures",
        join(repoRoot, "fixtures"),
        "-e2eDir",
        e2eDir,
        "-e2eClock",
        E2E_CLOCK,
        "-e2ePaired",
        E2E_PAIRED,
        "-e2eReset",
        "YES",
      ];

      return await timedStep(
        `paired launch (${MAIN_STACK_BYTES / 1024}K stack)`,
        async () => {
          let launchOut: string;
          try {
            launchOut = await launchBounded(udid, launchArgs, bundleId);
          } catch (error) {
            throw new LaunchCheckFailed(
              `Life failed to launch under ${MAIN_STACK_BYTES / 1024}K main-thread stack: ${String(error)}`,
              { cause: error }
            );
          }
          const pid = parseLaunchedPid(launchOut);
          return await waitForPairedLaunch({
            callsPath: join(e2eDir, "calls.jsonl"),
            pid,
          });
        }
      );
    } finally {
      for (const s of STOP_SIGNALS) {
        process.off(s, onSignal);
      }
      if (!cleanup.done) {
        cleanup.done = true;
        await destroySimulator(udid);
      }
    }
  });
};

if (import.meta.main) {
  const { values } = parseScriptArgs(
    {
      options: {
        ios: { type: "string" },
        out: { type: "string" },
        packages: { type: "string" },
      },
      usage:
        "usage: bun scripts/release/phone-launch-check.ts --out <folder> [--ios <dir>] [--packages <dir>]",
    },
    process.argv.slice(2)
  );
  const outDir = values.out ?? "";
  if (outDir === "") {
    throw new Error("--out <folder> is required");
  }
  const ios =
    values.ios !== undefined && values.ios !== ""
      ? resolve(values.ios)
      : join(import.meta.dir, "../../apps/ios");
  const packages =
    values.packages !== undefined && values.packages !== ""
      ? resolve(values.packages)
      : join(outDir, "packages");
  try {
    const calls = await verifyPhoneLaunch({
      derived: join(outDir, "derived"),
      ios,
      packages,
    });
    process.stdout.write(
      `Launch gate passed (${MAIN_STACK_BYTES / 1024}K stack, ${calls} calls)\n`
    );
  } catch (error) {
    if (error instanceof LaunchCheckFailed) {
      process.stderr.write(`${error.message}\n`);
      process.exit(LAUNCH_FAILED_EXIT);
    }
    if (error instanceof LaunchCheckUnavailable) {
      process.stderr.write(`${error.message}\n`);
      process.exit(LAUNCH_UNAVAILABLE_EXIT);
    }
    throw error;
  }
}

export type { PhoneLaunchCheckOptions };
export {
  countCalls,
  DEVICE_TYPE_PATTERN,
  LAUNCH_FAILED_EXIT,
  LAUNCH_UNAVAILABLE_EXIT,
  LaunchCheckFailed,
  LaunchCheckUnavailable,
  MAIN_STACK_BYTES,
  parseLaunchedPid,
  patchMainStackSize,
  resolveLaunchRuntime,
  simBuildCommand,
  verifyPhoneLaunch,
  waitForPairedLaunch,
};
