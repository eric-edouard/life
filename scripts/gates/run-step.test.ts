import { describe, expect, it, spyOn, test } from "bun:test";
// biome-ignore lint/performance/noNamespaceImport: observe real log writes without a polling clock.
import * as fs from "node:fs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";
import { untilAnswers } from "@life/server/src/core/proc";
import { testWorkspace } from "../shared/test-workspace";
import { startStep, TIMED_OUT } from "./run-step";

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
    async () => isGone(pid) || undefined,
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
  const worker = output.match(STUCK_WORKER);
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

test("a worker that never signals readiness is killed at the fallback deadline", async () => {
  using dir = testWorkspace();
  const spawn = spyOn(Bun, "spawn");
  try {
    expect(
      (await runToLimit(["sleep", "60"], dir.path, SHORT_LIMIT_MS)).code
    ).toBe(TIMED_OUT);
    const step = spawn.mock.results[0]?.value as Bun.Subprocess;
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
    const step = spawn.mock.results[0]?.value as Bun.Subprocess;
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
  const worker = output.match(STUCK_WORKER);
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
  const spawned = spyOn(Bun, "spawn").mockReturnValue({
    exited: exited.promise,
    pid: 999_999,
    stderr: new Blob([]).stream(),
    stdout: new Blob(["live output\n"]).stream(),
  } as unknown as ReturnType<typeof Bun.spawn>);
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

// Scripted ps ticks keep this regression independent of OS scheduling and CPU time rounding.
test("stall-counts-descendant-cpu: orphan progress survives the window; an idle whole tree is killed", async () => {
  using dir = testWorkspace();
  writeFileSync(join(dir.path, "700"), "busy-worker.test.ts");
  const exited = Promise.withResolvers<number>();
  let now = 0;
  let sample =
    "699 1 699 0.0 00:00:00 bun\n700 699 700 0.0 0:00.00 bun\n701 700 701 0.0 0:00.00 bun\n704 700 704 0.0 0:01.00 bun\n702 701 702 30.0 1-00:00:00.40 bun\n";
  let poll = () => undefined;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const ps = spyOn(Bun, "spawnSync").mockImplementation(
    (cmd) =>
      ({
        exitCode: 0,
        stdout: Buffer.from(
          Array.isArray(cmd) &&
            cmd[2] === "pid=,ppid=,pgid=,%cpu=,time=,lstart=,comm="
            ? sample.replaceAll(" bun", " Sat Dec 12 10:00:00 2026 bun")
            : ""
        ),
      }) as ReturnType<typeof Bun.spawnSync>
  );
  const signal = spyOn(process, "kill").mockReturnValue(true);
  const interval = spyOn(globalThis, "setInterval").mockImplementation(
    (...args: unknown[]) => {
      poll = args[0] as () => undefined;
      return undefined as never;
    }
  );
  const spawned = spyOn(Bun, "spawn").mockReturnValue({
    exited: exited.promise,
    pid: 699,
    stderr: new Blob([]).stream(),
    stdout: new Blob([]).stream(),
  } as unknown as ReturnType<typeof Bun.spawn>);
  try {
    const { result } = startStep(
      ["synthetic"],
      600_000,
      dir.path,
      () => undefined,
      { maxMs: 1000 }
    );
    poll();
    now = 2000;
    sample =
      "699 1 699 1.0 00:00:10 bun\n700 699 700 0.0 0:00.00 bun\n702 1 702 30.0 1-00:00:00.80 bun\n704 700 704 0.0 0:01.00 bun\n";
    poll();
    expect(signal).not.toHaveBeenCalled();
    // A child exiting cannot cancel a new descendant's progress in the tree's sum.
    now = 2500;
    sample =
      "699 1 699 1.0 00:00:20 bun\n700 699 700 0.0 0:00.00 bun\n702 1 702 30.0 1-00:00:00.80 bun\n703 700 703 0.0 0:00.10 bun\n799 1 799 0.0 0:00.00 bun\n";
    poll();
    expect(signal).not.toHaveBeenCalled();
    now = 3500;
    // Same pid and group, different start time. Its CPU must not keep the worker alive.
    sample = sample.replace(
      "703 700 703 0.0 0:00.10 bun",
      "703 1 703 0.0 0:10.10 Sat Dec 12 10:00:01 2026 other"
    );
    sample = sample.replace(
      "700 699 700 0.0 0:00.00",
      "700 699 700 100.0 0:30.00"
    );
    poll();
    const targets = signal.mock.calls.map(([pid]) => pid).join(",");
    expect(targets).toBe("-699,699,700,702");
    const end = await result;
    expect(end.code).toBe(TIMED_OUT);
    expect(end.output).toContain(
      "worker 700 stalled 1 s running busy-worker.test.ts"
    );
    expect(ps).toHaveBeenCalledWith(
      ["ps", "-Ao", "pid=,ppid=,pgid=,%cpu=,time=,lstart=,comm="],
      { timeout: 5000 }
    );
  } finally {
    exited.resolve(0);
    spawned.mockRestore();
    interval.mockRestore();
    signal.mockRestore();
    ps.mockRestore();
    clock.mockRestore();
  }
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
    const step = spawn.mock.results[0]?.value as Bun.Subprocess;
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

describe("bun-spawn-sync-guard-prevents-1650", () => {
  it(
    "preloaded spawn guard drains FilePolls before sync wait",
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
