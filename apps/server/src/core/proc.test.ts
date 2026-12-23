import { expect, spyOn, test } from "bun:test";

import { exec, execOk, firstLine, killGroup, TimedOut } from "./proc";

test("firstLine: stdin stays open until a whole line passes, then the server is killed; an exit is none", async () => {
  // Answers only after its input, in two writes: a half line must not pass.
  const server = [
    "sh",
    "-c",
    'read x; echo noise; printf "got "; sleep 0.1; echo "$x"; sleep 30',
  ];
  const started = performance.now();
  expect(await firstLine(server, "hello\n", (l) => l.startsWith("got"))).toBe(
    "got hello"
  );
  // Long before the server's own end: read to its exit, it would take 30 s.
  expect(performance.now() - started).toBeLessThan(20_000);
  expect(
    await firstLine(["sh", "-c", "echo noise"], "", (l) => l === "x")
  ).toBeUndefined();
  // Gone before reading its input: no answer, never a crash.
  expect(
    await firstLine(["sh", "-c", "exit 0"], "x".repeat(2e6), () => true)
  ).toBeUndefined();
});

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const goneSoon = async (pid: number): Promise<boolean> => {
  for (let i = 0; i < 40; i++) {
    if (!isAlive(pid)) {
      return true;
    }
    await Bun.sleep(25);
  }
  return false;
};

test("killGroup never signals group 0, 1 or the caller's own, and answers false for a group that is gone", () => {
  const kill = spyOn(process, "kill");
  try {
    expect([
      killGroup(0, "SIGKILL"),
      killGroup(1, "SIGKILL"),
      killGroup(-5, "SIGKILL"),
      killGroup(process.pid, "SIGKILL"),
    ]).toStrictEqual([false, false, false, false]);
    expect(kill).not.toHaveBeenCalled();
  } finally {
    kill.mockRestore();
  }
  // A pid no process leads: the signal fails and nothing throws.
  expect(killGroup(2 ** 22 - 3, "SIGKILL")).toBe(false);
});

test.skipIf(process.platform === "win32")(
  "exec with group: its timeout kills the leader's child too, and its end sweeps a child the leader left behind before returning",
  async () => {
    const timed = await exec(
      ["sh", "-c", "sleep 30 >/dev/null 2>&1 & echo $!; wait"],
      { group: true, timeout: 300 }
    );
    expect(timed.timedOut).toBe(true);
    expect(await goneSoon(Number(timed.stdout.trim()))).toBe(true);

    const kill = spyOn(process, "kill");
    let left: Awaited<ReturnType<typeof exec>>;
    let calls: typeof kill.mock.calls = [];
    try {
      left = await exec(["sh", "-c", "sleep 30 >/dev/null 2>&1 & echo $!"], {
        group: true,
        timeout: 5000,
      });
      calls = [...kill.mock.calls];
    } finally {
      kill.mockRestore();
    }
    expect([left.code, left.timedOut]).toStrictEqual([0, false]);
    expect(calls.some(([pid, sig]) => pid < -1 && sig === "SIGKILL")).toBe(
      true
    );
    expect(calls.some(([pid, sig]) => pid < -1 && sig === 0)).toBe(true);
    expect(await goneSoon(Number(left.stdout.trim()))).toBe(true);
  }
);

// regression case: swift colours its errors even when piped, above a long command line (the Mac release of 23 Dec 2026).
test("execOk names a compiler's error that sits above a long tail", async () => {
  const program = `console.error("App.swift:3:7: \\u001B[1;31merror: \\u001B[1;39mno such member\\u001B[0m\\n" + "x".repeat(2000)); process.exit(1)`;
  const failed = await execOk([process.execPath, "-e", program]).catch(
    (e: unknown) => e
  );
  expect(String(failed)).toContain("App.swift:3:7: error: no such member\n");
  expect(String(failed).length).toBeLessThan(900);
});

// Audit 07 #3: a write killed at its timeout may still land, so it is told apart from a refusal.
test("execOk throws TimedOut for a program killed at its timeout, a plain Error for one that failed", async () => {
  await expect(execOk(["sleep", "5"], { timeout: 100 })).rejects.toBeInstanceOf(
    TimedOut
  );
  const failed = await execOk(["false"]).catch((e: unknown) => e);
  expect(failed).toBeInstanceOf(Error);
  expect(failed).not.toBeInstanceOf(TimedOut);
});
