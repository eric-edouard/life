import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { HOUR } from "@life/server/src/core/clock";
import { TimedOut } from "@life/server/src/core/proc";

import { staleSimulatorUdidsOf } from "../e2e/simulator";
import { withScratchDir } from "../shared/script-cli";
import { resolveOtaArchive } from "./install-phone-ota";
import { archivePhone } from "./phone-archive";
import {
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
  waitForPairedLaunch,
  withUnavailableTimeouts,
} from "./phone-launch-check";

const makeMachO = (cmds: { cmd: number; size: number; stack?: bigint }[]) => {
  const total = 32 + cmds.reduce((sum, item) => sum + item.size, 0);
  const buf = new Uint8Array(total);
  const view = new DataView(buf.buffer);
  view.setUint32(0, 0xfeed_facf, true);
  view.setUint32(16, cmds.length, true);
  let offset = 32;
  for (const item of cmds) {
    view.setUint32(offset, item.cmd, true);
    view.setUint32(offset + 4, item.size, true);
    if (item.stack !== undefined) {
      view.setBigUint64(offset + 16, item.stack, true);
    }
    offset += item.size;
  }
  return buf;
};

describe("phone launch gate", () => {
  it("builds Release for arm64 iOS Simulator with DEBUG conditions and a 1 MB stack", () => {
    const cmd = simBuildCommand("/tmp/sim-dd", "/tmp/spm");
    expect(cmd).toContain("-configuration");
    expect(cmd[cmd.indexOf("-configuration") + 1]).toBe("Release");
    expect(cmd).toContain("generic/platform=iOS Simulator");
    expect(cmd).toContain("ARCHS=arm64");
    expect(cmd).toContain("ONLY_ACTIVE_ARCH=YES");
    expect(cmd).toContain(
      "SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) DEBUG"
    );
    expect(cmd).not.toContain("CODE_SIGNING_ALLOWED=NO");
    expect(MAIN_STACK_BYTES).toBe(1024 * 1024);
  });

  it("archivePhone runs the launch gate and deletes the unverified archive if the gate fails", async () => {
    await withScratchDir("life-archive-gate-", async (dir) => {
      const archivePath = join(dir, "Life.xcarchive");
      let gateCalls = 0;
      await expect(
        archivePhone(
          {
            archivePath,
            build: "20261228.1200",
            configuration: "Release",
            derived: join(dir, "derived"),
            ios: join(dir, "ios"),
            packages: join(dir, "packages"),
          },
          {
            execArchive: async () => {
              await mkdir(archivePath, { recursive: true });
              return {
                code: 0,
                killed: null,
                stderr: "",
                stdout: "",
                timedOut: false,
              };
            },
            generateProject: () => Promise.resolve(),
            resolveLaunchRuntime: () =>
              Promise.resolve({ deviceType: "iPhone-Duo", runtime: "iOS-26" }),
            verifyPhoneLaunch: () => {
              gateCalls += 1;
              return Promise.reject(
                new LaunchCheckFailed("died under 1024K stack")
              );
            },
          }
        )
      ).rejects.toThrow(LaunchCheckFailed);
      expect(gateCalls).toBe(1);
      expect(existsSync(archivePath)).toBe(false);
    });
  });

  it("install-phone-ota maps LaunchCheckUnavailable to wait (75) and rethrows LaunchCheckFailed", async () => {
    let waited = "";
    await expect(
      resolveOtaArchive(
        () => Promise.reject(new LaunchCheckUnavailable("no simulator")),
        (message) => {
          waited = message;
          throw new Error("EXIT_75");
        }
      )
    ).rejects.toThrow("EXIT_75");
    expect(waited).toBe("no simulator");

    await expect(
      resolveOtaArchive(
        () => Promise.reject(new LaunchCheckFailed("died under 1024K stack")),
        () => {
          throw new Error("should not wait");
        }
      )
    ).rejects.toThrow(LaunchCheckFailed);
  });

  it("turns any TimedOut inside verifyPhoneLaunch into LaunchCheckUnavailable, while real compile errors still fail", async () => {
    await expect(
      withUnavailableTimeouts(() =>
        Promise.reject(new TimedOut("xcodebuild timed out"))
      )
    ).rejects.toThrow(LaunchCheckUnavailable);

    const err = await withUnavailableTimeouts(() =>
      Promise.reject(new Error("xcodebuild Release simulator build failed"))
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(LaunchCheckUnavailable);
  });

  it("patches LC_MAIN stacksize in a 64-bit Mach-O binary", () => {
    const raw = makeMachO([
      { cmd: 0x19, size: 16 },
      { cmd: 0x8000_0028, size: 24, stack: 0n },
    ]);
    const patched = patchMainStackSize(raw, MAIN_STACK_BYTES);
    const view = new DataView(patched.buffer);
    expect(view.getBigUint64(32 + 16 + 16, true)).toBe(
      BigInt(MAIN_STACK_BYTES)
    );
    expect(new DataView(raw.buffer).getBigUint64(32 + 16 + 16, true)).toBe(0n);
  });

  it("refuses non-Mach-O binaries and binaries without LC_MAIN", () => {
    expect(() =>
      patchMainStackSize(new Uint8Array(64), MAIN_STACK_BYTES)
    ).toThrow("Expected 64-bit Mach-O magic");
    const noMain = makeMachO([{ cmd: 0x19, size: 16 }]);
    expect(() => patchMainStackSize(noMain, MAIN_STACK_BYTES)).toThrow(
      "no LC_MAIN"
    );
  });

  it("parses the pid printed by simctl launch and treats malformed output as unavailable", () => {
    expect(parseLaunchedPid("com.example.life: 48123\n")).toBe(48_123);
    expect(() => parseLaunchedPid("com.example.life: nope")).toThrow(
      LaunchCheckUnavailable
    );
  });

  it("treats simctl launch timeout or repeated service error as LaunchCheckUnavailable, and retries a cold-boot race once", async () => {
    let calls = 0;
    await expect(
      launchPairedApp({
        bundleId: "com.example.life",
        launchArgs: [],
        retryDelayMs: 1,
        runLaunch: () => {
          calls += 1;
          return Promise.reject(new TimedOut("launch timed out"));
        },
        udid: "SIM-1",
      })
    ).rejects.toThrow(LaunchCheckUnavailable);
    expect(calls).toBe(1);

    await expect(
      launchPairedApp({
        bundleId: "com.example.life",
        launchArgs: [],
        retryDelayMs: 1,
        runLaunch: () =>
          Promise.reject(new Error("CoreSimulatorService connection invalid")),
        udid: "SIM-1",
      })
    ).rejects.toThrow(LaunchCheckUnavailable);

    let flaky = 0;
    expect(
      await launchPairedApp({
        bundleId: "com.example.life",
        launchArgs: [],
        retryDelayMs: 1,
        runLaunch: () => {
          flaky += 1;
          return flaky === 1
            ? Promise.reject(new Error("NSPOSIXErrorDomain code=3"))
            : Promise.resolve("com.example.life: 999\n");
        },
        udid: "SIM-1",
      })
    ).toBe(999);
  });

  it("waits out a first launch slowed by a fresh simulator, and stops one that never returns", async () => {
    const launchTaking = (ms: number) => {
      let launches = 0;
      const result = launchPairedApp({
        bundleId: "com.example.life",
        launchArgs: [],
        retryDelayMs: 1,
        runLaunch: (_udid, _args, _bundleId, timeoutMs = Infinity) => {
          launches += 1;
          return ms > timeoutMs
            ? Promise.reject(new TimedOut("launch timed out"))
            : Promise.resolve("com.example.life: 999\n");
        },
        udid: "SIM-1",
      });
      return { launches: () => launches, result };
    };

    const slow = launchTaking(70_000);
    expect(await slow.result).toBe(999);
    expect(slow.launches()).toBe(1);

    const hung = launchTaking(HOUR);
    await expect(hung.result).rejects.toThrow(LaunchCheckUnavailable);
    expect(hung.launches()).toBe(1);
  });

  it("relaunches once on alive-with-0-calls, and fails at once on a real crash without relaunching", async () => {
    let launches = 0;
    expect(
      await runPairedLaunchCheck({
        bundleId: "com.example.life",
        callsPath: "/unused",
        launchArgs: [],
        launchApp: () => {
          launches += 1;
          return Promise.resolve(100 + launches);
        },
        udid: "SIM-1",
        waitForLaunch: () =>
          launches === 1
            ? Promise.reject(new LaunchNoCalls("0 calls"))
            : Promise.resolve(5),
      })
    ).toBe(5);
    expect(launches).toBe(2);

    let crashLaunches = 0;
    await expect(
      runPairedLaunchCheck({
        bundleId: "com.example.life",
        callsPath: "/unused",
        launchArgs: [],
        launchApp: () => {
          crashLaunches += 1;
          return Promise.resolve(200);
        },
        udid: "SIM-1",
        waitForLaunch: () =>
          Promise.reject(new LaunchCheckFailed("died after 1.0s")),
      })
    ).rejects.toThrow("died after 1.0s");
    expect(crashLaunches).toBe(1);
  });

  it("passes when the first call arrives late and the app stays alive afterwards", async () => {
    await withScratchDir("life-launch-late-", async (dir) => {
      const callsPath = join(dir, "calls.jsonl");
      let checks = 0;
      const calls = await waitForPairedLaunch({
        callsPath,
        firstCallLimitMs: 300,
        isAlive: () => {
          checks += 1;
          if (checks === 3) {
            void Bun.write(callsPath, '{"tool":"read_life_conversation"}\n');
          }
          return true;
        },
        pid: 42,
        pollMs: 5,
        stayOpenMs: 25,
      });
      expect(calls).toBe(1);
    });
  });

  it("fails the commit immediately when the app dies before the first call", async () => {
    await withScratchDir("life-launch-pre-died-", async (dir) => {
      let ticks = 0;
      const err = await waitForPairedLaunch({
        callsPath: join(dir, "calls.jsonl"),
        firstCallLimitMs: 300,
        isAlive: () => {
          ticks += 1;
          return ticks < 2;
        },
        pid: 42,
        pollMs: 5,
        stayOpenMs: 25,
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LaunchCheckFailed);
      expect(err).not.toBeInstanceOf(LaunchNoCalls);
      expect(String(err)).toContain("before first call");
    });
  });

  it("fails the commit when the app dies after the first call", async () => {
    await withScratchDir("life-launch-post-died-", async (dir) => {
      const callsPath = join(dir, "calls.jsonl");
      await Bun.write(callsPath, '{"tool":"read_life_conversation"}\n');
      let ticks = 0;
      const err = await waitForPairedLaunch({
        callsPath,
        firstCallLimitMs: 200,
        isAlive: () => {
          ticks += 1;
          // Alive on first-call check, dies during the stay-open window.
          return ticks < 3;
        },
        pid: 42,
        pollMs: 5,
        stayOpenMs: 50,
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LaunchCheckFailed);
      expect(err).not.toBeInstanceOf(LaunchNoCalls);
      expect(String(err)).toContain("after its first call");
    });
  });

  it("throws LaunchNoCalls when the app stays alive through the bound with 0 calls to fake Life", async () => {
    await withScratchDir("life-launch-silent-", async (dir) => {
      await expect(
        waitForPairedLaunch({
          callsPath: join(dir, "calls.jsonl"),
          firstCallLimitMs: 25,
          isAlive: () => true,
          pid: 42,
          pollMs: 5,
          stayOpenMs: 25,
        })
      ).rejects.toThrow(LaunchNoCalls);
    });
  });

  it("deletes stale dead-PID and >2h simulators of this gate alone, keeping fresh live and unrelated simulators", () => {
    const now = 1_800_000_000_000;
    const stale = staleSimulatorUdidsOf(
      [
        { name: `${SIM_NAME_PREFIX}-1001-${now - 60_000}`, udid: "DEAD-1" },
        { name: `${SIM_NAME_PREFIX}-2002-${now - 60_000}`, udid: "LIVE-FRESH" },
        {
          name: `${SIM_NAME_PREFIX}-2002-${now - 3 * HOUR}`,
          udid: "LIVE-AGED",
        },
        { name: "e2e-1", udid: "OTHER-1" },
        { name: "iPhone 18 Pro", udid: "OTHER-2" },
        { name: `${SIM_NAME_PREFIX}-notapid-${now}`, udid: "OTHER-3" },
      ],
      SIM_NAME_PREFIX,
      (pid) => pid === 2002,
      now
    );
    expect(stale).toStrictEqual(["DEAD-1", "LIVE-AGED"]);
  });

  it("treats missing runtime or simctl failure as LaunchCheckUnavailable", async () => {
    await expect(
      resolveLaunchRuntime(() => Promise.resolve(undefined))
    ).rejects.toThrow(LaunchCheckUnavailable);
    await expect(
      resolveLaunchRuntime(() => Promise.reject(new Error("xcrun missing")))
    ).rejects.toThrow(LaunchCheckUnavailable);
    await expect(
      resolveLaunchRuntime(() =>
        Promise.resolve({
          deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-Duo",
          runtime: "com.apple.CoreSimulator.SimRuntime.iOS-26-0",
        })
      )
    ).resolves.toStrictEqual({
      deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-Duo",
      runtime: "com.apple.CoreSimulator.SimRuntime.iOS-26-0",
    });
  });
});
