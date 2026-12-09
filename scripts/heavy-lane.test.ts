import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testWorkspace } from "./test-workspace";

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
  using state = testWorkspace();
  expect(run(state.path)).toBe(0);
  expect(run(state.path)).toBe(0);
});

test("a dead holder's lane lock is taken over", () => {
  using state = testWorkspace();
  mkdirSync(join(state.path, "check.lock.release"));
  writeFileSync(join(state.path, "check.lock.release", "pid"), "999999\n");
  expect(run(state.path)).toBe(0);
});

test("a job inside a held slot runs at once, even on its own lane's lock", () => {
  using state = testWorkspace();
  mkdirSync(join(state.path, "check.lock.release"));
  writeFileSync(
    join(state.path, "check.lock.release", "pid"),
    `${process.pid}\n`
  );
  const out = Bun.spawnSync(["bash", "tools/heavy.sh", "true"], {
    env: {
      ...process.env,
      HEAVY_HELD: "1",
      HEAVY_LANE: "release",
      LIFE_TOOLS_STATE: state.path,
    },
    timeout: 15_000,
  });
  expect(out.exitCode).toBe(0);
});

test("a job runs at niceness 10 at least, never stacked inside another heavy job", () => {
  using state = testWorkspace();
  const nice = (...outer: string[]) =>
    Number(
      Bun.spawnSync(
        [...outer, "bash", "tools/heavy.sh", "sh", "-c", "ps -o nice= -p $$"],
        {
          env: {
            ...process.env,
            HEAVY_HELD: "",
            HEAVY_LANE: "release",
            LIFE_TOOLS_STATE: state.path,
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

// scripts/heavy-lane.ts: a heavy script runs itself again inside heavy.sh's lane, or at once inside a held slot (26 Nov:
// a builder's plain push ran the full check beside other heavy jobs).
const script = (state: string, extra: Record<string, string>) => {
  const file = join(state, "job.ts");
  writeFileSync(
    file,
    `import { inHeavyLane } from ${JSON.stringify(join(import.meta.dir, "heavy-lane"))};
await inHeavyLane("release");
console.log(\`held=\${process.env.HEAVY_HELD} lane=\${process.env.HEAVY_LANE}\`);`
  );
  return Bun.spawnSync([process.execPath, file], {
    env: {
      ...process.env,
      HEAVY_HELD: "",
      HEAVY_LANE: "",
      LIFE_TOOLS_STATE: state,
      ...extra,
    },
    timeout: 15_000,
  })
    .stdout.toString()
    .trim();
};

test("a heavy script takes its lane before it runs", () => {
  using state = testWorkspace();
  expect(script(state.path, {})).toBe("held=1 lane=release");
}, 30_000);

test("a heavy script inside a held slot runs at once, even with every slot held", () => {
  using state = testWorkspace();
  for (const lock of ["check.lock", "check.lock.release"]) {
    mkdirSync(join(state.path, lock));
    writeFileSync(join(state.path, lock, "pid"), `${process.pid}\n`);
  }
  expect(script(state.path, { HEAVY_HELD: "1" })).toBe("held=1 lane=");
}, 30_000);

test("sim lane runs beside the default slot and records metadata + history.jsonl", () => {
  using state = testWorkspace();
  // Hold the default slot with our live pid: a sim-lane job still starts immediately.
  mkdirSync(join(state.path, "check.lock"));
  writeFileSync(join(state.path, "check.lock", "pid"), `${process.pid}\n`);
  const out = Bun.spawnSync(
    [
      "bash",
      "tools/heavy.sh",
      "sh",
      "-c",
      'cat "$LIFE_TOOLS_STATE/check.lock.sim/meta" && exit 7',
    ],
    {
      env: {
        ...process.env,
        HEAVY_HELD: "",
        HEAVY_LANE: "sim",
        LIFE_TOOLS_STATE: state.path,
      },
      timeout: 15_000,
    }
  );
  expect(out.exitCode).toBe(7);
  expect(out.stdout.toString()).toContain("check.lock.sim/meta");
  const lines = readFileSync(join(state.path, "history.jsonl"), "utf8")
    .trim()
    .split("\n");
  expect(lines).toHaveLength(1);
  const entry = JSON.parse(lines[0] as string) as {
    lane: string;
    rc: number;
    slot: string;
    wait_s: number;
  };
  expect(entry.lane).toBe("sim");
  expect(entry.slot).toBe("check.lock.sim");
  expect(entry.rc).toBe(7);
  expect(entry.wait_s).toBeGreaterThanOrEqual(0);
});

test("waiting on a held lane prints holder metadata to stderr and a stale pid-less lock is reaped", async () => {
  using state = testWorkspace();
  // A pid-less lock older than 10 s (holder crashed between mkdir and pid write) is reaped.
  const stale = join(state.path, "check.lock.light");
  mkdirSync(stale);
  const old = new Date(0);
  utimesSync(stale, old, old);
  expect(
    Bun.spawnSync(["bash", "tools/heavy.sh", "true"], {
      env: {
        ...process.env,
        HEAVY_HELD: "",
        HEAVY_LANE: "light",
        LIFE_TOOLS_STATE: state.path,
      },
      timeout: 15_000,
    }).exitCode
  ).toBe(0);

  // When a live holder owns the lane, the waiter prints one status line naming it.
  const holder = Bun.spawn(
    ["bash", "tools/heavy.sh", "sh", "-c", "echo READY; sleep 10"],
    {
      env: {
        ...process.env,
        HEAVY_HELD: "",
        HEAVY_LANE: "light",
        LIFE_TOOLS_STATE: state.path,
      },
      stdout: "pipe",
    }
  );
  try {
    const decoder = new TextDecoder();
    const readyReader = holder.stdout.getReader();
    let ready = "";
    while (!ready.includes("READY")) {
      // biome-ignore lint/performance/noAwaitInLoops: stream read until holder acquires lane
      const { done, value } = await readyReader.read();
      if (done) {
        break;
      }
      ready += decoder.decode(value, { stream: true });
    }
    readyReader.releaseLock();
    const waiter = Bun.spawn(["bash", "tools/heavy.sh", "true"], {
      env: {
        ...process.env,
        HEAVY_HELD: "",
        HEAVY_LANE: "light",
        LIFE_TOOLS_STATE: state.path,
      },
      stderr: "pipe",
    });
    const reader = waiter.stderr.getReader();
    let stderr = "";
    while (!stderr.includes("[heavy] waiting")) {
      // biome-ignore lint/performance/noAwaitInLoops: stream read until waiting line arrives
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      stderr += decoder.decode(value, { stream: true });
    }
    reader.releaseLock();
    holder.kill();
    const code = await waiter.exited;
    expect(code).toBe(0);
    expect(stderr).toContain("[heavy] waiting (lane=light, holder=sh -c");
  } finally {
    holder.kill();
  }
});

test("tsc, git push, and 1-10 explicit test files auto-route off default; folder/11+ files and sim swift test route to default", () => {
  using state = testWorkspace();
  const runCmd = (args: string[], lane = "") => {
    const out = Bun.spawnSync(["bash", "tools/heavy.sh", ...args], {
      env: {
        ...process.env,
        HEAVY_HELD: "",
        HEAVY_LANE: lane,
        LIFE_TOOLS_STATE: state.path,
        // Intercept bun/bunx/tsc/swift with a no-op shim so we test heavy.sh routing in milliseconds.
        PATH: `${state.path}/bin:${process.env.PATH ?? ""}`,
      },
      timeout: 15_000,
    });
    expect(out.exitCode).toBe(0);
    const lines = readFileSync(join(state.path, "history.jsonl"), "utf8")
      .trim()
      .split("\n");
    return JSON.parse(lines.at(-1) as string) as { lane: string; slot: string };
  };
  mkdirSync(join(state.path, "bin"));
  for (const name of ["bun", "bunx", "tsc", "swift", "git"]) {
    writeFileSync(join(state.path, "bin", name), "#!/bin/sh\nexit 0\n", {
      mode: 0o755,
    });
  }

  expect(runCmd(["git", "push", "--force-with-lease"]).lane).toBe("push");
  expect(runCmd(["bunx", "tsc", "--noEmit"]).lane).toBe("light");
  expect(runCmd(["bun", "x", "--bun", "tsc", "--noEmit"]).lane).toBe("light");
  expect(runCmd(["bun", "test", "--isolate", "a.test.ts"]).lane).toBe("light");
  expect(
    runCmd(["bun", "test", "--timeout", "30000", "a.test.ts", "b.test.ts"]).lane
  ).toBe("light");
  expect(
    runCmd(["bun", "test", "a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts"])
      .lane
  ).toBe("light");
  expect(runCmd(["bun", "test", "apps/server/src/"]).lane).toBe("default");
  expect(runCmd(["bun", "test", "--parallel=8", "a.test.ts"]).lane).toBe(
    "light"
  );
  expect(runCmd(["bun", "test", "--parallel=8", "apps/server/src/"]).lane).toBe(
    "default"
  );
  expect(
    runCmd([
      "bun",
      "test",
      ...Array.from({ length: 11 }, (_, i) => `t${i}.test.ts`),
    ]).lane
  ).toBe("default");
  expect(runCmd(["swift", "test", "--package-path", "Kit"], "sim").lane).toBe(
    "default"
  );
});

test("heavy-history-bounded-across-lanes: trim keeps concurrent completions", async () => {
  using state = testWorkspace();
  writeFileSync(
    join(state.path, "history.jsonl"),
    `${new Array(2201).fill('{"at":0}').join("\n")}\n`
  );
  const jobs = ["light", "sim", "release"].map((lane) =>
    Bun.spawn(["bash", "tools/heavy.sh", "true"], {
      env: {
        ...process.env,
        HEAVY_HELD: "",
        HEAVY_LANE: lane,
        LIFE_TOOLS_STATE: state.path,
      },
      stderr: "pipe",
      stdout: "pipe",
    })
  );
  expect(await Promise.all(jobs.map((job) => job.exited))).toEqual([0, 0, 0]);
  const rows = readFileSync(join(state.path, "history.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(rows.length).toBeLessThanOrEqual(2002);
  expect(
    rows
      .slice(-3)
      .map((row) => row.lane)
      .sort()
  ).toEqual(["light", "release", "sim"]);
});
