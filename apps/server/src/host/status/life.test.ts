import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { DAY, HOUR, MIN } from "../../core/clock";
import { writeJson } from "../../core/files";
import { log } from "../../core/log";
import { LIFE_STATE_DIR } from "../../core/paths";
import { systemZone } from "../../core/platform";
import { voiceServer } from "../../test-data/store-fixtures";
import { declaredJobCount } from "../health/job-status";
import { LIFE_STATUS_TOOLS } from "../http/tools/life-status-tools";
import { lifeStatus } from "./life";

test("the status reads only read: no write, log, model call, action or send", async () => {
  const source = (
    await Promise.all(
      [
        "../../memory/reads/changes.ts",
        "../../memory/runs/run-log.ts",
        "life.ts",
      ].map((f) => Bun.file(join(import.meta.dir, f)).text())
    )
  ).join("\n");
  for (const banned of [
    "Bun.write",
    "appendFile",
    "writeFile",
    "log(",
    "askOnce",
    "changeAskedTodoItem",
    "sendReport",
    "Bun.spawn",
    "locked(",
  ]) {
    expect(source).not.toContain(banned);
  }
  // git only reads: log and show.
  for (const m of source.matchAll(/git\(\w+, \[\s*"([a-z-]+)"/g)) {
    expect(["log", "show"]).toContain(m[1] as string);
  }
});

test("the status's time zone is the Mac's read now, never the process's own (a long-running server keeps the zone it started in)", async () => {
  const was = process.env.TZ;
  // The process in another zone than the Mac's, as a server started before a move is.
  process.env.TZ =
    systemZone() === "Pacific/Kiritimati"
      ? "Africa/Lagos"
      : "Pacific/Kiritimati";
  try {
    expect((await lifeStatus(new Date())).timeZone).toBe(systemZone() ?? "UTC");
  } finally {
    if (was === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = was;
    }
  }
});

// Regression case: status-phone-uploads.
test("status-phone-uploads: the status passes on each phone's upload report from the voice server's /status/live, as data", async () => {
  const uploads = {
    failedJobs: 2,
    failing: true,
    heardThrough: "2026-03-02T09:00:00.000Z",
    heavyWorkAllowed: false,
    lastErrorStatus: 503,
    storedThrough: "2026-03-02T10:00:00.000Z",
    unsentSeconds: 640,
  };
  const server = voiceServer({
    "/status/live": () => ({
      phoneHeartbeats: [
        {
          build: { device: "Pixel 9" },
          observedAt: "2026-03-02T10:02:00.000Z",
        },
        {
          backlog: { pages: 12 },
          build: { device: "iPhone18,3" },
          focus: true,
          observedAt: "2026-03-02T10:01:00.000Z",
          uploads,
        },
      ],
    }),
  });
  // Past the voice server's cached status, which other reads may have filled.
  const timer = spyOn(performance, "now").mockReturnValue(
    performance.now() + DAY
  );
  try {
    expect((await lifeStatus(new Date())).capture.phones).toEqual([
      {
        backlog: null,
        model: "Pixel 9",
        observedAt: "2026-03-02T10:02:00.000Z",
        uploads: null,
      },
      {
        backlog: { pages: 12 },
        model: "iPhone18,3",
        observedAt: "2026-03-02T10:01:00.000Z",
        uploads,
      },
    ]);
  } finally {
    timer.mockRestore();
    server.close();
  }
});

test("status-names-what-needs-a-look: read_life_status names the running, stuck and failing jobs and counts the rest, never a job with no record as healthy, and `full` returns the whole", async () => {
  const now = Date.now();
  const at = (ago: number) => new Date(now - ago).toISOString();
  const base = { every: MIN, pid: process.pid, timeout: MIN };
  const dir = join(LIFE_STATE_DIR, "jobs");
  rmSync(dir, { force: true, recursive: true });
  const jobs = [
    { name: "watch.poll", lastOkAt: at(MIN) },
    { name: "watch.icons", isOff: true },
    { name: "watch.files", consecutiveFailures: 2, lastFailedAt: at(MIN) },
    { name: "nightly", startedAt: at(MIN) },
    { name: "todo.pull", startedAt: at(HOUR) },
  ];
  for (const job of jobs) {
    writeJson(join(dir, `${job.name}.json`), { ...base, ...job });
  }
  // A run's id is its start instant; the step starts after its night, and ends before it.
  const idOf = (ago: number) => at(ago).replaceAll(":", "-");
  const night = idOf(1000);
  const extract = idOf(500);
  log("run.start", { run: night, step: "memory.nightly" });
  log("run.start", { run: extract, step: "memory.extract" });
  log("run.end", { run: extract, step: "memory.extract" });
  log("run.end", { outcome: "ok", run: night, step: "memory.nightly" });

  const tool = LIFE_STATUS_TOOLS.find((t) => t.name === "read_life_status");
  const read = async (input: { full?: boolean }) =>
    (await tool?.run(input as never, {} as never)) as never;
  const brief = (await read({})) as {
    jobs: { needLook: { name: string; state: string }[] } & Record<
      string,
      unknown
    >;
    nightly: { latest: Record<string, unknown> };
  };
  expect(brief.jobs.needLook.map((j) => [j.name, j.state]).sort()).toEqual([
    ["nightly", "running"],
    ["todo.pull", "stuck"],
    ["watch.files", "failed"],
  ]);
  expect(brief.jobs).toMatchObject({
    off: 1,
    ok: 1,
    unknown: declaredJobCount - jobs.length,
  });
  expect(brief.nightly.latest).not.toHaveProperty("children");
  const full = (await read({ full: true })) as {
    jobs: unknown[];
    nightly: { latest: { children?: string[] } };
  };
  expect(full.jobs).toHaveLength(jobs.length);
  expect(full.nightly.latest.children).toHaveLength(1);
});
