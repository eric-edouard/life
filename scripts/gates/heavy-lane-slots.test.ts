import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testWorkspace } from "../shared/test-workspace";

// heavy.sh looks again every 2 s while it waits; here every 0.1 s (it reads LIFE_HEAVY_POLL), so the waits stay short.
process.env.LIFE_HEAVY_POLL = "0.1";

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
