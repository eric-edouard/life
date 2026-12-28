import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import { withScratchDir } from "../shared/script-cli";
import {
  LaunchCheckFailed,
  LaunchCheckUnavailable,
  MAIN_STACK_BYTES,
  parseLaunchedPid,
  patchMainStackSize,
  resolveLaunchRuntime,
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
    // Original buffer is untouched.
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

  it("parses the pid printed by simctl launch and rejects malformed output", () => {
    expect(parseLaunchedPid("com.example.life: 48123\n")).toBe(48_123);
    expect(() => parseLaunchedPid("com.example.life: nope")).toThrow(
      LaunchCheckFailed
    );
  });

  it("passes only when the app stays alive AND called fake Life", async () => {
    await withScratchDir("life-launch-test-", async (dir) => {
      const callsPath = join(dir, "calls.jsonl");
      await Bun.write(callsPath, '{"tool":"read_life_conversation"}\n');
      const calls = await waitForPairedLaunch({
        callsPath,
        isAlive: () => true,
        pid: 42,
        pollMs: 5,
        stayOpenMs: 25,
      });
      expect(calls).toBe(1);
    });
  });

  it("fails the commit when the app dies during the launch window", async () => {
    await withScratchDir("life-launch-died-", async (dir) => {
      const callsPath = join(dir, "calls.jsonl");
      await Bun.write(callsPath, '{"tool":"read_life_conversation"}\n');
      let ticks = 0;
      await expect(
        waitForPairedLaunch({
          callsPath,
          isAlive: () => {
            ticks += 1;
            return ticks < 2;
          },
          pid: 42,
          pollMs: 5,
          stayOpenMs: 50,
        })
      ).rejects.toThrow(LaunchCheckFailed);
    });
  });

  it("fails the commit when the app stays alive but makes 0 calls to fake Life", async () => {
    await withScratchDir("life-launch-silent-", async (dir) => {
      await expect(
        waitForPairedLaunch({
          callsPath: join(dir, "calls.jsonl"),
          isAlive: () => true,
          pid: 42,
          pollMs: 5,
          stayOpenMs: 25,
        })
      ).rejects.toThrow("made 0 calls to fake Life");
    });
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
