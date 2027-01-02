import { describe, expect, it, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";

import { untilAnswers } from "@life/server/src/core/proc";

import { testWorkspace } from "../shared/test-workspace";
import {
  PS_COMMAND,
  parseProcessTable,
  startStep,
  TIMED_OUT,
} from "./run-step";

const STUCK_WORKER = /(\d+) [\d.]+% CPU running .*stuck\.test\.ts/;

/** Whether `pid` is gone. */
const isGone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

/** Waits until `pid` is gone, at most 10 s: a killed process ends at once, but a loaded Mac reaps it late. */
const untilGone = (pid: number) =>
  untilAnswers(
    () => Promise.resolve(isGone(pid) || undefined),
    `${pid} ending`,
    10_000,
    50
  );

// Fire the watchdog only after fixture readiness, output draining and child exec when required; a broken fixture has a deadline.
const LIMIT = 8000;
const SHORT_LIMIT_MS = 50;
async function runToLimit(
  cmd: string[],
  dir: string,
  limitMs = LIMIT,
  readyWhen: { output?: string; process?: string } = {}
) {
  let ready: ReturnType<typeof setInterval> | undefined;
  try {
    const result = await startStep(
      cmd,
      limitMs,
      dir,
      (fire, ms) => {
        let isPending = true;
        const trigger = () => {
          if (isPending) {
            isPending = false;
            clearTimeout(timer);
            clearInterval(ready);
            fire();
          }
        };
        const timer = setTimeout(trigger, ms);
        ready = setInterval(() => {
          if (
            existsSync(join(dir, "ready")) &&
            readFileSync(join(dir, "step.log"), "utf8").includes(
              readyWhen.output ?? ""
            ) &&
            (readyWhen.process === undefined ||
              basename(
                Bun.spawnSync([
                  "ps",
                  "-p",
                  readFileSync(join(dir, "ready"), "utf8").trim(),
                  "-o",
                  "comm=",
                ])
                  .stdout.toString()
                  .trim()
              ) === readyWhen.process)
          ) {
            trigger();
          }
        }, 10);
        return timer;
      },
      undefined,
      join(dir, "step.log")
    ).result;
    expect(await Bun.file(join(dir, "step.log")).text()).toContain("stuck:");
    return result;
  } finally {
    clearInterval(ready);
  }
}

test("a step past its limit is killed and the stuck test file is named, not the one before it", async () => {
  using dir = testWorkspace();
  const first = join(dir.path, "first.test.ts");
  const stuck = join(dir.path, "stuck.test.ts");
  // The first file leaves a mark: Bun hides passing tests' names when an agent runs it (CLAUDECODE).
  writeFileSync(
    first,
    `import { test } from "bun:test";
import { writeFileSync } from "node:fs";
test("passes", () => writeFileSync(${JSON.stringify(join(dir.path, "first-ran"))}, ""));`
  );
  writeFileSync(
    stuck,
    `import { test } from "bun:test";
import { writeFileSync } from "node:fs";
test("blocks", () => {
  writeFileSync(${JSON.stringify(join(dir.path, "ready"))}, "");
  while (true) {}
});`
  );
  const { code, output } = await runToLimit(
    [
      process.execPath,
      "test",
      "--isolate",
      "--preload",
      join(import.meta.dir, "note-test-file.ts"),
      first,
      stuck,
    ],
    dir.path
  );
  expect(code).toBe(TIMED_OUT);
  expect(output).toContain(`stuck: killed after ${LIMIT / 1000} s`);
  expect(await Bun.file(join(dir.path, "first-ran")).exists()).toBe(true);
  const worker = STUCK_WORKER.exec(output);
  expect(worker).not.toBeNull();
  expect(await untilGone(Number(worker?.[1]))).toBe(true);
}, 30_000);

test("a step that ends in time gives its exit code and output", async () => {
  const { result } = startStep(
    ["sh", "-c", "echo out; echo err >&2; exit 2"],
    20_000,
    tmpdir()
  );
  expect(await result).toEqual({ code: 2, output: "out\nerr\n" });
});

test("a process a step leaves behind, holding its output open, is killed at the limit", async () => {
  using dir = testWorkspace();
  const { code, output } = await runToLimit(
    [
      "sh",
      "-c",
      'sleep 60 & echo left; echo $! > "$1"',
      "sh",
      join(dir.path, "ready"),
    ],
    dir.path,
    LIMIT,
    { output: "left", process: "sleep" }
  );
  expect(code).toBe(TIMED_OUT);
  expect(output).toContain("left");
  expect(output).toContain(": sleep");
  expect(output).not.toContain("sleep 60");
});

test("a process in a group of its own dies with the step", async () => {
  using dir = testWorkspace();
  const { output } = await runToLimit(
    [
      process.execPath,
      "-e",
      `import { renameSync } from "node:fs";
const child = Bun.spawn(["sleep", "60"], { detached: true });
const dir = process.env.LIFE_CHECK_TEST_FILES;
await Bun.write(dir + "/pid", String(child.pid));
renameSync(dir + "/pid", dir + "/ready");
await child.exited;`,
    ],
    dir.path
  );
  expect(
    await untilGone(Number(await Bun.file(join(dir.path, "ready")).text()))
  ).toBe(true);
  expect(output).not.toContain("sleep 60");
}, 20_000);

const EMPTY_RESOURCE_USAGE: Bun.ResourceUsage = {
  contextSwitches: { involuntary: 0, voluntary: 0 },
  cpuTime: { system: 0n, total: 0n, user: 0n },
  maxRSS: 0,
  messages: { received: 0, sent: 0 },
  ops: { in: 0, out: 0 },
  shmSize: 0,
  signalCount: 0,
  swapCount: 0,
};

const fakeSyncSubprocess = (
  stdout: Buffer
): ReturnType<typeof Bun.spawnSync> => ({
  exitCode: 0,
  pid: 0,
  resourceUsage: EMPTY_RESOURCE_USAGE,
  stderr: Buffer.alloc(0),
  stdout,
  success: true,
});

const fakeSubprocess = (opts: {
  exited: Promise<number>;
  getExitCode?: () => number | null;
  pid: number;
  stdout?: ReadableStream<Uint8Array<ArrayBuffer>>;
}): ReturnType<typeof Bun.spawn> => {
  const stdout = opts.stdout ?? new Blob([]).stream();
  return {
    [Symbol.asyncDispose]: () => Promise.resolve(),
    disconnect: () => undefined,
    get exitCode(): number | null {
      return opts.getExitCode ? opts.getExitCode() : null;
    },
    exited: opts.exited,
    kill: () => undefined,
    killed: false,
    pid: opts.pid,
    readable: stdout,
    ref: () => undefined,
    resourceUsage: () => undefined,
    send: () => undefined,
    signalCode: null,
    stderr: new Blob([]).stream(),
    stdin: undefined,
    stdio: [null, null, null],
    stdout,
    terminal: undefined,
    unref: () => undefined,
  };
};

const isSubprocessLike = (
  v: unknown
): v is { exited: Promise<number>; pid: number } =>
  typeof v === "object" &&
  v !== null &&
  "pid" in v &&
  typeof v.pid === "number" &&
  "exited" in v &&
  v.exited instanceof Promise;

const spawnedStepOf = (
  spawn: ReturnType<typeof spyOn<typeof Bun, "spawn">>
): { exited: Promise<number>; pid: number } => {
  const value: unknown = spawn.mock.results[0]?.value;
  if (!isSubprocessLike(value)) {
    throw new TypeError("expected spawned subprocess");
  }
  return value;
};

test("a worker that never signals readiness is killed at the fallback deadline", async () => {
  using dir = testWorkspace();
  const spawn = spyOn(Bun, "spawn");
  try {
    expect(
      (await runToLimit(["sleep", "60"], dir.path, SHORT_LIMIT_MS)).code
    ).toBe(TIMED_OUT);
    const step = spawnedStepOf(spawn);
    expect(await untilGone(step.pid)).toBe(true);
  } finally {
    spawn.mockRestore();
  }
}, 15_000);

test("without `ps` a step past its limit is still killed", async () => {
  const ps = spyOn(Bun, "spawnSync").mockImplementation(() => {
    throw new Error("EPERM");
  });
  const spawn = spyOn(Bun, "spawn");
  try {
    const { result } = startStep(["sleep", "60"], SHORT_LIMIT_MS, tmpdir());
    expect((await result).code).toBe(TIMED_OUT);
    const step = spawnedStepOf(spawn);
    await step.exited;
    expect(() => process.kill(step.pid, 0)).toThrow();
  } finally {
    ps.mockRestore();
    spawn.mockRestore();
  }
});

test("a step that ended is not signalled again", async () => {
  const { kill, result } = startStep(["true"], 5000, tmpdir());
  await result;
  const signal = spyOn(process, "kill");
  expect(kill()).toEqual([]);
  expect(signal).not.toHaveBeenCalled();
  signal.mockRestore();
});

test("a live test worker stalled on one file is killed early before the step limit", async () => {
  using dir = testWorkspace();
  const stuck = join(dir.path, "stuck.test.ts");
  writeFileSync(
    stuck,
    `import { test } from "bun:test";
test("spins", () => {
  while (true) {}
});`
  );
  const { code, output } = await startStep(
    [
      process.execPath,
      "test",
      "--isolate",
      "--preload",
      join(import.meta.dir, "note-test-file.ts"),
      stuck,
    ],
    60_000,
    dir.path,
    undefined,
    { maxMs: SHORT_LIMIT_MS, pollMs: 10 }
  ).result;
  expect(code).toBe(TIMED_OUT);
  expect(output).toContain("stalled");
  expect(output).toContain("stuck.test.ts");
  const worker = STUCK_WORKER.exec(output);
  expect(worker).not.toBeNull();
  expect(await untilGone(Number(worker?.[1]))).toBe(true);
}, 15_000);

test("check-streams-step-output-before-exit", async () => {
  using dir = testWorkspace();
  const log = join(dir.path, "step.log");
  const exited = Promise.withResolvers<number>();
  const logged = Promise.withResolvers<void>();
  const append = fs.appendFileSync;
  const writes = spyOn(fs, "appendFileSync").mockImplementation((...args) => {
    append(...args);
    logged.resolve();
  });
  const spawned = spyOn(Bun, "spawn").mockReturnValue(
    fakeSubprocess({
      exited: exited.promise,
      pid: 999_999,
      stdout: new Blob(["live output\n"]).stream(),
    })
  );
  try {
    const { result } = startStep(
      ["synthetic"],
      1000,
      dir.path,
      () => undefined,
      undefined,
      log
    );
    await logged.promise;
    expect(await Bun.file(log).text()).toBe("live output\n");
    // Exit is still pending when its output is already visible.
    exited.resolve(0);
    expect((await result).code).toBe(0);
  } finally {
    exited.resolve(0);
    spawned.mockRestore();
    writes.mockRestore();
  }
});

const isPsCommand = (cmd: unknown): boolean =>
  Array.isArray(cmd) &&
  cmd.length === PS_COMMAND.length &&
  cmd.every((part, index) => part === PS_COMMAND[index]);

const SYNTHETIC_LEADER_PID = 699;
const SYNTHETIC_WORKER_PID = 700;
const SYNTHETIC_ORPHAN_PID = 702;
const SYNTHETIC_STEP_LIMIT_MS = 600_000;
const SYNTHETIC_STALL_MS = 1000;
const SYNTHETIC_POLL_T1_MS = 2000;
const SYNTHETIC_POLL_T2_MS = 2500;
const SYNTHETIC_POLL_T3_MS = 3500;
const SYNTHETIC_RECYCLE_MS = 500;
const SYNTHETIC_LONG_STALL_MS = 60_000;
const PS_TIMEOUT_MS = 5000;

interface SyntheticPsHarness {
  exited: PromiseWithResolvers<number>;
  ps: ReturnType<typeof spyOn<typeof Bun, "spawnSync">>;
  restore: () => void;
  signal: ReturnType<typeof spyOn<typeof process, "kill">>;
  state: {
    exitCode: number | null;
    now: number;
    poll: () => undefined;
    sample: string;
  };
}

const createSyntheticPsHarness = (
  initialSample: string
): SyntheticPsHarness => {
  const exited = Promise.withResolvers<number>();
  const state: SyntheticPsHarness["state"] = {
    exitCode: null,
    now: 0,
    poll: (): undefined => undefined,
    sample: initialSample,
  };
  const fakeProc = fakeSubprocess({
    exited: exited.promise,
    getExitCode: () => state.exitCode,
    pid: SYNTHETIC_LEADER_PID,
  });
  const clock = spyOn(Date, "now").mockImplementation(() => state.now);
  const ps = spyOn(Bun, "spawnSync").mockImplementation((cmd) =>
    fakeSyncSubprocess(Buffer.from(isPsCommand(cmd) ? state.sample : ""))
  );
  const signal = spyOn(process, "kill").mockReturnValue(true);
  const isVoidCallback = (v: unknown): v is () => void =>
    typeof v === "function";
  const stoppedTimer = setTimeout(() => undefined, 0);
  clearTimeout(stoppedTimer);
  const interval = spyOn(globalThis, "setInterval").mockReturnValue(
    stoppedTimer
  );
  state.poll = (): undefined => {
    const tick: unknown = interval.mock.calls[0]?.[0];
    if (isVoidCallback(tick)) {
      tick();
    }
    return undefined;
  };
  const spawned = spyOn(Bun, "spawn").mockReturnValue(fakeProc);
  const restore = (): void => {
    exited.resolve(0);
    spawned.mockRestore();
    interval.mockRestore();
    signal.mockRestore();
    ps.mockRestore();
    clock.mockRestore();
  };
  return { exited, ps, restore, signal, state };
};

const STALL_TICK_TIMES = [
  0,
  SYNTHETIC_POLL_T1_MS,
  SYNTHETIC_POLL_T2_MS,
  SYNTHETIC_POLL_T3_MS,
] as const;

const runScriptedStallTicks = (
  harness: SyntheticPsHarness,
  snapshots: readonly [string, string, string, string]
): number => {
  let earlySignals = 0;
  for (const [index, time] of STALL_TICK_TIMES.entries()) {
    harness.state.now = time;
    harness.state.sample = snapshots[index] ?? "";
    harness.state.poll();
    if (index < STALL_TICK_TIMES.length - 1) {
      earlySignals += harness.signal.mock.calls.length;
    }
  }
  return earlySignals;
};

const runStallScenario = async (
  workerFile: string,
  snapshots: readonly [string, string, string, string]
): Promise<{
  earlySignals: number;
  end: { code: number; output: string };
  psCalls: unknown[][];
  targets: number[];
}> => {
  using dir = testWorkspace();
  await Bun.write(join(dir.path, String(SYNTHETIC_WORKER_PID)), workerFile);
  const harness = createSyntheticPsHarness(snapshots[0]);
  try {
    const { result } = startStep(
      ["synthetic"],
      SYNTHETIC_STEP_LIMIT_MS,
      dir.path,
      () => undefined,
      { maxMs: SYNTHETIC_STALL_MS }
    );
    const earlySignals = runScriptedStallTicks(harness, snapshots);
    const targets = harness.signal.mock.calls.map(([pid]) => pid);
    const end = await result;
    return { earlySignals, end, psCalls: harness.ps.mock.calls, targets };
  } finally {
    harness.restore();
  }
};

const BSD_STALL_SNAPSHOTS: readonly [string, string, string, string] = [
  "699 1 699 0.0 00:00:00 bun\n700 699 700 0.0 0:00.00 bun\n701 700 701 0.0 0:00.00 bun\n704 700 704 0.0 0:01.00 bun\n702 701 702 30.0 1-00:00:00.40 bun\n".replaceAll(
    " bun",
    " Sat Dec 12 10:00:00 2026 bun"
  ),
  "699 1 699 1.0 00:00:10 bun\n700 699 700 0.0 0:00.00 bun\n702 1 702 30.0 1-00:00:00.80 bun\n704 700 704 0.0 0:01.00 bun\n".replaceAll(
    " bun",
    " Sat Dec 12 10:00:00 2026 bun"
  ),
  "699 1 699 1.0 00:00:20 bun\n700 699 700 0.0 0:00.00 bun\n702 1 702 30.0 1-00:00:00.80 bun\n703 700 703 0.0 0:00.10 bun\n799 1 799 0.0 0:00.00 bun\n".replaceAll(
    " bun",
    " Sat Dec 12 10:00:00 2026 bun"
  ),
  "699 1 699 1.0 00:00:20 Sat Dec 12 10:00:00 2026 bun\n700 699 700 100.0 0:30.00 Sat Dec 12 10:00:00 2026 bun\n702 1 702 30.0 1-00:00:00.80 Sat Dec 12 10:00:00 2026 bun\n703 1 703 0.0 0:10.10 Sat Dec 12 10:00:01 2026 other\n799 1 799 0.0 0:00.00 Sat Dec 12 10:00:00 2026 bun\n",
];

// Scripted ps ticks keep this regression independent of OS scheduling and CPU time rounding.
test("stall-counts-descendant-cpu: orphan progress survives the window; an idle whole tree is killed", async () => {
  const { earlySignals, end, psCalls, targets } = await runStallScenario(
    "busy-worker.test.ts",
    BSD_STALL_SNAPSHOTS
  );
  expect(earlySignals).toBe(0);
  expect(targets.join(",")).toBe("-699,699,700,702");
  expect(end.code).toBe(TIMED_OUT);
  expect(end.output).toContain(
    "worker 700 stalled 1 s running busy-worker.test.ts"
  );
  expect(psCalls[0]?.[0]).toStrictEqual([...PS_COMMAND]);
  expect(psCalls[0]?.[1]).toMatchObject({
    env: { LC_ALL: "C" },
    timeout: PS_TIMEOUT_MS,
  });
});

test("stall-without-ps: a live worker still fails by file age when the sandbox refuses ps", async () => {
  using dir = testWorkspace();
  const ps = spyOn(Bun, "spawnSync").mockImplementation(() => {
    throw new Error("EPERM");
  });
  const spawn = spyOn(Bun, "spawn");
  try {
    const { result } = startStep(["sleep", "60"], 60_000, dir.path, undefined, {
      maxMs: SHORT_LIMIT_MS,
      pollMs: 10,
    });
    const step = spawnedStepOf(spawn);
    writeFileSync(join(dir.path, String(step.pid)), "sandboxed.test.ts");
    const end = await result;
    expect(end.code).toBe(TIMED_OUT);
    expect(end.output).toContain("sandboxed.test.ts (limit 0.05 s)");
    await step.exited;
    expect(() => process.kill(step.pid, 0)).toThrow();
  } finally {
    spawn.mockRestore();
    ps.mockRestore();
  }
});

const runColorGuardProbe = async (
  dirPath: string
): Promise<{ code: number; output: string }> => {
  const first = join(dirPath, "first.test.ts");
  const second = join(dirPath, "second.test.ts");
  await Promise.all([
    Bun.write(
      first,
      `import { expect, test } from "bun:test";
test("omitted env", async () => {
  const proc = Bun.spawn([process.execPath, "-e", "console.log(true)"], { stdout: "pipe" });
  expect((await new Response(proc.stdout).text()).trim()).toBe("true");
});`
    ),
    Bun.write(
      second,
      `import { expect, test } from "bun:test";
test("inherited env", () => {
  const res = Bun.spawnSync([process.execPath, "-e", "console.log(true)"], {
    env: { ...process.env },
    stdout: "pipe",
  });
  expect(res.stdout.toString().trim()).toBe("true");
});`
    ),
  ]);
  const proc = Bun.spawn(
    [
      process.execPath,
      "test",
      "--parallel=2",
      "--preload",
      join(import.meta.dir, "note-test-file.ts"),
      first,
      second,
    ],
    {
      env: Object.fromEntries([
        ...Object.entries(Bun.env),
        ["FORCE_COLOR", "1"],
      ]),
      stderr: "pipe",
      stdout: "pipe",
    }
  );
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code, output: `${stdout}\n${stderr}` };
};

describe("bun-spawn-sync-never-hangs-1650", () => {
  it(
    "Bun itself keeps sync waits polling after GC finalizes FilePolls (fixed in Bun 1.4.3)",
    async () => {
      const script = `
      (globalThis as { writers?: unknown[] | null }).writers = [];
      for (let i = 0; i < 3; i += 1) {
        const writer = Bun.stderr.writer();
        writer.write("");
        writer.flush();
        (globalThis as { writers: unknown[] }).writers.push(writer);
      }
      await Bun.spawn(["true"]).exited;
      const cmd = ["/bin/echo", "x".repeat(4096)];
      const opts = { stdout: "pipe" as const, stderr: "pipe" as const };
      Bun.gc(true);
      (globalThis as { writers?: unknown[] | null }).writers = null;
      Bun.spawnSync(cmd, opts);
      const probe = Bun.spawnSync({
        cmd: ["sh", "-c", "sleep 0.05; echo polled"],
        stdout: "pipe",
        stderr: "pipe",
        timeout: 1500,
      });
      console.log(JSON.stringify({
        exitedDueToTimeout: probe.exitedDueToTimeout,
        stdout: probe.stdout.toString().trim(),
      }));
    `;
      const preload = join(import.meta.dir, "note-test-file.ts");
      const results = await Promise.all(
        ["10", "25", "35"].map(async (gcEvery) => {
          const proc = Bun.spawn(
            [process.execPath, "--preload", preload, "-e", script],
            {
              env: Object.fromEntries([
                ...Object.entries(Bun.env),
                ["BUN_JSC_slowPathAllocsBetweenGCs", gcEvery],
              ]),
              stderr: "pipe",
              stdout: "pipe",
            }
          );
          const [stdout, code] = await Promise.all([
            new Response(proc.stdout).text(),
            proc.exited,
          ]);
          const parsed: unknown = JSON.parse(stdout.trim());
          return { code, parsed };
        })
      );
      for (const item of results) {
        expect(item.code).toBe(0);
        expect(item.parsed).toStrictEqual({
          exitedDueToTimeout: false,
          stdout: "polled",
        });
      }
    },
    LIMIT * 2
  );
});

describe("parallel-force-color-guard", () => {
  it(
    "preloaded color guard strips FORCE_COLOR from both process.env and omitted-env Bun.spawn",
    async () => {
      using dir = testWorkspace();
      const { code, output } = await runColorGuardProbe(dir.path);
      expect(code, output).toBe(0);
    },
    LIMIT * 2
  );
});

const EXPECTED_PS_SPECS = [
  "pid=",
  "ppid=",
  "pgid=",
  "pcpu=",
  "time=",
  "lstart=",
  "comm=",
];

const BSD_FIXTURE_TABLE = [
  "    1     0     1   0.3 235:31.83 Tue Dec  1 23:38:01 2026     /sbin/launchd",
  "  496     1   496   0.0   0:06.74 Sat Dec 12 22:52:28 2026     /Applications/Test Tool.app/Contents/MacOS/Test Tool",
  "  702   701   702  30.0 1-00:00:00.40 Sat Dec 12 10:00:00 2026 /usr/local/bin/bun",
  "  805   700   700   0.0   0:00.01 Sat Dec 12 10:00:00 2026 (sleep)",
].join("\n");

const GNU_FIXTURE_TABLE = [
  "1234567   700 1234567  0.0 00:00:00 Sat Dec 12 10:00:00 2026 bun",
  "    701   700     700 12.5 00:01:23 Tue Dec  1 09:05:04 2026 sleep   ",
  "    702     1     702 30.0 1-04:00:00 Sat Dec 12 10:00:00 2026 bun worker",
  ",ppid=,pgid=,%cpu=,time=,lstart=,comm=",
  "    999",
].join("\r\n");

const GNU_STALL_SNAPSHOTS: readonly [string, string, string, string] = [
  [
    "    699     1     699  0.0 00:00:00 Tue Dec  1 09:05:04 2026 bun",
    "    700   699     700  0.0 00:00:00 Tue Dec  1 09:05:04 2026 bun",
    "    701   700     701  0.0 00:00:00 Tue Dec  1 09:05:04 2026 sh",
    "    702   701     702 25.0 1-04:00:00 Tue Dec  1 09:05:04 2026 sleep   ",
  ].join("\n"),
  [
    "    699     1     699  1.0 00:00:01 Tue Dec  1 09:05:04 2026 bun",
    "    700   699     700  0.0 00:00:00 Tue Dec  1 09:05:04 2026 bun",
    "    702     1     702 25.0 1-04:00:01 Tue Dec  1 09:05:04 2026 sleep   ",
  ].join("\n"),
  [
    "    699     1     699  1.0 00:00:02 Tue Dec  1 09:05:04 2026 bun",
    "    700   699     700  0.0 00:00:00 Tue Dec  1 09:05:04 2026 bun",
    "    702     1     702 25.0 1-04:00:01 Tue Dec  1 09:05:04 2026 sleep   ",
    "    703   700     703  2.0 00:00:01 Tue Dec  1 09:05:04 2026 node",
    "    799     1     799  0.0 00:00:00 Tue Dec  1 09:05:04 2026 sshd",
  ].join("\n"),
  [
    "    699     1     699  1.0 00:00:02 Tue Dec  1 09:05:04 2026 bun",
    "    700   699     700 99.9 00:00:30 Tue Dec  1 09:05:04 2026 bun",
    "    702     1     702 25.0 1-04:00:01 Tue Dec  1 09:05:04 2026 sleep   ",
    "    703     1     703 10.0 00:00:10 Tue Dec  1 09:05:05 2026 other",
    "    799     1     799  0.0 00:00:00 Tue Dec  1 09:05:04 2026 sshd",
  ].join("\n"),
];

const RECYCLED_LEADER_FIXTURES: readonly [string, string, string][] = [
  [
    "GNU",
    "    699     1     699  0.0 00:00:00 Tue Dec  1 09:05:04 2026 bun\n    702   699     702  5.0 00:00:01 Tue Dec  1 09:05:04 2026 sleep",
    "    699     1     699  0.0 00:00:00 Tue Dec  1 09:05:04 2026 unrelated\n    800   699     699  0.0 00:00:00 Tue Dec  1 09:05:04 2026 child\n    702     1     702  5.0 00:00:01 Tue Dec  1 09:05:04 2026 sleep",
  ],
  [
    "BSD",
    "    699     1     699  0.0   0:00.00 Tue Dec  1 09:05:04 2026 /usr/local/bin/bun\n    702   699     702  5.0   0:01.00 Tue Dec  1 09:05:04 2026 /bin/sleep",
    "    699     1     699  0.0   0:00.00 Tue Dec  1 09:05:04 2026 /usr/bin/unrelated\n    800   699     699  0.0   0:00.00 Tue Dec  1 09:05:04 2026 /usr/bin/child\n    702     1     702  5.0   0:01.00 Tue Dec  1 09:05:04 2026 /bin/sleep",
  ],
];

const runRecycledLeaderScenario = async (
  initialTable: string,
  recycledTable: string
): Promise<{
  killedPids: number[];
  signalCalls: unknown[][];
}> => {
  using dir = testWorkspace();
  const harness = createSyntheticPsHarness(initialTable);
  try {
    const { kill, result } = startStep(
      ["synthetic"],
      SYNTHETIC_STEP_LIMIT_MS,
      dir.path,
      () => undefined,
      { maxMs: SYNTHETIC_LONG_STALL_MS }
    );
    harness.state.poll();
    harness.state.now = SYNTHETIC_RECYCLE_MS;
    harness.state.exitCode = 0;
    harness.state.sample = recycledTable;
    const killedPids = kill("SIGKILL").map((row) => row.pid);
    const signalCalls = harness.signal.mock.calls;
    harness.exited.resolve(0);
    await result;
    return { killedPids, signalCalls };
  } finally {
    harness.restore();
  }
};

describe("portable GNU and BSD ps parsing", () => {
  it("uses POSIX separate -o flags with -ww and parses BSD and GNU ps fixtures consistently", () => {
    expect(PS_COMMAND).toContain("-A");
    expect(PS_COMMAND).toContain("-ww");
    const formatSpecs: string[] = PS_COMMAND.filter(
      (_part, index) => PS_COMMAND[index - 1] === "-o"
    );
    expect(formatSpecs).toStrictEqual(EXPECTED_PS_SPECS);
    expect(formatSpecs.some((spec) => spec.includes(","))).toBe(false);
    const rows = [BSD_FIXTURE_TABLE, GNU_FIXTURE_TABLE].flatMap(
      parseProcessTable
    );
    expect(
      rows.map(({ pid, cpuMillis, name, started }) => [
        String(pid),
        String(cpuMillis),
        name,
        started,
      ])
    ).toStrictEqual([
      ["1", "14131830", "launchd", "Tue Dec 1 23:38:01 2026"],
      ["496", "6740", "Test Tool", "Sat Dec 12 22:52:28 2026"],
      ["702", "86400400", "bun", "Sat Dec 12 10:00:00 2026"],
      ["805", "10", "(sleep)", "Sat Dec 12 10:00:00 2026"],
      ["1234567", "0", "bun", "Sat Dec 12 10:00:00 2026"],
      ["701", "83000", "sleep", "Tue Dec 1 09:05:04 2026"],
      ["702", "100800000", "bun worker", "Sat Dec 12 10:00:00 2026"],
    ]);
  });
});

describe("portable GNU ps stall tracking and cleanup", () => {
  it("tracks GNU ps descendant CPU, rejects reused child PIDs, and cleans up only owned processes", async () => {
    const { earlySignals, end, targets } = await runStallScenario(
      "gnu-worker.test.ts",
      GNU_STALL_SNAPSHOTS
    );
    expect(earlySignals).toBe(0);
    expect(targets).toStrictEqual([
      -SYNTHETIC_LEADER_PID,
      SYNTHETIC_LEADER_PID,
      SYNTHETIC_WORKER_PID,
      SYNTHETIC_ORPHAN_PID,
    ]);
    expect(end.code).toBe(TIMED_OUT);
    expect(end.output).toContain(
      "worker 700 stalled 1 s running gnu-worker.test.ts"
    );
    expect(end.output).toContain("702 25% CPU: sleep");
    expect(end.output).not.toContain("703 ");
  });
});

describe("recycled leader PID cleanup safety", () => {
  it.each(RECYCLED_LEADER_FIXTURES)(
    "never kills a recycled leader PID or its children after leader exit under %s ps fixtures",
    async (_label, initialTable, recycledTable) => {
      const { killedPids, signalCalls } = await runRecycledLeaderScenario(
        initialTable,
        recycledTable
      );
      expect(killedPids).toStrictEqual([SYNTHETIC_ORPHAN_PID]);
      expect(signalCalls).toStrictEqual([[SYNTHETIC_ORPHAN_PID, "SIGKILL"]]);
    }
  );
});
