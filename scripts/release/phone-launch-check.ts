import { existsSync } from "node:fs";
import { cp, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";

import { clock } from "@life/server/src/core/clock";
import { exec, execOk, TimedOut } from "@life/server/src/core/proc";

import {
  bootDevice,
  cleanupStaleSimulators,
  createSimulatorOn,
  destroySimulator,
  destroySimulatorSync,
  findIosRuntimeAndDeviceType,
  install,
  launch,
} from "../e2e/simulator";
import {
  parseScriptArgs,
  timedStep,
  withScratchDir,
} from "../shared/script-cli";
import { checkChatSpeed } from "./phone-speed-check";

// Verifies that the optimised (Release) iPhone app opens paired on made-up data and stays open under a 1 MB
// main-thread stack (matching real iPhone hardware, unlike simulators' default 8 MB).
// Note: this builds for arm64 iOS Simulator with DEBUG compilation conditions enabled so the E2E launch arguments
// compile in, so it catches Release-optimised SwiftUI stack blowups and launch crashes, not device-only signing or
// arm64 device binary issues.

const MAIN_STACK_BYTES = 1024 * 1024;
const DEVICE_TYPE_PATTERN = "iPhone-Duo";
const SIM_NAME_PREFIX = "life-launch-gate";
const LAUNCH_FAILED_EXIT = 65;
const LAUNCH_UNAVAILABLE_EXIT = 75;
const FIRST_CALL_LIMIT_MS = 60_000;
const STAY_OPEN_MS = 9000;
const POLL_MS = 250;
const SIM_BUILD_LIMIT = 1_200_000;
const INSTALL_LIMIT = 120_000;
// The first launch on a freshly booted simulator can take over a minute, whatever the app.
const LAUNCH_CMD_LIMIT = 300_000;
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

/** The app stayed alive through the first-call bound without calling fake Life; retried once before failing. */
class LaunchNoCalls extends LaunchCheckFailed {}

/** No usable simulator runtime or device was available to run the launch check: the release waits. */
class LaunchCheckUnavailable extends Error {}

/** Exits with 65 for a commit launch failure or 75 for an unavailable simulator; leaves other errors to the caller. */
const exitForLaunchError = (error: unknown): void => {
  if (error instanceof LaunchCheckFailed) {
    process.stderr.write(`${error.message}\n`);
    process.exit(LAUNCH_FAILED_EXIT);
  }
  if (error instanceof LaunchCheckUnavailable) {
    process.stderr.write(`${error.message}\n`);
    process.exit(LAUNCH_UNAVAILABLE_EXIT);
  }
};

/** Why an xcodebuild command failed: -quiet prints compiler errors on stdout, under a stderr tail of noise. */
const xcodeBuildFailureOf = (
  label: string,
  stdout: string,
  stderr: string
): string => {
  const errors = `${stdout}\n${stderr}`
    .split("\n")
    .filter((line) => /\berror:/.test(line) && !line.includes("xcodebuild["))
    .slice(0, 10);
  return [label, ...errors, stderr.trim().slice(-400)].join("\n");
};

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
  lookup: (
    pattern: string
  ) => Promise<{ deviceType: string; runtime: string } | undefined> = (
    pattern
  ) => findIosRuntimeAndDeviceType(pattern, undefined, true)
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
      "no available iOS Simulator runtime with an iPhone device type"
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
    throw new LaunchCheckUnavailable(
      `could not read launched pid from simulator output: ${output.trim()}`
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

/**
 * Waits up to `firstCallLimitMs` for the first call to fake Life (failing at once if the process dies), then requires
 * the process to remain alive for `stayOpenMs` more. Alive past `firstCallLimitMs` with 0 calls fails the commit:
 * `bootstatus` already finished before launch, so 60 s with zero calls means the app never reached the paired screen.
 */
const waitForPairedLaunch = async ({
  callsPath,
  firstCallLimitMs = FIRST_CALL_LIMIT_MS,
  isAlive = isProcessAlive,
  pid,
  pollMs = POLL_MS,
  stayOpenMs = STAY_OPEN_MS,
}: {
  callsPath: string;
  firstCallLimitMs?: number;
  isAlive?: (pid: number) => boolean;
  pid: number;
  pollMs?: number;
  stayOpenMs?: number;
}): Promise<number> => {
  const launchedAt = performance.now();
  let firstCallAt: number | undefined;
  for (;;) {
    const elapsed = performance.now() - launchedAt;
    if (!isAlive(pid)) {
      throw new LaunchCheckFailed(
        `Life (pid ${pid}) died after ${(elapsed / 1000).toFixed(1)}s under ${MAIN_STACK_BYTES / 1024}K main-thread stack (before first call)`
      );
    }
    if ((await countCalls(callsPath)) >= 1) {
      firstCallAt = performance.now();
      break;
    }
    const remaining = firstCallLimitMs - elapsed;
    if (remaining <= 0) {
      throw new LaunchNoCalls(
        `Life (pid ${pid}) stayed alive ${(firstCallLimitMs / 1000).toFixed(1)}s under ${MAIN_STACK_BYTES / 1024}K stack but made 0 calls to fake Life`
      );
    }
    await Bun.sleep(Math.min(pollMs, remaining));
  }

  for (;;) {
    const sinceFirstCall = performance.now() - firstCallAt;
    if (!isAlive(pid)) {
      throw new LaunchCheckFailed(
        `Life (pid ${pid}) died ${(sinceFirstCall / 1000).toFixed(1)}s after its first call under ${MAIN_STACK_BYTES / 1024}K main-thread stack`
      );
    }
    const remaining = stayOpenMs - sinceFirstCall;
    if (remaining <= 0) {
      break;
    }
    await Bun.sleep(Math.min(pollMs, remaining));
  }
  return await countCalls(callsPath);
};

/** Launches `bundleId` on `udid`; retries once after a cold-boot service error, never on timeout or app death. */
const launchPairedApp = async ({
  bundleId,
  launchArgs,
  retryDelayMs = 3000,
  runLaunch = launch,
  udid,
}: {
  bundleId: string;
  launchArgs: string[];
  retryDelayMs?: number;
  runLaunch?: typeof launch;
  udid: string;
}): Promise<number> => {
  const attempt = (): Promise<string> =>
    runLaunch(udid, launchArgs, bundleId, LAUNCH_CMD_LIMIT);
  let launchOut: string;
  try {
    launchOut = await attempt();
  } catch (firstError) {
    if (firstError instanceof TimedOut) {
      throw new LaunchCheckUnavailable(
        `simulator launch timed out: ${String(firstError)}`,
        { cause: firstError }
      );
    }
    await Bun.sleep(retryDelayMs);
    try {
      launchOut = await attempt();
    } catch (error) {
      throw new LaunchCheckUnavailable(
        `simulator launch failed: ${String(error)}`,
        { cause: error }
      );
    }
  }
  return parseLaunchedPid(launchOut);
};

/**
 * Launches and verifies the paired app; if it stays alive through the first-call bound with 0 calls, relaunches once
 * before failing (a real crash fails at once with no retry).
 */
const runPairedLaunchCheck = async (opts: {
  bundleId: string;
  callsPath: string;
  launchArgs: string[];
  launchApp?: typeof launchPairedApp;
  udid: string;
  waitForLaunch?: typeof waitForPairedLaunch;
}): Promise<number> => {
  const launchApp = opts.launchApp ?? launchPairedApp;
  const waitForLaunch = opts.waitForLaunch ?? waitForPairedLaunch;
  const runOnce = async (): Promise<number> => {
    const pid = await launchApp({
      bundleId: opts.bundleId,
      launchArgs: opts.launchArgs,
      udid: opts.udid,
    });
    return await waitForLaunch({ callsPath: opts.callsPath, pid });
  };
  try {
    return await runOnce();
  } catch (error) {
    if (error instanceof LaunchNoCalls) {
      return await runOnce();
    }
    throw error;
  }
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
  "-skipPackageUpdates",
  "-onlyUsePackageVersionsFromResolvedFile",
  "ARCHS=arm64",
  "ONLY_ACTIVE_ARCH=YES",
  "DEBUG_INFORMATION_FORMAT=dwarf",
  "ENABLE_TESTABILITY=YES", // LifeE2E imports LifeUI with @testable.
  "SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) DEBUG",
  "COMPILER_INDEX_STORE_ENABLE=NO",
  "SWIFT_TREAT_WARNINGS_AS_ERRORS=NO",
  "-quiet",
  "build",
];

interface PhoneLaunchCheckOptions {
  derived: string;
  ios: string;
  packages: string;
}

/** Converts any TimedOut thrown inside the launch check into LaunchCheckUnavailable so slow infra never condemns a commit. */
const withUnavailableTimeouts = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof TimedOut) {
      throw new LaunchCheckUnavailable(error.message, { cause: error });
    }
    throw error;
  }
};

/**
 * Compiles Release for iOS Simulator (sharing `packages`), patches LC_MAIN to 1 MB, launches paired on made-up data
 * on an ephemeral iPhone Duo simulator, and requires the process to stay open and call fake Life.
 */
const verifyPhoneLaunch = async ({
  derived,
  ios,
  packages,
}: PhoneLaunchCheckOptions): Promise<number> =>
  await withUnavailableTimeouts(async () => {
    const { deviceType, runtime } = await resolveLaunchRuntime();
    const simDerived = join(derived, "launch-sim");
    await mkdir(simDerived, { recursive: true });
    if (!existsSync(join(ios, "Life.xcodeproj/project.pbxproj"))) {
      await timedStep("xcodegen (launch gate)", () =>
        execOk(["xcodegen", "generate", "--use-cache", "--quiet"], { cwd: ios })
      );
    }
    await timedStep("build Release simulator (launch gate)", async () => {
      // The build leads its own group, so a stopped release must end it: nothing else would.
      const stopped = new AbortController();
      const onStop = (signal: NodeJS.Signals): void => {
        stopped.abort();
        for (const s of STOP_SIGNALS) {
          process.off(s, onStop);
        }
        process.kill(process.pid, signal);
      };
      for (const s of STOP_SIGNALS) {
        process.on(s, onStop);
      }
      const r = await exec(simBuildCommand(simDerived, packages), {
        cwd: ios,
        group: true,
        signal: stopped.signal,
        timeout: SIM_BUILD_LIMIT,
      }).finally(() => {
        for (const s of STOP_SIGNALS) {
          process.off(s, onStop);
        }
      });
      if (r.code !== 0) {
        throw new (r.timedOut ? TimedOut : Error)(
          xcodeBuildFailureOf(
            "xcodebuild Release simulator build failed",
            r.stdout,
            r.stderr
          )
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

    let cancelled: NodeJS.Signals | undefined;
    const n = await withScratchDir("life-launch-gate-", async (scratch) => {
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

      await cleanupStaleSimulators(SIM_NAME_PREFIX, isProcessAlive);

      let udid: string;
      try {
        udid = await createSimulatorOn(
          `${SIM_NAME_PREFIX}-${process.pid}-${clock().getTime()}`,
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
      let speed: AbortController | undefined;
      const onSignal = (signal: NodeJS.Signals): void => {
        if (speed) {
          cancelled = signal;
          speed.abort();
          return;
        }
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
            await bootDevice(udid);
            await install(udid, appCopy, INSTALL_LIMIT);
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

        const calls = await timedStep(
          `paired launch (${MAIN_STACK_BYTES / 1024}K stack)`,
          () =>
            runPairedLaunchCheck({
              bundleId,
              callsPath: join(e2eDir, "calls.jsonl"),
              launchArgs,
              udid,
            })
        );
        const slowdown = await timedStep("heavy chat", () => {
          speed = new AbortController();
          return checkChatSpeed({
            stop: speed,
            build: simBuildCommand(simDerived, packages),
            bundleId,
            ios,
            scratch,
            simDerived,
            udid,
          });
        });
        if (slowdown !== undefined) {
          throw new LaunchCheckFailed(slowdown);
        }
        return calls;
      } finally {
        if (!cleanup.done) {
          cleanup.done = true;
          await destroySimulator(udid);
        }
        for (const s of STOP_SIGNALS) {
          process.off(s, onSignal);
        }
      }
    });
    if (cancelled !== undefined) {
      process.kill(process.pid, cancelled);
    }
    return n;
  });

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
    exitForLaunchError(error);
    throw error;
  }
}

export type { PhoneLaunchCheckOptions };
export {
  countCalls,
  DEVICE_TYPE_PATTERN,
  exitForLaunchError,
  FIRST_CALL_LIMIT_MS,
  LAUNCH_FAILED_EXIT,
  LAUNCH_UNAVAILABLE_EXIT,
  LaunchCheckFailed,
  LaunchCheckUnavailable,
  LaunchNoCalls,
  launchPairedApp,
  MAIN_STACK_BYTES,
  parseLaunchedPid,
  patchMainStackSize,
  resolveLaunchRuntime,
  runPairedLaunchCheck,
  SIM_NAME_PREFIX,
  simBuildCommand,
  verifyPhoneLaunch,
  waitForPairedLaunch,
  withUnavailableTimeouts,
  xcodeBuildFailureOf,
};
