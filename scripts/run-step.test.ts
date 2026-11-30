import { expect, spyOn, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { untilAnswers } from "@life/server/src/core/proc";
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

/** Captures the next limit's timer instead of waiting on it; `fire` runs it. */
function captureLimit() {
  const captured = { fire: (): void => undefined };
  const timer = spyOn(globalThis, "setTimeout").mockImplementation(((
    callback: () => void
  ) => {
    captured.fire = callback;
    return 0 as unknown as Timer;
  }) as unknown as typeof setTimeout);
  return { captured, timer };
}

test("a step past its limit is killed and the stuck test file is named, not the one before it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "run-step-"));
  const running = join(dir, "running");
  const stuck = join(dir, "stuck.test.ts");
  const first = join(dir, "first.test.ts");
  mkdirSync(running);
  writeFileSync(
    first,
    'import { test } from "bun:test";\ntest("passes", () => {});\n'
  );
  writeFileSync(
    stuck,
    'import { test } from "bun:test";\ntest("blocks", () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); });\n'
  );
  // The limit's timer is captured, not waited on: the step is killed once the stuck file is noted.
  const { captured, timer } = captureLimit();
  const limit = 60_000;
  try {
    const { result } = startStep(
      [
        process.execPath,
        "test",
        "--isolate",
        "--preload",
        join(import.meta.dir, "note-test-file.ts"),
        first,
        stuck,
      ],
      limit,
      running
    );
    timer.mockRestore();
    // tmpdir's path can differ from the one bun notes (a symlink), so the file name alone.
    // Fired whatever the wait gives: the captured limit is what kills the step.
    const noted = await untilAnswers(
      async () =>
        readdirSync(running).some((name) =>
          readFileSync(join(running, name), "utf8")
            .trim()
            .endsWith("stuck.test.ts")
        ) || undefined,
      "the stuck file noted",
      20_000,
      50
    ).catch(() => false);
    captured.fire();
    const { code, output } = await result;
    expect(noted).toBe(true);
    expect(code).toBe(TIMED_OUT);
    expect(output).toContain(`stuck: killed after ${limit / 1000} s`);
    const worker = output.match(STUCK_WORKER);
    expect(worker).not.toBeNull();
    expect(await untilGone(Number(worker?.[1]))).toBe(true);
  } finally {
    timer.mockRestore();
    rmSync(dir, { force: true, recursive: true });
  }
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
  const { result } = startStep(
    ["sh", "-c", "sleep 60 & echo left"],
    1000,
    tmpdir()
  );
  const { code, output } = await result;
  expect(code).toBe(TIMED_OUT);
  expect(output).toContain("left");
  expect(output).toContain(": sleep");
  expect(output).not.toContain("sleep 60");
});

test("a process in a group of its own dies with the step", async () => {
  const dir = mkdtempSync(join(tmpdir(), "run-step-"));
  const pidFile = join(dir, "pid");
  // The limit fires once the process is started (it writes its pid), however late a loaded Mac starts it.
  const { captured, timer } = captureLimit();
  try {
    const { result } = startStep(
      [
        process.execPath,
        "-e",
        `const c = Bun.spawn(["sleep", "60"], { detached: true }); await Bun.write(${JSON.stringify(pidFile)}, String(c.pid)); await c.exited;`,
      ],
      60_000,
      tmpdir()
    );
    timer.mockRestore();
    const started = await untilAnswers(
      async () => (await Bun.file(pidFile).exists()) || undefined,
      "the process started",
      15_000,
      50
    ).catch(() => false);
    captured.fire();
    const { output } = await result;
    expect(started).toBe(true);
    expect(await untilGone(Number(readFileSync(pidFile, "utf8")))).toBe(true);
    expect(output).not.toContain("sleep 60");
  } finally {
    timer.mockRestore();
    rmSync(dir, { force: true, recursive: true });
  }
}, 20_000);

test("without `ps` a step past its limit is still killed", async () => {
  const ps = spyOn(Bun, "spawnSync").mockImplementation(() => {
    throw new Error("EPERM");
  });
  const spawn = spyOn(Bun, "spawn");
  try {
    const { result } = startStep(["sleep", "60"], 200, tmpdir());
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
