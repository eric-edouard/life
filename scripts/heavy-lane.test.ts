import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testWorkspace } from "./test-workspace";

// heavy.sh looks again every 2 s while it waits; here every 0.1 s (it reads LIFE_HEAVY_POLL), so the waits stay short.
process.env.LIFE_HEAVY_POLL = "0.1";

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

// Regression case: heavy-default-three-slots. Gate jobs on stdin, not elapsed build times.
function queuedJob(state: string, lane = "") {
  return Bun.spawn(
    ["bash", "tools/heavy.sh", "sh", "-c", "echo READY; read -r finish"],
    {
      env: {
        ...process.env,
        HEAVY_HELD: "",
        HEAVY_LANE: lane,
        HEAVY_PRIORITY: "",
        LIFE_TOOLS_STATE: state,
        PATH: `${state}/bin:${process.env.PATH ?? ""}`,
      },
      stderr: "pipe",
      stdin: "pipe",
      stdout: "pipe",
      timeout: 20_000,
    }
  );
}

async function readUntil(stream: ReadableStream<Uint8Array>, text: string) {
  const reader = stream.getReader();
  let output = "";
  try {
    while (!output.includes(text)) {
      // biome-ignore lint/performance/noAwaitInLoops: wait for the job's explicit readiness or waiting signal
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      output += new TextDecoder().decode(value);
    }
  } finally {
    reader.releaseLock();
  }
  expect(output).toContain(text);
}

function memoryShims(state: string, free = 75, swap = 0) {
  mkdirSync(join(state, "bin"), { recursive: true });
  writeFileSync(
    join(state, "bin/memory_pressure"),
    `#!/bin/sh\necho 'System-wide memory free percentage: ${free}%'\n`,
    { mode: 0o755 }
  );
  writeFileSync(
    join(state, "bin/sysctl"),
    `#!/bin/sh\necho 'total = 0M used = ${swap}M free = 0M'\n`,
    { mode: 0o755 }
  );
}

async function finishJob(job: ReturnType<typeof queuedJob>) {
  job.stdin.write("done\n");
  job.stdin.end();
  const code = await job.exited;
  if (code !== 0) {
    throw new Error(
      `job exited ${code}: ${await new Response(job.stderr).text()}`
    );
  }
}

test("heavy-default-three-slots: three default jobs run together and a fourth waits", async () => {
  using state = testWorkspace();
  memoryShims(state.path);
  const jobs: ReturnType<typeof queuedJob>[] = [];
  try {
    for (let i = 0; i < 3; i += 1) {
      const job = queuedJob(state.path);
      jobs.push(job);
      // biome-ignore lint/performance/noAwaitInLoops: establish acquisition order before queuing the next job
      await readUntil(job.stdout, "READY");
    }
    const fourth = queuedJob(state.path);
    jobs.push(fourth);
    await readUntil(fourth.stderr, "slots=3, slot=check.lock, holder=");
    expect(jobs.slice(0, 3).every((job) => job.exitCode === null)).toBe(true);
    await finishJob(jobs[1] as ReturnType<typeof queuedJob>);
    await readUntil(fourth.stdout, "READY");
    await Promise.all(
      [jobs[0], jobs[2], fourth].map((job) =>
        finishJob(job as ReturnType<typeof queuedJob>)
      )
    );
    const history = readFileSync(join(state.path, "history.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { slot: string });
    expect(history.map((entry) => entry.slot).sort()).toEqual([
      "check.lock",
      "check.lock.2",
      "check.lock.2",
      "check.lock.3",
    ]);
  } finally {
    for (const job of jobs) {
      job.kill();
    }
    await Promise.all(jobs.map((job) => job.exited));
  }
}, 30_000);

test("land drains every default slot before starting", async () => {
  using state = testWorkspace();
  memoryShims(state.path);
  const jobs: ReturnType<typeof queuedJob>[] = [];
  try {
    for (let i = 0; i < 3; i += 1) {
      const job = queuedJob(state.path);
      jobs.push(job);
      // biome-ignore lint/performance/noAwaitInLoops: establish slot order
      await readUntil(job.stdout, "READY");
    }
    const land = queuedJob(state.path, "land");
    jobs.push(land);
    await readUntil(land.stderr, "slot=check.lock,");
    await finishJob(jobs[0] as ReturnType<typeof queuedJob>);
    await readUntil(land.stderr, "slot=check.lock.2,");
    await finishJob(jobs[1] as ReturnType<typeof queuedJob>);
    await readUntil(land.stderr, "slot=check.lock.3,");
    await finishJob(jobs[2] as ReturnType<typeof queuedJob>);
    await readUntil(land.stdout, "READY");
    await finishJob(land);
  } finally {
    for (const job of jobs) {
      job.kill();
    }
    await Promise.all(jobs.map((job) => job.exited));
  }
}, 30_000);

for (const [label, free, swap] of [
  ["low memory", 9, 0],
  ["high swap", 75, 20_001],
] as const) {
  test(`default slots still block on ${label}`, async () => {
    using state = testWorkspace();
    memoryShims(state.path, free, swap);
    // A holder in slot 1 must not hide the guard while two slots are free.
    mkdirSync(join(state.path, "check.lock"));
    writeFileSync(join(state.path, "check.lock/pid"), `${process.pid}\n`);
    const job = queuedJob(state.path);
    try {
      await readUntil(job.stderr, "guard=mem/swap/release/land");
      memoryShims(state.path);
      await readUntil(job.stdout, "READY");
      await finishJob(job);
    } finally {
      job.kill();
      await job.exited;
    }
  }, 30_000);
}

test("heavy.sh passes bun run check through unqueued before preflight, and queues once LIFE_CHECK_PREFLIGHT_DONE=1", () => {
  using state = testWorkspace();
  const bin = join(state.path, "bin");
  mkdirSync(bin);
  const fakeBun = join(bin, "bun");
  writeFileSync(
    fakeBun,
    '#!/bin/sh\necho "held=$HEAVY_HELD delegated=$HEAVY_DELEGATED"\n',
    { mode: 0o755 }
  );
  // Fill all 3 default slots with our live pid so any queued job would block.
  for (const lock of ["check.lock", "check.lock.2", "check.lock.3"]) {
    mkdirSync(join(state.path, lock));
    writeFileSync(join(state.path, lock, "pid"), `${process.pid}\n`);
  }
  const envBase = {
    ...process.env,
    HEAVY_DELEGATED: "1",
    HEAVY_HELD: "",
    HEAVY_LANE: "",
    LIFE_TOOLS_STATE: state.path,
    PATH: `${bin}:${process.env.PATH ?? ""}`,
  };
  const passThrough = Bun.spawnSync(
    ["bash", "tools/heavy.sh", "bun", "run", "check"],
    {
      env: { ...envBase, LIFE_CHECK_PREFLIGHT_DONE: "" },
      timeout: 10_000,
    }
  );
  expect(passThrough.exitCode).toBe(0);
  expect(passThrough.stdout.toString().trim()).toBe("held= delegated=");

  const queued = Bun.spawnSync(
    ["bash", "tools/heavy.sh", "bun", "run", "check"],
    {
      env: {
        ...envBase,
        HEAVY_LANE: "release",
        LIFE_CHECK_PREFLIGHT_DONE: "1",
      },
      timeout: 10_000,
    }
  );
  expect(queued.exitCode).toBe(0);
  expect(queued.stdout.toString().trim()).toBe("held=1 delegated=1");
});
