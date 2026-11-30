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
const run = (state: string, env: NodeJS.ProcessEnv = laneEnv(state)) =>
  Bun.spawnSync(["bash", "tools/heavy.sh", "true"], {
    env,
    timeout: 15_000,
  });

test("a lane runs twice in a row", () => {
  const state = mkdtempSync(join(tmpdir(), "heavy-"));
  expect(run(state).exitCode).toBe(0);
  expect(run(state).exitCode).toBe(0);
});

test("an upgraded marker with a dead or reused pid is recovered", () => {
  const state = mkdtempSync(join(tmpdir(), "heavy-"));
  const lock = join(state, "check.lock.release");
  for (const pid of [999_999, process.pid]) {
    mkdirSync(lock);
    writeFileSync(join(lock, "pid"), `${pid}\n`);
    writeFileSync(join(lock, "start-utc"), "old process start\n");
    expect(run(state).exitCode).toBe(0);
    expect(existsSync(lock)).toBe(false);
  }
});

test("an ambiguous legacy marker is reported and left alone", () => {
  const state = mkdtempSync(join(tmpdir(), "heavy-"));
  const lock = join(state, "check.lock.release");
  mkdirSync(lock);
  const incomplete = run(state);
  expect(incomplete.exitCode).toBe(1);
  expect(incomplete.stderr.toString()).toContain("no published pid");
  expect(existsSync(lock)).toBe(true);

  writeFileSync(join(lock, "pid"), "999999\n");
  const stale = run(state);
  expect(stale.exitCode).toBe(1);
  expect(stale.stderr.toString()).toContain("stale legacy marker");
  expect(existsSync(lock)).toBe(true);
});

test("a permanent admission error is returned without publishing a marker", () => {
  const state = mkdtempSync(join(tmpdir(), "heavy-"));
  const shim = join(state, "hooks");
  const lock = join(state, "check.lock.release");
  writeFileSync(
    shim,
    'ps() { [[ "$2" = lstart= ]] && return 1; /bin/ps "$@"; }\n'
  );
  const noStart = run(state, { ...laneEnv(state), BASH_ENV: shim });
  expect(noStart.exitCode).toBe(1);
  expect(noStart.stderr.toString()).toContain("cannot read start of wrapper");
  expect(existsSync(lock)).toBe(false);

  writeFileSync(
    shim,
    'mkdir() { /bin/mkdir "$@" || return; [[ "$1" != "$BLOCKED_MARKER" ]] || /bin/mkdir "$1/start-utc"; }\n'
  );
  const noPublish = run(state, {
    ...laneEnv(state),
    BASH_ENV: shim,
    BLOCKED_MARKER: lock,
  });
  expect(noPublish.exitCode).toBe(1);
  expect(noPublish.stderr.toString()).toContain("cannot publish owner");
  expect(existsSync(lock)).toBe(false);
});

test("a legacy holder that publishes during acquisition keeps its lane", () => {
  const state = mkdtempSync(join(tmpdir(), "heavy-"));
  const lock = join(state, "check.lock.release");
  const shim = join(state, "hooks");
  writeFileSync(
    shim,
    `publishLegacy() {
  [ -e "$LIFE_LEGACY_PUBLISHED" ] && return
  /bin/mkdir "$LIFE_LEGACY_LOCK" || return
  printf '%s\n' "$LIFE_LEGACY_PID" >"$LIFE_LEGACY_LOCK/pid"
  : >"$LIFE_LEGACY_PUBLISHED"
}
function [() {
  if [[ "$1" = -d && "$2" = "$LIFE_LEGACY_LOCK" && ! -d "$2" ]]; then
    publishLegacy
    return 1
  fi
  builtin [ "$@"
}
mkdir() {
  [[ "$1" = "$LIFE_LEGACY_LOCK" ]] && publishLegacy
  /bin/mkdir "$@"
}
sleep() {
  [[ "$(cat "$LIFE_LEGACY_LOCK/pid")" = "$LIFE_LEGACY_PID" ]] || exit 69
  printf 'legacy holder kept its marker\n'
  /bin/rm "$LIFE_LEGACY_LOCK/pid"
  /bin/rmdir "$LIFE_LEGACY_LOCK"
}
`
  );
  const result = run(state, {
    ...laneEnv(state),
    BASH_ENV: shim,
    LIFE_LEGACY_LOCK: lock,
    LIFE_LEGACY_PID: String(process.pid),
    LIFE_LEGACY_PUBLISHED: join(state, "legacy-published"),
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toBe("legacy holder kept its marker\n");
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
