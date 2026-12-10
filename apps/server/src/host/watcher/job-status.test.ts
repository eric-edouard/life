import { expect, test } from "bun:test";
import { type JobStatus, jobStateOf, supervisedJob } from "./job-status";
import { WATCH_JOBS } from "./watch-jobs";

test("host-jobs-no-overlap: pending work skips a tick and retries after settlement", async () => {
  let status: JobStatus | undefined;
  let calls = 0;
  let now = "2026-10-26T12:00:00.000Z";
  const pending = Promise.withResolvers<void>();
  const job = supervisedJob(
    {
      every: 60_000,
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
  expect(status?.startedAt).toBeNull();
  expect(status?.lastOkAt).toBe(now);
  await job.run();
  expect(calls).toBe(2);
});

test("host-job-inventory: every timed job has one name, cadence and status timeout", () => {
  expect(new Set(WATCH_JOBS.map((job) => job.name)).size).toBe(
    WATCH_JOBS.length
  );
  for (const job of WATCH_JOBS) {
    expect(job.every).toBeGreaterThan(0);
    expect(job.timeout).toBeGreaterThan(0);
    expect(job.timeout).toBeLessThanOrEqual(job.every);
  }
});

test("host-job-off-is-not-success: disabled work records off without starting or claiming a successful run", async () => {
  let status: JobStatus | undefined;
  const job = supervisedJob(
    {
      every: 1000,
      isOn: () => false,
      name: "test.off",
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

test("host-job-domain-protocol: direct operations preserve arguments, results and thrown errors while retaining failed outcomes", async () => {
  let status: JobStatus | undefined;
  const failure = new Error("domain failure");
  const job = supervisedJob(
    {
      every: 1000,
      failureOf: (result) => (result.failed ? "reported failure" : undefined),
      name: "test.operation",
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
  expect(await job.perform(0)).toEqual({ failed: 0 });
  expect(await job.perform(1)).toEqual({ failed: 1 });
  expect(status?.lastError).toBe("reported failure");
  expect(status && jobStateOf(status, Date.parse("2026-12-10T10:00:00Z"))).toBe(
    "failed"
  );
  await expect(job.perform(-1)).rejects.toBe(failure);
  expect(status?.lastError).toBe("domain failure");
});

test("host-job-failure-and-stuck-status: failure is retained independently of a later success", async () => {
  let status: JobStatus | undefined;
  const failures = [new Error("permission missing")];
  let now = "2026-10-26T12:00:00.000Z";
  const job = supervisedJob(
    {
      every: 60_000,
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
  expect(status?.lastError).toBe("permission missing");
  expect(status?.lastFailedAt).toBe(now);
  now = "2026-10-26T12:01:00.000Z";
  await job.run();
  expect(status?.lastOkAt).toBe(now);
  expect(status?.lastError).toBe("permission missing");
});

test("host-job-failure-and-stuck-status: a pending promise becomes stuck within its interval without another writer", () => {
  const status: JobStatus = {
    every: 60_000,
    name: "watch.done-seen",
    pid: 123,
    startedAt: "2026-12-10T10:00:00Z",
    timeout: 60_000,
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
