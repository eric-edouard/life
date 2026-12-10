import { expect, test } from "bun:test";
import { join } from "node:path";
import { firstLine, untilAnswers } from "./proc";

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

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

test("endWithDriver: killing the driver ends its worker", async () => {
  const proc = join(import.meta.dir, "proc.ts");
  const worker = `import { endWithDriver } from ${JSON.stringify(proc)}; endWithDriver(Number(process.env.DRIVER)); setInterval(() => {}, 1000);`;
  const driver = Bun.spawn(
    [
      "bun",
      "-e",
      `const w = Bun.spawn(["bun", "-e", ${JSON.stringify(worker)}], { env: { ...process.env, DRIVER: String(process.pid) } }); console.log(w.pid); await w.exited;`,
    ],
    { stdout: "pipe" }
  );
  const pid = Number(
    new TextDecoder().decode((await driver.stdout.getReader().read()).value)
  );
  await Bun.sleep(1500);
  expect(isAlive(pid)).toBe(true);
  driver.kill("SIGKILL");
  await driver.exited;
  // Its watch checks every second; a loaded Mac may start it late, so it is waited for, at most 10 s.
  await untilAnswers(
    async () => !isAlive(pid) || undefined,
    "the worker ending",
    10_000,
    100
  ).catch(() => undefined);
  expect(isAlive(pid)).toBe(false);
}, 15_000);
