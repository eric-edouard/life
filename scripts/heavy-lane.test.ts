import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { inHeavyLane } from "./heavy-lane";

// tools/heavy.sh: a lane's lock must be freed at exit, and a dead holder's lock taken over (26 Nov: a phone install
// waited 27 minutes on the lock a finished Life.app build left behind).
const laneEnv = (state: string) => ({
  ...process.env,
  HEAVY_HELD: "",
  HEAVY_LANE: "release",
  LIFE_TOOLS_STATE: state,
});
const run = (state: string) =>
  Bun.spawnSync(["bash", "tools/heavy.sh", "true"], {
    env: laneEnv(state),
    timeout: 15_000,
  }).exitCode;

test("a lane runs twice in a row", () => {
  const state = mkdtempSync(join(tmpdir(), "heavy-"));
  expect(run(state)).toBe(0);
  expect(run(state)).toBe(0);
});

test("a dead holder's lane lock is taken over", () => {
  const state = mkdtempSync(join(tmpdir(), "heavy-"));
  const lock = join(state, "check.lock.release");
  mkdirSync(lock);
  writeFileSync(join(lock, "pid"), "999999\n");
  expect(run(state)).toBe(0);
  expect(existsSync(lock)).toBe(false);
});

test("a job inside a held slot runs at once, even on its own lane's lock", () => {
  const state = mkdtempSync(join(tmpdir(), "heavy-"));
  mkdirSync(join(state, "check.lock.release"));
  writeFileSync(join(state, "check.lock.release", "pid"), `${process.pid}\n`);
  const out = Bun.spawnSync(["bash", "tools/heavy.sh", "true"], {
    env: {
      ...process.env,
      HEAVY_HELD: "1",
      HEAVY_LANE: "release",
      LIFE_TOOLS_STATE: state,
    },
    timeout: 15_000,
  });
  expect(out.exitCode).toBe(0);
});

test("a job runs at niceness 10 at least, never stacked inside another heavy job", () => {
  const nice = (...outer: string[]) =>
    Number(
      Bun.spawnSync(
        [...outer, "bash", "tools/heavy.sh", "sh", "-c", "ps -o nice= -p $$"],
        {
          env: {
            ...process.env,
            HEAVY_HELD: "",
            HEAVY_LANE: "release",
            LIFE_TOOLS_STATE: mkdtempSync(join(tmpdir(), "heavy-")),
          },
          timeout: 15_000,
        }
      ).stdout.toString()
    );
  const once = nice();
  expect(once).toBeGreaterThanOrEqual(10);
  expect(
    nice("env", "HEAVY_HELD=", "HEAVY_LANE=light", "bash", "tools/heavy.sh")
  ).toBe(once);
});

// The shell tests exercise the real lane. The TypeScript bridge only starts the wrapper and passes through its exit.
test("a heavy script hands its argv and lane to the wrapper once", async () => {
  const held = process.env.HEAVY_HELD;
  delete process.env.HEAVY_HELD;
  const child = Bun.spawn(["sh", "-c", "exit 7"]);
  const spawn = spyOn(Bun, "spawn").mockReturnValue(child);
  const exit = spyOn(process, "exit").mockImplementation(
    () => undefined as never
  );
  try {
    await inHeavyLane("release");
    expect(spawn).toHaveBeenCalledTimes(1);
    const [argv, options] = spawn.mock.calls[0] ?? [];
    expect(argv).toEqual([
      join(import.meta.dir, "../tools/heavy.sh"),
      process.execPath,
      ...process.argv.slice(1),
    ]);
    expect(options?.stdio).toEqual(["inherit", "inherit", "inherit"]);
    expect(options?.env?.HEAVY_LANE).toBe("release");
    expect(exit).toHaveBeenCalledWith(7);

    process.env.HEAVY_HELD = "1";
    await inHeavyLane("release");
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  } finally {
    exit.mockRestore();
    spawn.mockRestore();
    if (held === undefined) {
      delete process.env.HEAVY_HELD;
    } else {
      process.env.HEAVY_HELD = held;
    }
  }
});
