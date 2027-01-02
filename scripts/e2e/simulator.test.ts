import { afterEach, beforeEach, describe, expect, test as it } from "bun:test";

import { execOk } from "@life/server/src/core/proc";

import { memoryShims } from "../gates/heavy-job-fixture";
import { testWorkspace } from "../shared/test-workspace";
import {
  bootAsync,
  checkSimulatorCapacity,
  phoneTestSimulator,
  removeDemoSimulator,
} from "./simulator";

const interactive = {
  deviceTypeIdentifier: "test-phone-type",
  isAvailable: true,
  name: "iPhone 18 Pro",
  state: "Booted",
  udid: "interactive",
};

function fixture(state?: string): {
  commands: string[][];
  run: (cmd: string[]) => Promise<string>;
} {
  const commands: string[][] = [];
  const devices = [interactive];
  if (state !== undefined && state !== "") {
    devices.push({ ...interactive, name: "e2e-1", state, udid: "reserved" });
  }
  const run = (cmd: string[]): Promise<string> => {
    commands.push(cmd.slice(2));
    const runtime = {
      identifier: "runtime",
      platform: "iOS",
      supportedDeviceTypes: [{ identifier: "test-phone-type" }],
    };
    return Promise.resolve(
      cmd[2] === "create"
        ? "new-runner\n"
        : JSON.stringify({
            devices: { runtime: devices },
            runtimes: [runtime],
          })
    );
  };
  return { commands, run };
}

describe("phone test simulator isolation", () => {
  it("first phone run creates an empty runner without cloning or shutting down an interactive phone", async () => {
    const { commands, run } = fixture();
    expect(await phoneTestSimulator(run)).toBe("new-runner");
    expect(commands).toStrictEqual([
      ["list", "devices", "-j"],
      ["list", "runtimes", "-j"],
      ["create", "e2e-1", "test-phone-type", "runtime"],
    ]);
  });

  it("a job given its own phone never takes the shared one", async () => {
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `import { PHONE_TEST_NAME } from "${import.meta.dir}/simulator"; process.stdout.write(PHONE_TEST_NAME);`,
      ],
      { env: { ...process.env, LIFE_E2E_SIMULATOR: "e2e-slot-2" } }
    );
    expect(await new Response(child.stdout).text()).toBe("e2e-slot-2");
  });

  it("reuse only a shut down runner and leave a busy phone alone", async () => {
    const idle = fixture("Shutdown");
    expect(await phoneTestSimulator(idle.run)).toBe("reserved");
    expect(idle.commands).toStrictEqual([["list", "devices", "-j"]]);
  });
  it.each(["Booted", "Booting", "Shutting Down"])(
    "leaves a %s phone alone",
    async (state) => {
      const busy = fixture(state);
      await expect(phoneTestSimulator(busy.run)).rejects.toThrow(state);
      expect(busy.commands).toStrictEqual([["list", "devices", "-j"]]);
    }
  );

  it.each(["absent", "on a different runtime"])(
    "uses a supported iPhone only on CI when the stock iPhone 18 Pro is %s",
    async (stock) => {
      const prevCi = process.env.CI;
      const commands: string[][] = [];
      const run = (cmd: string[]): Promise<string> => {
        commands.push(cmd.slice(2));
        if (cmd[2] === "create") {
          return Promise.resolve("ci-runner\n");
        }
        return Promise.resolve(
          JSON.stringify({
            devices: {
              "ios-25": stock === "absent" ? [] : [interactive],
              "ios-26": [
                {
                  deviceTypeIdentifier: "iphone-17-type",
                  isAvailable: true,
                  name: "iPhone 17",
                  state: "Shutdown",
                  udid: "stock-17",
                },
              ],
            },
            runtimes: [
              {
                identifier: "ios-25",
                platform: "iOS",
                supportedDeviceTypes: [
                  { identifier: "iphone-16-type", productFamily: "iPhone" },
                  { identifier: "test-phone-type", productFamily: "iPhone" },
                ],
              },
              {
                identifier: "ios-26",
                platform: "iOS",
                supportedDeviceTypes: [
                  { identifier: "iphone-se-type", productFamily: "iPhone" },
                  { identifier: "iphone-17-pro-type", productFamily: "iPhone" },
                  { identifier: "ipad-type", productFamily: "iPad" },
                ],
              },
              {
                identifier: "ios-27",
                isAvailable: false,
                platform: "iOS",
                supportedDeviceTypes: [
                  { identifier: "test-phone-type", productFamily: "iPhone" },
                ],
              },
            ],
          })
        );
      };
      try {
        process.env.CI = "false";
        await expect(phoneTestSimulator(run)).rejects.toThrow(
          stock === "absent"
            ? "iPhone 18 Pro"
            : "no iOS runtime with test-phone-type"
        );
        expect(commands.every(([action]) => action === "list")).toBe(true);
        commands.length = 0;

        process.env.CI = "true";
        expect(await phoneTestSimulator(run)).toBe("ci-runner");
        expect(commands).toStrictEqual([
          ["list", "devices", "-j"],
          ["list", "runtimes", "-j"],
          ["create", "e2e-1", "iphone-17-pro-type", "ios-26"],
        ]);
      } finally {
        if (prevCi === undefined) {
          delete process.env.CI;
        } else {
          process.env.CI = prevCi;
        }
      }
    }
  );
});

describe("simulator pressure", () => {
  let savedCi: string | undefined;
  beforeEach(() => {
    savedCi = process.env.CI;
    delete process.env.CI;
  });
  afterEach(() => {
    if (savedCi === undefined) {
      delete process.env.CI;
    } else {
      process.env.CI = savedCi;
    }
  });
  const capacity = (states: string[], free = 10, swap = 20_000) => {
    const commands: string[] = [];
    const devices = states.map((state, i) => ({
      ...interactive,
      state,
      udid: String(i),
    }));
    const run = async (args: string[]): Promise<string> => {
      if (args[0] === "bash") {
        commands.push("guard");
        using state = testWorkspace();
        memoryShims(state.path, free, swap);
        return await execOk(args, {
          env: {
            ...process.env,
            PATH: `${state.path}/bin:${process.env.PATH ?? ""}`,
          },
        });
      }
      commands.push(args[2] ?? "");
      return JSON.stringify({ devices: { runtime: devices } });
    };
    return { commands, run };
  };

  it("allows the third device at both memory boundaries", async () => {
    const { commands, run } = capacity(["Shutdown", "Booted", "Booting"]);
    await bootAsync("0", run);
    expect(commands).toStrictEqual(["list", "guard", "boot"]);
  });
  it("defers a fourth boot including a device still starting", async () => {
    const { commands, run } = capacity([
      "Shutdown",
      "Booted",
      "Booted",
      "Booting",
    ]);
    await expect(bootAsync("0", run)).rejects.toThrow("limit 3");
    await expect(checkSimulatorCapacity(undefined, run)).rejects.toThrow(
      "limit 3"
    );
    expect(commands).toStrictEqual(["list", "list"]);
  });
  it.each([
    [9, 0],
    [60, 20_001],
  ])("refuses pressure at %i%% free and %i MB swap", async (free, swap) => {
    const { commands, run } = capacity(["Shutdown"], free, swap);
    await expect(bootAsync("0", run)).rejects.toThrow(
      "Simulator boot deferred"
    );
    expect(commands).toStrictEqual(["list", "guard"]);
  });
  it("cleans up an owned device even at capacity", async () => {
    const { run, commands } = capacity(["Booted", "Booted", "Booting"]);
    await removeDemoSimulator("0", true, run);
    expect(commands).toStrictEqual(["shutdown", "delete"]);
  });
  it("does not adopt or shut down a runner that became busy during the build", async () => {
    const { run, commands } = capacity(["Booted"]);
    await expect(bootAsync("0", run)).rejects.toThrow("busy");
    await removeDemoSimulator("0", false, run);
    await expect(bootAsync("missing", run)).rejects.toThrow("missing");
    await expect(bootAsync("0", () => Promise.resolve("{}"))).rejects.toThrow();
    expect(commands).toStrictEqual(["list", "list", "list"]);
  });
  it("skips capacity and memory-guard checks on CI", async () => {
    process.env.CI = "true";
    const { run, commands } = capacity(
      ["Booted", "Booted", "Booted"],
      1,
      99_999
    );
    await checkSimulatorCapacity("0", run);
    await bootAsync("0", run);
    expect(commands).toStrictEqual(["boot"]);
  });
});
