import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";

import { clock } from "@life/server/src/core/clock";
import { exec, execOk, TimedOut } from "@life/server/src/core/proc";

import { materializeHeavyChat } from "../e2e/heavy-chat";
import {
  APP_ID,
  bootDevice,
  cleanupStaleSimulators,
  createSimulatorOn,
  destroySimulator,
  destroySimulatorSync,
  grantAllPrivacy,
  showSoftwareKeyboard,
} from "../e2e/simulator";
import {
  parseScriptArgs,
  timedStep,
  withScratchDir,
} from "../shared/script-cli";
import {
  exitForLaunchError,
  LaunchCheckFailed,
  LaunchCheckUnavailable,
  resolveLaunchRuntime,
  withUnavailableTimeouts,
  xcodeBuildFailureOf,
} from "./phone-launch-check";

// Measures main-thread work of the Life chat on a generated heavy conversation (300 cards, 200 turns,
// visuals, open drafts) during a fixed interaction script (slow scroll, fast flicks, keyboard open/close,
// streamed answer). Primary measures are load-independent hardware counters from `proc_pid_rusage`:
//   - `instructionsM`: millions of retired CPU instructions during the interaction window
//   - `mainCpuMs`: user-interactive QoS (Main Thread) CPU time in ms
//   - `totalCpuMs`: total process user+system CPU time in ms
// Runs `/usr/bin/sample -mayDie` alongside to name the slowest `Life` functions on the main thread.

const SIM_NAME_PREFIX = "life-speed-gate";
const BUILD_LIMIT = 1_200_000;
const READY_LIMIT_MS = 150_000;
const DONE_LIMIT_MS = 180_000;
const STOP_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

/** Default budget in millions of retired instructions (calibrated on 3-version benchmark: fast 131B-257B, slow 883B-1121B). */
const DEFAULT_MAX_INSTRUCTIONS_M = 400_000;

export interface FunctionCost {
  name: string;
  samples: number;
}

export interface SpeedSample {
  cyclesM: number;
  instructionsM: number;
  mainCpuMs: number;
  topLifeFunctions: FunctionCost[];
  totalCpuMs: number;
  wallMs: number;
}

interface RUsageSnapshot {
  cycles: number;
  instructions: number;
  mainCpuNs: number;
  totalCpuNs: number;
}

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const speedBuildCommand = (
  simDerived: string,
  packages: string,
  udid: string
): string[] => [
  "xcodebuild",
  "-project",
  "Life.xcodeproj",
  "-scheme",
  "Life",
  "-configuration",
  "Release",
  "-destination",
  `platform=iOS Simulator,id=${udid}`,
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
  "ENABLE_TESTABILITY=YES",
  "SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) DEBUG",
  "COMPILER_INDEX_STORE_ENABLE=NO",
  "SWIFT_TREAT_WARNINGS_AS_ERRORS=NO",
  "-quiet",
  "build-for-testing",
];

/** Finds the running Life app PID inside `udid` via `simctl spawn <udid> launchctl list`. */
const findAppPidInSimulator = async (udid: string): Promise<number | null> => {
  const r = await exec(["xcrun", "simctl", "spawn", udid, "launchctl", "list"], {
    timeout: 15_000,
  });
  if (r.code !== 0) {
    return null;
  }
  const needle = `UIKitApplication:${APP_ID}[`;
  for (const line of r.stdout.split("\n")) {
    if (!line.includes(needle)) {
      continue;
    }
    const first = line.trim().split(/\s+/u)[0] ?? "";
    const pid = Number(first);
    if (Number.isInteger(pid) && pid > 0) {
      return pid;
    }
  }
  return null;
};

/** Reads hardware instruction count and QoS CPU times for `pid` via macOS `proc_pid_rusage(RUSAGE_INFO_V4)`. */
const readProcessRUsage = async (pid: number): Promise<RUsageSnapshot> => {
  const py = `
import ctypes, json, sys
lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
class MachTimebaseInfo(ctypes.Structure):
    _fields_ = [("numer", ctypes.c_uint32), ("denom", ctypes.c_uint32)]
tb = MachTimebaseInfo()
lib.mach_timebase_info(ctypes.byref(tb))
scale = tb.numer / tb.denom
class RUsageV4(ctypes.Structure):
    _fields_ = [
        ("ri_uuid", ctypes.c_uint8 * 16),
        ("ri_user_time", ctypes.c_uint64),
        ("ri_system_time", ctypes.c_uint64),
        ("ri_pkg_idle_wkups", ctypes.c_uint64),
        ("ri_interrupt_wkups", ctypes.c_uint64),
        ("ri_pageins", ctypes.c_uint64),
        ("ri_wired_size", ctypes.c_uint64),
        ("ri_resident_size", ctypes.c_uint64),
        ("ri_phys_footprint", ctypes.c_uint64),
        ("ri_proc_start_abstime", ctypes.c_uint64),
        ("ri_proc_exit_abstime", ctypes.c_uint64),
        ("ri_child_user_time", ctypes.c_uint64),
        ("ri_child_system_time", ctypes.c_uint64),
        ("ri_child_pkg_idle_wkups", ctypes.c_uint64),
        ("ri_child_interrupt_wkups", ctypes.c_uint64),
        ("ri_child_pageins", ctypes.c_uint64),
        ("ri_child_elapsed_abstime", ctypes.c_uint64),
        ("ri_diskio_bytesread", ctypes.c_uint64),
        ("ri_diskio_byteswritten", ctypes.c_uint64),
        ("ri_cpu_time_qos_default", ctypes.c_uint64),
        ("ri_cpu_time_qos_maintenance", ctypes.c_uint64),
        ("ri_cpu_time_qos_background", ctypes.c_uint64),
        ("ri_cpu_time_qos_utility", ctypes.c_uint64),
        ("ri_cpu_time_qos_legacy", ctypes.c_uint64),
        ("ri_cpu_time_qos_user_initiated", ctypes.c_uint64),
        ("ri_cpu_time_qos_user_interactive", ctypes.c_uint64),
        ("ri_billed_system_time", ctypes.c_uint64),
        ("ri_serviced_system_time", ctypes.c_uint64),
        ("ri_logical_writes", ctypes.c_uint64),
        ("ri_lifetime_max_phys_footprint", ctypes.c_uint64),
        ("ri_instructions", ctypes.c_uint64),
        ("ri_cycles", ctypes.c_uint64),
    ]
ru = RUsageV4()
rc = lib.proc_pid_rusage(int(sys.argv[1]), 4, ctypes.byref(ru))
if rc != 0:
    sys.exit(1)
print(json.dumps({
    "instructions": int(ru.ri_instructions),
    "cycles": int(ru.ri_cycles),
    "mainCpuNs": int(ru.ri_cpu_time_qos_user_interactive * scale),
    "totalCpuNs": int((ru.ri_user_time + ru.ri_system_time) * scale),
}))
`;
  const r = await exec(["python3", "-c", py, String(pid)], { timeout: 10_000 });
  if (r.code !== 0) {
    throw new LaunchCheckUnavailable(
      `proc_pid_rusage failed for pid ${pid}: ${r.stderr.slice(-200)}`
    );
  }
  return JSON.parse(r.stdout.trim()) as RUsageSnapshot;
};

/** Parses `/usr/bin/sample` output for the heaviest `(in Life)` functions on `com.apple.main-thread`. */
const parseSampleMainThreadLifeFunctions = (
  sampleText: string
): FunctionCost[] => {
  const lines = sampleText.split("\n");
  let inMainThread = false;
  let mainIndent = -1;
  const counts = new Map<string, number>();

  for (const line of lines) {
    if (!inMainThread) {
      if (line.includes("com.apple.main-thread")) {
        inMainThread = true;
        mainIndent = line.search(/\S/u);
      }
      continue;
    }
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("Total number in stack")) {
      break;
    }
    const indent = line.search(/\S/u);
    if (indent <= mainIndent && /^[\d]+\s+Thread_/u.test(trimmed)) {
      break;
    }
    if (!trimmed.includes("(in Life)")) {
      continue;
    }
    // Line format: "<count> <symbol>  (in Life) + <offset>  [0x...]"
    const match = /^(?:[+!:| ]*)(\d+)\s+(.+?)\s+\(in Life\)/u.exec(trimmed);
    if (!match) {
      continue;
    }
    const count = Number(match[1]);
    const name = (match[2] ?? "").trim();
    if (
      !name ||
      name === "main" ||
      name.startsWith("0x") ||
      name.includes("LifeApp.main")
    ) {
      continue;
    }
    // Keep max inclusive count seen for each function in the call graph.
    const prev = counts.get(name) ?? 0;
    if (count > prev) {
      counts.set(name, count);
    }
  }

  return [...counts.entries()]
    .map(([name, samples]) => ({ name: name.slice(0, 160), samples }))
    .sort((a, b) => b.samples - a.samples)
    .slice(0, 10);
};

const runSingleSpeedSample = async ({
  fixturesDir,
  ios,
  runDir,
  scenarioPath,
  simDerived,
  udid,
}: {
  fixturesDir: string;
  ios: string;
  runDir: string;
  scenarioPath: string;
  simDerived: string;
  udid: string;
}): Promise<SpeedSample> => {
  const e2eDir = join(runDir, "e2e");
  const samplePath = join(runDir, "main-sample.txt");
  mkdirSync(e2eDir, { recursive: true });
  rmSync(samplePath, { force: true });

  const productsDir = join(simDerived, "Build/Products");
  const xctestrunName = readdirSync(productsDir).find((f) =>
    f.endsWith(".xctestrun")
  );
  if (!xctestrunName) {
    throw new LaunchCheckUnavailable(`No .xctestrun found in ${productsDir}`);
  }
  const xctestrunPath = join(productsDir, xctestrunName);

  const testProc = Bun.spawn(
    [
      "xcodebuild",
      "test-without-building",
      "-xctestrun",
      xctestrunPath,
      "-destination",
      `platform=iOS Simulator,id=${udid}`,
      "-only-testing:LifeE2E/ChatSpeedTests/testHeavyChatScrollKeyboardAndStream",
      "-parallel-testing-enabled",
      "NO",
      "-collect-test-diagnostics",
      "never",
    ],
    {
      cwd: ios,
      env: {
        ...process.env,
        TEST_RUNNER_LIFE_SPEED_DIR: e2eDir,
        TEST_RUNNER_LIFE_SPEED_FIXTURES: fixturesDir,
        TEST_RUNNER_LIFE_SPEED_SCENARIO: scenarioPath,
      },
      stderr: "pipe",
      stdout: "pipe",
    }
  );

  const testDone = testProc.exited;
  let testExited = false;
  void testDone.then(() => {
    testExited = true;
  });

  let sampleProc: ReturnType<typeof Bun.spawn> | undefined;
  try {
    // 1. Wait for ChatSpeedTests to open the heavy chat and write `speed-ready`.
    const readyFile = join(e2eDir, "speed-ready");
    const readyDeadline = performance.now() + READY_LIMIT_MS;
    while (!existsSync(readyFile)) {
      if (testExited) {
        const stderr = await new Response(testProc.stderr).text();
        const stdout = await new Response(testProc.stdout).text();
        throw new LaunchCheckFailed(
          `ChatSpeedTests exited before heavy chat became ready:\n${(stdout + "\n" + stderr).slice(-1200)}`
        );
      }
      if (performance.now() > readyDeadline) {
        testProc.kill("SIGTERM");
        await Promise.race([testDone, Bun.sleep(5000)]);
        const stderr = await new Response(testProc.stderr).text();
        const stdout = await new Response(testProc.stdout).text();
        throw new LaunchCheckUnavailable(
          `Timed out waiting ${READY_LIMIT_MS / 1000}s for heavy chat to become ready\n${(stdout + "\n" + stderr).slice(-1200)}`
        );
      }
      await Bun.sleep(100);
    }

    // 2. Find Life's PID inside the simulator and snapshot hardware counters (zero attach overhead).
    const pid = await findAppPidInSimulator(udid);
    if (pid === null) {
      throw new LaunchCheckUnavailable(
        `Could not find running Life PID in simulator ${udid}`
      );
    }

    const before = await readProcessRUsage(pid);

    // 3. Signal ChatSpeedTests to run the fixed scroll + keyboard + stream script.
    const startMs = performance.now();
    writeFileSync(join(e2eDir, "speed-go"), "go\n");

    // Take a short 3s stack sample (20 ms interval = 150 samples max) mid-scroll to name the slowest Life functions.
    const sampleTimer = setTimeout(() => {
      if (!existsSync(join(e2eDir, "speed-done")) && isProcessAlive(pid)) {
        sampleProc = Bun.spawn(
          ["/usr/bin/sample", String(pid), "3", "20", "-mayDie", "-file", samplePath],
          { stderr: "pipe", stdout: "pipe" }
        );
      }
    }, 2500);

    const doneFile = join(e2eDir, "speed-done");
    const doneDeadline = performance.now() + DONE_LIMIT_MS;
    while (!existsSync(doneFile)) {
      if (testExited) {
        clearTimeout(sampleTimer);
        const stderr = await new Response(testProc.stderr).text();
        const stdout = await new Response(testProc.stdout).text();
        throw new LaunchCheckFailed(
          `ChatSpeedTests failed during heavy chat interaction:\n${(stdout + "\n" + stderr).slice(-1200)}`
        );
      }
      if (performance.now() > doneDeadline) {
        clearTimeout(sampleTimer);
        testProc.kill("SIGTERM");
        await Promise.race([testDone, Bun.sleep(5000)]);
        const stderr = await new Response(testProc.stderr).text();
        const stdout = await new Response(testProc.stdout).text();
        throw new LaunchCheckUnavailable(
          `Timed out waiting ${DONE_LIMIT_MS / 1000}s for speed interaction script to finish\n${(stdout + "\n" + stderr).slice(-1200)}`
        );
      }
      await Bun.sleep(100);
    }
    clearTimeout(sampleTimer);
    const wallMs = Math.round(performance.now() - startMs);
    const after = await readProcessRUsage(pid);

    // 4. Wait for xcodebuild and the 3s sample (if started) to finish cleanly.
    const rc = await Promise.race([
      testDone,
      Bun.sleep(30_000).then(() => -1),
    ]);
    if (rc === -1) {
      testProc.kill("SIGTERM");
    } else if (rc !== 0) {
      const stderr = await new Response(testProc.stderr).text();
      const stdout = await new Response(testProc.stdout).text();
      throw new LaunchCheckFailed(
        `ChatSpeedTests exited with code ${rc}:\n${(stdout + "\n" + stderr).slice(-1200)}`
      );
    }

    if (sampleProc) {
      await Promise.race([sampleProc.exited, Bun.sleep(10_000)]);
    }
    const topLifeFunctions = existsSync(samplePath)
      ? parseSampleMainThreadLifeFunctions(readFileSync(samplePath, "utf8"))
      : [];

    return {
      cyclesM: Math.round(((after.cycles - before.cycles) / 1e6) * 10) / 10,
      instructionsM:
        Math.round(((after.instructions - before.instructions) / 1e6) * 10) / 10,
      mainCpuMs: Math.round(((after.mainCpuNs - before.mainCpuNs) / 1e6) * 10) / 10,
      topLifeFunctions,
      totalCpuMs:
        Math.round(((after.totalCpuNs - before.totalCpuNs) / 1e6) * 10) / 10,
      wallMs,
    };
  } finally {
    if (sampleProc && sampleProc.exitCode === null) {
      sampleProc.kill("SIGKILL");
    }
    if (!testExited) {
      testProc.kill("SIGKILL");
    }
    rmSync(samplePath, { force: true });
  }
};

export interface PhoneSpeedCheckOptions {
  derived: string;
  ios: string;
  maxInstructionsM?: number;
  packages: string;
  runs?: number;
  skipBuild?: boolean;
}

export const verifyPhoneSpeed = async ({
  derived,
  ios,
  maxInstructionsM = DEFAULT_MAX_INSTRUCTIONS_M,
  packages,
  runs = 1,
  skipBuild = false,
}: PhoneSpeedCheckOptions): Promise<SpeedSample[]> =>
  await withUnavailableTimeouts(async () => {
    const { deviceType, runtime } = await resolveLaunchRuntime();
    const simDerived = join(derived, "launch-sim");
    await mkdir(simDerived, { recursive: true });

    if (!skipBuild && !existsSync(join(ios, "Life.xcodeproj/project.pbxproj"))) {
      await timedStep("xcodegen (speed gate)", () =>
        execOk(["xcodegen", "generate", "--use-cache", "--quiet"], { cwd: ios })
      );
    }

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
      if (!skipBuild) {
        await timedStep(
          "build-for-testing Release simulator (speed gate)",
          async () => {
            const r = await exec(speedBuildCommand(simDerived, packages, udid), {
              cwd: ios,
              group: true,
              timeout: BUILD_LIMIT,
            });
            if (r.code !== 0) {
              throw new (r.timedOut ? TimedOut : Error)(
                xcodeBuildFailureOf(
                  "xcodebuild Release build-for-testing failed",
                  r.stdout,
                  r.stderr
                )
              );
            }
          }
        );
      }

      const binaryPath = join(
        simDerived,
        "Build/Products/Release-iphonesimulator/Life.app/Life"
      );
      if (!existsSync(binaryPath)) {
        throw new Error(`Expected simulator binary at ${binaryPath}`);
      }

      await timedStep("boot simulator (speed gate)", async () => {
        try {
          await bootDevice(udid);
          await grantAllPrivacy(udid);
          await showSoftwareKeyboard(udid);
        } catch (error) {
          throw new LaunchCheckUnavailable(
            `simulator boot failed: ${String(error)}`,
            { cause: error }
          );
        }
      });

      const repoRoot = resolve(ios, "../..");
      return await withScratchDir("life-speed-gate-", async (scratch) => {
        const { fixturesDir, scenarioPath } = materializeHeavyChat(
          join(repoRoot, "fixtures"),
          scratch
        );
        const samples: SpeedSample[] = [];
        for (let i = 0; i < runs; i += 1) {
          const sample = await timedStep(
            `heavy-chat speed run ${i + 1}/${runs}`,
            () =>
              runSingleSpeedSample({
                fixturesDir,
                ios,
                runDir: join(scratch, `run-${i + 1}`),
                scenarioPath,
                simDerived,
                udid,
              })
          );
          samples.push(sample);
        }

        const medianInstructionsM =
          [...samples]
            .map((s) => s.instructionsM)
            .sort((a, b) => a - b)[Math.floor(samples.length / 2)] ?? 0;

        if (maxInstructionsM > 0 && medianInstructionsM > maxInstructionsM) {
          const worst = samples.reduce((a, b) =>
            b.instructionsM > a.instructionsM ? b : a
          );
          const topLines = worst.topLifeFunctions
            .slice(0, 8)
            .map((f) => `  ${String(f.samples).padStart(5)}x  ${f.name}`)
            .join("\n");
          throw new LaunchCheckFailed(
            `Heavy chat speed check failed: ${medianInstructionsM.toFixed(0)}M instructions > ${maxInstructionsM}M budget (main CPU: ${worst.mainCpuMs.toFixed(0)} ms, wall: ${(worst.wallMs / 1000).toFixed(1)}s)\nSlowest Life functions on Main Thread:\n${topLines}`
          );
        }
        return samples;
      });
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

if (import.meta.main) {
  const { values } = parseScriptArgs(
    {
      options: {
        ios: { type: "string" },
        "max-instructions-m": { type: "string" },
        out: { type: "string" },
        packages: { type: "string" },
        runs: { type: "string" },
        "skip-build": { type: "boolean" },
      },
      usage:
        "usage: bun scripts/release/phone-speed-check.ts --out <folder> [--ios <dir>] [--packages <dir>] [--runs N] [--max-instructions-m M] [--skip-build]",
    },
    process.argv.slice(2)
  );
  const outDir = values.out ? resolve(values.out) : "";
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
  const runs = values.runs ? Number(values.runs) : 1;
  const maxInstructionsM =
    values["max-instructions-m"] !== undefined
      ? Number(values["max-instructions-m"])
      : DEFAULT_MAX_INSTRUCTIONS_M;
  try {
    const samples = await verifyPhoneSpeed({
      derived: join(outDir, "derived"),
      ios,
      maxInstructionsM,
      packages,
      runs,
      skipBuild: Boolean(values["skip-build"]),
    });
    process.stdout.write(`${JSON.stringify({ samples }, null, 2)}\n`);
  } catch (error) {
    exitForLaunchError(error);
    throw error;
  }
}
