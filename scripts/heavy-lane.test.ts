import { expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { inHeavyLane } from "./heavy-lane";

// tools/heavy.sh: a lane's lock must be freed at exit, and a dead holder's lock taken over (26 Nov: a phone install
// waited 27 minutes on the lock a finished Life.app build left behind).
const run = (state: string) =>
  Bun.spawnSync(["bash", "tools/heavy.sh", "true"], {
    env: {
      ...process.env,
      HEAVY_HELD: "",
      HEAVY_LANE: "release",
      LIFE_TOOLS_STATE: state,
    },
    timeout: 15_000,
  }).exitCode;

test("a lane runs twice in a row", () => {
  const state = mkdtempSync(join(tmpdir(), "heavy-"));
  expect(run(state)).toBe(0);
  expect(run(state)).toBe(0);
});

test("a dead holder's lane lock is taken over", () => {
  const state = mkdtempSync(join(tmpdir(), "heavy-"));
  mkdirSync(join(state, "check.lock.release"));
  writeFileSync(join(state, "check.lock.release", "pid"), "999999\n");
  expect(run(state)).toBe(0);
});

test("a lane reclaims an incomplete publication and a reused pid", () => {
  const state = mkdtempSync(join(tmpdir(), "heavy-"));
  const lock = join(state, "check.lock.release");
  mkdirSync(lock);
  // Old enough to be abandoned, including with an older worktree still starting.
  utimesSync(lock, 0, 0);
  expect(run(state)).toBe(0);

  mkdirSync(lock);
  writeFileSync(join(lock, "pid"), `${process.pid}\n`);
  writeFileSync(join(lock, "start"), "old process start\n");
  expect(run(state)).toBe(0);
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
    expect(spawn).toHaveBeenCalledWith(
      [
        join(import.meta.dir, "../tools/heavy.sh"),
        process.execPath,
        ...process.argv.slice(1),
      ],
      {
        env: { ...process.env, HEAVY_LANE: "release" },
        stdio: ["inherit", "inherit", "inherit"],
      }
    );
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
