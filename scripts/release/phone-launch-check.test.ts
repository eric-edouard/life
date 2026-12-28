import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import { TimedOut } from "@life/server/src/core/proc";

import { staleSimulatorUdidsOf } from "../e2e/simulator";
import { withScratchDir } from "../shared/script-cli";
import {
  LaunchCheckFailed,
  LaunchCheckUnavailable,
  launchPairedApp,
  MAIN_STACK_BYTES,
  parseLaunchedPid,
  patchMainStackSize,
  resolveLaunchRuntime,
  SIM_NAME_PREFIX,
  waitForPairedLaunch,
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
      expect(String(err)).toContain("after its first call");
    });
  });

  it("fails the commit when the app stays alive through the bound with 0 calls to fake Life", async () => {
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
      ).rejects.toThrow("made 0 calls to fake Life");
    });
  });

  it("deletes only stale life-launch-gate simulators whose owning process is gone", () => {
    const stale = staleSimulatorUdidsOf(
      [
        { name: `${SIM_NAME_PREFIX}-1001-1700000000`, udid: "DEAD-1" },
        { name: `${SIM_NAME_PREFIX}-2002-1700000001`, udid: "LIVE-1" },
        { name: "e2e-1", udid: "OTHER-1" },
        { name: "iPhone 18 Pro", udid: "OTHER-2" },
        { name: `${SIM_NAME_PREFIX}-notapid-1700000002`, udid: "OTHER-3" },
      ],
      SIM_NAME_PREFIX,
      (pid) => pid === 2002
    );
    expect(stale).toStrictEqual(["DEAD-1"]);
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
