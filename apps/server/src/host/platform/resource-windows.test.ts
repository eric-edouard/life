import { expect, test } from "bun:test";

import { WINDOWS } from "../../core/platform";
import {
  lifeProcessesOf,
  readWindowsResources,
  windowsSystemOf,
} from "./resource-windows";
import type { ProcessKernel } from "./resource-windows";

/** A made-up process list: pid, parent, program, start time. */
const kernelOf = (rows: [number, number, string, number][]) => {
  const asked: number[] = [];
  const kernel: ProcessKernel = {
    list: () => rows.map(([pid, ppid, exe]) => ({ exe, pid, ppid })),
    read: (pid, withCommandLine) => {
      const row = rows.find(([p]) => p === pid);
      if (withCommandLine) {
        asked.push(pid);
      }
      return row
        ? {
            ...(withCommandLine && { cmd: `${row[2]} of ${pid}` }),
            cpuSeconds: 1,
            privateKb: 20,
            startedAt: row[3],
            workingSetKb: 10,
          }
        : undefined;
    },
  };
  return { asked, kernel };
};

test("Life's processes are the supervisor's tree, never another program's, and only its own programs' command lines are read", () => {
  const { asked, kernel } = kernelOf([
    [1, 0, "explorer.exe", 1],
    [10, 1, "life.exe", 10], // the supervisor
    [11, 10, "life.exe", 11], // the watcher
    [12, 10, "powershell.exe", 12], // its tray
    [13, 10, "life.exe", 13],
    [14, 13, "codex.exe", 14],
    [15, 13, "llama-server.exe", 15],
    // Older than pid 13: a dead parent's pid, reused by one of Life's.
    [20, 13, "outlook.exe", 2],
    [30, 1, "chrome.exe", 30],
    [31, 30, "python.exe", 31],
  ]);
  const procs = lifeProcessesOf(kernel, 11);
  expect(procs.map((p) => p.pid).sort((a, b) => a - b)).toEqual([
    10, 11, 12, 13, 14, 15,
  ]);
  expect([...new Set(asked)].sort((a, b) => a - b)).toEqual([10, 11, 13, 15]);
  expect(procs.find((p) => p.pid === 12)).toMatchObject({
    cmd: "powershell.exe",
    privateKb: 20,
    rssKb: 10,
  });
});

test("run from a terminal, the tree starts at this process", () => {
  const { kernel } = kernelOf([
    [5, 0, "pwsh.exe", 1],
    [11, 5, "bun.exe", 11],
    [12, 5, "node.exe", 12],
  ]);
  expect(lifeProcessesOf(kernel, 11).map((p) => p.pid)).toEqual([11]);
});

test("the system's fields are what Windows says, and null where it says nothing", () => {
  const memory = new DataView(new ArrayBuffer(64));
  memory.setBigUint64(8, 8_000_000_000n, true);
  memory.setBigUint64(16, 2_000_000_000n, true);
  const system = {
    diskFreeGb: 50,
    diskTotalGb: 200,
    load: null,
    memFree: 25,
    memPressure: null,
    swapMb: null,
    thermal: null,
  };
  // AC line 0 (on battery), flag 1, 80 %.
  expect(
    windowsSystemOf({
      diskFreeBytes: 50e9,
      diskTotalBytes: 200e9,
      memory,
      power: new Uint8Array([0, 1, 80]),
    })
  ).toEqual({ ...system, battery: 80, power: "battery" });
  // A desktop: on AC, no battery (flag 128, percent unknown).
  expect(
    windowsSystemOf({
      diskFreeBytes: 50e9,
      diskTotalBytes: 200e9,
      memory,
      power: new Uint8Array([1, 128, 255]),
    })
  ).toEqual({ ...system, battery: null, power: "ac" });
  expect(
    windowsSystemOf({
      diskFreeBytes: null,
      diskTotalBytes: null,
      memory: null,
      power: null,
    })
  ).toEqual({
    ...system,
    battery: null,
    diskFreeGb: null,
    diskTotalGb: null,
    memFree: null,
    power: null,
  });
});

test.skipIf(!WINDOWS)(
  "the real kernel gives this process and its child their command lines, processor time and memory",
  async () => {
    const child = Bun.spawn(
      [process.execPath, "-e", "setInterval(()=>{}, 9)"],
      {
        stdout: "ignore",
      }
    );
    try {
      await Bun.sleep(500);
      const { procs, system } = readWindowsResources();
      const me = procs?.find((p) => p.pid === process.pid);
      const started = procs?.find((p) => p.pid === child.pid);
      expect(me?.cpu).toBeGreaterThan(0);
      expect(started?.cmd).toContain("setInterval");
      expect(started?.ppid).toBe(process.pid);
      expect(started?.rssKb).toBeGreaterThan(1000);
      expect(started?.privateKb).toBeGreaterThan(1000);
      expect(system.memFree).toBeGreaterThan(0);
      expect(system.diskFreeGb).toBeGreaterThan(0);
      expect(system.diskTotalGb).toBeGreaterThan(system.diskFreeGb ?? 0);
    } finally {
      child.kill();
      await child.exited;
    }
  }
);
