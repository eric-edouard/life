import { describe, expect, test as it } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { HOUR, MIN, SECOND } from "../../core/clock";
import { writeJson } from "../../core/files";
import { recentEvents } from "../../core/log";
import { LIFE_STATE_DIR } from "../../core/paths";
import type { JobStatus } from "./job-status";
import {
  JOB_FAILURE_LOOP,
  jobStateOf,
  readJobStatuses,
  supervisedJob,
} from "./job-status";
import { WATCH_JOBS } from "./watch-jobs";

describe("job overlap", (): void => {
  it("host-jobs-no-overlap: pending work skips a tick and retries after settlement", async (): Promise<void> => {
    let status: JobStatus | undefined;
    let calls = 0;
    let now = "2026-10-26T12:00:00.000Z";
    const pending = Promise.withResolvers<void>();
    const job = supervisedJob(
      {
        every: MIN,
        name: "watch.done-seen",
        run: () => {
          calls += 1;
          return pending.promise;
        },
      },
      {
        now: () => now,
        read: () => status,
        write: (value) => {
          status = { ...value };
        },
      }
    );
    const first = job.run();
    await job.run();
    expect(calls).toBe(1);
    expect(status?.startedAt).toBe(now);
    now = "2026-10-26T12:03:00.000Z";
    await job.run();
    expect(calls).toBe(1);
    pending.resolve();
    await first;
    expect(status?.startedAt).toBeUndefined();
    expect(status?.lastOkAt).toBe(now);
    await job.run();
    expect(calls).toBe(2);
  });

  it("host-job-inventory: every timed job has one name, cadence and status timeout", (): void => {
    expect(new Set(WATCH_JOBS.map((job) => job.name)).size).toBe(
      WATCH_JOBS.length
    );
    for (const job of WATCH_JOBS) {
      expect(job.every).toBeGreaterThan(0);
      expect(job.timeout).toBeGreaterThan(0);
    }
  });
});

describe("job switches", (): void => {
  it("host-job-off-is-not-success: disabled work records off without starting or claiming a successful run", async (): Promise<void> => {
    let status: JobStatus | undefined;
    const job = supervisedJob(
      {
        every: SECOND,
        isOn: () => false,
        name: "watch.voice-naming",
        run: () => {
          throw new Error("must not run");
        },
      },
      {
        now: () => "2026-12-10T10:00:00Z",
        read: () => status,
        write: (next) => {
          status = next;
        },
      }
    );
    await job.perform();
    expect(status?.lastOkAt).toBeUndefined();
    expect(status && jobStateOf(status, 0)).toBe("off");
  });
});

describe("job results", (): void => {
  it("host-job-domain-protocol: direct operations preserve arguments, results and thrown errors while retaining failed outcomes", async (): Promise<void> => {
    let status: JobStatus | undefined;
    const failure = new Error("domain failure");
    const job = supervisedJob(
      {
        every: SECOND,
        failureOf: (result) => (result.failed ? "reported failure" : undefined),
        name: "backfill",
        run: (value: number) => {
          if (value < 0) {
            throw failure;
          }
          return { failed: value };
        },
      },
      {
        now: () => "2026-12-10T10:00:00Z",
        read: () => status,
        write: (next) => {
          status = { ...next };
        },
      }
    );
    expect(await job.perform(0)).toStrictEqual({ failed: 0 });
    expect(await job.perform(1)).toStrictEqual({ failed: 1 });
    expect(status?.lastError).toBe("reported failure");
    expect(
      status && jobStateOf(status, Date.parse("2026-12-10T10:00:00Z"))
    ).toBe("failed");
    await expect(job.perform(-1)).rejects.toBe(failure);
    expect(status?.lastError).toBe("domain failure");
  });
});

describe("job failure history", (): void => {
  it("host-job-failure-and-stuck-status: failure is retained independently of a later success", async (): Promise<void> => {
    let status: JobStatus | undefined;
    const failures = [new Error("permission missing")];
    let now = "2026-10-26T12:00:00.000Z";
    const job = supervisedJob(
      {
        every: MIN,
        name: "watch.access-seen",
        run: () => {
          const failure = failures.shift();
          if (failure) {
            throw failure;
          }
        },
      },
      {
        now: () => now,
        read: () => status,
        write: (value) => {
          status = { ...value };
        },
      }
    );
    await job.run();
    expect(status).toMatchObject({
      lastError: "permission missing",
      lastFailedAt: now,
    });
    now = "2026-10-26T12:01:00.000Z";
    await job.run();
    expect(status?.lastOkAt).toBe(now);
    expect(status?.lastError).toBe("permission missing");
  });
});

describe("stuck jobs", (): void => {
  it("requests-push-in-health: the job that pushes his requests is in the health read, and one pass of arrivals is not stuck at five minutes", (): void => {
    const startedAt = "2026-12-10T10:00:00Z";
    const names = ["watch.requests_for_owner", "watch.arrivals"];
    const fileOf = (name: string) =>
      join(LIFE_STATE_DIR, "jobs", `${name}.json`);
    for (const name of names) {
      writeJson(fileOf(name), {
        consecutiveFailures: name === "watch.arrivals" ? 0 : JOB_FAILURE_LOOP,
        every: MIN,
        lastFailedAt: startedAt,
        name,
        pid: process.pid,
        ...(name === "watch.arrivals" ? { startedAt } : {}),
        timeout: MIN,
      });
    }
    const states = new Map(
      readJobStatuses(Date.parse("2026-12-10T10:07:00Z")).map((job) => [
        job.name,
        job.state,
      ])
    );
    for (const name of names) {
      rmSync(fileOf(name));
    }
    expect(states.get("watch.requests_for_owner")).toBe("failed");
    expect(states.get("watch.arrivals")).toBe("running");
  });

  it("host-model-job-timeouts: a style refresh 30 seconds into model work is running, not stuck", (): void => {
    const style = WATCH_JOBS.find((job) => job.name === "watch.style-refresh");
    if (style === undefined) {
      throw new Error("style refresh is declared");
    }
    writeJson(join(LIFE_STATE_DIR, "jobs", `${style.name}.json`), {
      every: style.every,
      name: style.name,
      pid: process.pid,
      startedAt: "2026-12-10T10:00:00Z",
      timeout: style.every,
    });
    expect(
      readJobStatuses(Date.parse("2026-12-10T10:00:30Z")).find(
        (job) => job.name === style.name
      )?.state
    ).toBe("running");
    expect(style.timeout).toBe(HOUR / 2);
    // watch-embed-has-a-budget: a long first embed pass is not stuck at its ten-minute tick.
    for (const name of ["watch.describe", "watch.embed"]) {
      expect(WATCH_JOBS.find((job) => job.name === name)?.timeout).toBe(
        HOUR / 2
      );
    }
  });
  it("file-jobs-in-health: the jobs a changed file starts are in the health read", (): void => {
    const names = ["todo.pull", "watch.today", "watch.withdraw"];
    const fileOf = (name: string) =>
      join(LIFE_STATE_DIR, "jobs", `${name}.json`);
    for (const name of names) {
      writeJson(fileOf(name), {
        every: MIN,
        name,
        pid: process.pid,
        timeout: MIN,
      });
    }
    const listed = new Set(readJobStatuses().map((job) => job.name));
    for (const name of names) {
      rmSync(fileOf(name));
    }
    expect(names.filter((name) => !listed.has(name))).toEqual([]);
  });
  it("host-job-failure-and-stuck-status: a pending promise becomes stuck within its interval without another writer", (): void => {
    const status: JobStatus = {
      every: MIN,
      name: "watch.done-seen",
      pid: 123,
      startedAt: "2026-12-10T10:00:00Z",
      timeout: MIN,
    };
    expect(
      jobStateOf(status, Date.parse("2026-12-10T10:00:59Z"), () => true)
    ).toBe("running");
    expect(
      jobStateOf(status, Date.parse("2026-12-10T10:01:00Z"), () => true)
    ).toBe("stuck");
    expect(
      jobStateOf(status, Date.parse("2026-12-10T10:00:01Z"), () => false)
    ).toBe("failed");
    expect(status.startedAt).toBe("2026-12-10T10:00:00Z");
  });
});

const HEALTHY_TICKS = 1000;
const FAILED_TICKS = 10;
const hotJobFixture = () => {
  const writes: JobStatus[] = [];
  const failures: Error[] = [];
  let now = 0;
  const job = supervisedJob(
    {
      every: SECOND,
      name: "chat-sync.typing",
      onFailure: () => undefined,
      run: () => {
        const failure = failures.at(0);
        if (failure) {
          throw failure;
        }
      },
    },
    {
      now: () => {
        now += SECOND;
        return new Date(now).toISOString();
      },
      read: () => undefined,
      write: (status) => {
        writes.push({ ...status });
      },
    }
  );
  const ticks = async (remaining: number): Promise<void> => {
    if (remaining === 0) {
      return;
    }
    await job.run();
    await ticks(remaining - 1);
  };
  return { writes, failures, job, ticks };
};

describe("hot job health", (): void => {
  it("host-hot-job-health-transitions: healthy one-second ticks do not rewrite health files", async (): Promise<void> => {
    const { failures, ticks, writes, job } = hotJobFixture();
    await ticks(HEALTHY_TICKS);
    expect(writes).toHaveLength(1);
    failures.push(new Error("typing failed"));
    await ticks(FAILED_TICKS);
    expect([writes.length, writes.at(-1)?.consecutiveFailures]).toEqual([
      JOB_FAILURE_LOOP + 1,
      JOB_FAILURE_LOOP,
    ]);
    failures.pop();
    await job.run();
    expect(writes).toHaveLength(JOB_FAILURE_LOOP + 2);
    expect(writes.at(-1)).toMatchObject({
      consecutiveFailures: 0,
      startedAt: undefined,
    });
  });

  it("host-hot-job-overrun-keeps-guard: a real overrun is persisted while the hot run still holds its guard", async (): Promise<void> => {
    const pending = {
      done: Promise.withResolvers<void>(),
      overrun: Promise.withResolvers<void>(),
    };
    const observed: { status?: JobStatus; calls: number } = { calls: 0 };
    const job = supervisedJob(
      {
        every: SECOND,
        name: "chat-sync.typing",
        timeout: 1,
        run: () => {
          observed.calls += 1;
          return pending.done.promise;
        },
      },
      {
        now: () => "2026-12-10T10:00:00Z",
        read: () => undefined,
        write: (next) => {
          observed.status = { ...next };
          if (next.startedAt) {
            pending.overrun.resolve();
          }
        },
      }
    );
    const running = job.run();
    await pending.overrun.promise;
    expect(
      observed.status &&
        jobStateOf(
          observed.status,
          Date.parse("2026-12-10T10:00:01Z"),
          () => true
        )
    ).toBe("stuck");
    await job.run();
    expect(observed.calls).toBe(1);
    pending.done.resolve();
    await running;
    expect(observed.status?.startedAt).toBeUndefined();
  });
});

describe("job bookkeeping", (): void => {
  it("chat-sync-outage-logs-once: a quiet job logs an outage's first failure, then again only after a recovery", async (): Promise<void> => {
    const outcomes = [false, false, false, true, false, false];
    const job = supervisedJob(
      {
        every: 30 * SECOND,
        isQuietWhileFailing: true,
        name: "chat-sync.reach",
        run: () => {
          if (outcomes.shift() !== true) {
            throw new Error("made-up homeserver outage");
          }
        },
      },
      {
        now: () => "2026-12-10T10:00:00Z",
        read: () => undefined,
        write: () => undefined,
      }
    );
    while (outcomes.length > 0) {
      await job.run();
    }
    expect(
      (await recentEvents(1, "run.error")).filter(
        (e) => e.step === "chat-sync.reach"
      )
    ).toHaveLength(2);
  });

  it("job-status-write-never-blocks-run: a status file that cannot be written still lets the job run and keeps its result", async (): Promise<void> => {
    let runs = 0;
    const job = supervisedJob(
      {
        every: HOUR,
        name: "watch.pictures",
        run: () => {
          runs += 1;
          return "ran";
        },
      },
      {
        now: () => "2026-12-10T10:00:00Z",
        read: () => undefined,
        write: () => {
          throw new Error("disk full");
        },
      }
    );
    expect(await job.run()).toStrictEqual({ ok: true, value: "ran" });
    expect(runs).toBe(1);
  });
});
