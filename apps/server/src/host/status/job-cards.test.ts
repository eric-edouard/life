import { describe, expect, test as it } from "bun:test";
import { join } from "node:path";

import { HOUR, MIN } from "../../core/clock";
import { writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { setSettings, settings } from "../../core/settings";
import { JOB_FAILURE_LOOP } from "../health/job-status";
import { jobCards } from "./job-cards";
import { lifeStatus } from "./life";

const checkedAt = Date.parse("2026-12-10T10:00:00Z");
/** Runs with a made-up backup repository set, then puts his setting back. */
const withBackupOn = (run: () => void): void => {
  const before = settings().backup;
  setSettings({ backup: { repository: "/tmp/made-up" } });
  try {
    run();
  } finally {
    setSettings({ backup: before ?? null });
  }
};

describe("status job-cards", (): void => {
  it("host-backup-verification-status: an unverified snapshot never replaces the last verified time", (): void => {
    withBackupOn((): void => {
      const status = {
        backup: {
          okAt: "2026-12-10T09:00:00Z",
          snapshot: "new-unverified",
          verifiedAt: "2026-12-09T09:00:00Z",
          verifiedSnapshot: "verified",
          verifyError: "a private path",
        },
        jobs: [],
      };
      expect(jobCards(status, checkedAt)[0]).toMatchObject({
        at: status.backup.verifiedAt,
        headline: "Backup couldn't be verified.",
        tone: "bad",
      });
      expect(
        jobCards(
          { ...status, backup: { okAt: status.backup.okAt } },
          checkedAt
        )[0]
      ).toMatchObject({
        headline: "Backup hasn't been verified recently.",
        tone: "warn",
      });
    });
  });
});

describe("status backup card", (): void => {
  it('backup-failed-run-not-green: a failed snapshot within 48 h of the last verified one is not "verified"', (): void => {
    withBackupOn((): void => {
      const backup = {
        error: "a private path",
        verifiedAt: "2026-12-10T09:00:00Z",
      };
      expect(jobCards({ backup, jobs: [] }, checkedAt)[0]).toMatchObject({
        at: backup.verifiedAt,
        headline: "The last backup didn't finish.",
        tone: "warn",
      });
    });
  });
});

describe("status job-cards failures", (): void => {
  it("host-job-failure-and-stuck-status: approved words distinguish a failed task, repeated failure and a still-running task", (): void => {
    const base = {
      every: MIN,
      lastError: "private stderr",
      lastFailedAt: "2026-12-10T10:00:00Z",
      name: "internal-job-name",
      pid: 123,
      startedAt: undefined,
      timeout: MIN,
    };
    const headline = (
      state: "failed" | "off" | "ok" | "running" | "stuck",
      consecutiveFailures = 1
    ) =>
      jobCards(
        { backup: null, jobs: [{ ...base, consecutiveFailures, state }] },
        0
      ).find((c) => c.id === "background-tasks")?.headline;
    expect(headline("failed")).toBeUndefined();
    expect(headline("failed", 2)).toBeUndefined();
    expect(headline("failed", JOB_FAILURE_LOOP)).toBe(
      "A background task keeps stopping."
    );
    // night-cut-short-is-seen: each restart starts the night again, so it is running whenever it is read.
    expect(headline("running", JOB_FAILURE_LOOP)).toBe(
      "A background task keeps stopping."
    );
    expect(headline("running", 2)).toBeUndefined();
    expect(headline("off", JOB_FAILURE_LOOP)).toBeUndefined();
    expect(headline("stuck", JOB_FAILURE_LOOP)).toBe(
      "A background task is taking longer than expected."
    );
  });
});

it("screen-words-missing-setup: a job waiting for his permission is no stopping task, and hides none that is", () => {
  const job = (name: string, over: object = {}) => ({
    consecutiveFailures: JOB_FAILURE_LOOP,
    every: MIN,
    name,
    pid: 123,
    state: "failed" as const,
    timeout: MIN,
    ...over,
  });
  const waiting = job("screen-words", { missingSetup: "screen_recording" });
  const headlines = (...jobs: ReturnType<typeof job>[]) =>
    jobCards({ backup: null, jobs }, 0)
      .filter((c) => c.id === "background-tasks")
      .map((c) => c.headline);
  expect(headlines(waiting)).toEqual([]);
  expect(headlines(waiting, job("watch.poll"))).toEqual([
    "A background task keeps stopping.",
  ]);
  // The same job failing otherwise is a real failure.
  expect(headlines(job("screen-words"))).toEqual([
    "A background task keeps stopping.",
  ]);
});

const nightSnapshotFixture = async () => {
  const now = new Date("2026-12-10T10:31:00Z");
  const retiredFailures = 10;
  const longAfterNightHours = 9;
  const base = { every: MIN, pid: process.pid, timeout: MIN };
  const rows = [
    { name: "nightly", startedAt: "2026-12-10T10:00:00Z" },
    { name: "backup", startedAt: "2026-12-10T10:00:00Z" },
    { name: "watch.poll", startedAt: "2026-12-10T10:29:59Z" },
    {
      name: "chat-sync.sync",
      consecutiveFailures: 1,
      lastFailedAt: now.toISOString(),
    },
    {
      name: "removed.job",
      consecutiveFailures: retiredFailures,
      lastFailedAt: now.toISOString(),
    },
  ];
  for (const row of rows) {
    writeJson(join(LIFE_STATE_DIR, "jobs", `${row.name}.json`), {
      ...base,
      ...row,
    });
  }
  writeJson(join(LIFE_STATE_DIR, "jobs", "chat-sync.sync.json"), {
    ...base,
    name: "chat-sync.sync",
    startedAt: "2026-12-10T10:30:15Z",
  });
  const idle = await lifeStatus(now);
  writeJson(join(LIFE_STATE_DIR, "jobs", "chat-sync.sync.json"), {
    ...base,
    name: "chat-sync.sync",
    consecutiveFailures: 1,
    lastFailedAt: now.toISOString(),
  });
  return { now, idle, longAfterNightHours, snapshot: await lifeStatus(now) };
};
describe("night job snapshot", (): void => {
  it("host-night-snapshot-no-false-alert: 31 minutes into a night, idle polls, one restart failure and retired jobs are not red", async (): Promise<void> => {
    const { now, idle, longAfterNightHours, snapshot } =
      await nightSnapshotFixture();
    expect(idle.jobs.find((job) => job.name === "chat-sync.sync")?.state).toBe(
      "running"
    );
    expect(snapshot.jobs.map((job) => job.name)).not.toContain("removed.job");
    expect(
      jobCards(snapshot, now.getTime()).filter(
        (card) => card.id === "background-tasks"
      )
    ).toEqual([]);
    const night = snapshot.jobs.find((job) => job.name === "nightly");
    expect(night?.state).toBe("running");
    const late = await lifeStatus(
      new Date(now.getTime() + longAfterNightHours * HOUR)
    );
    expect(
      jobCards(late, now.getTime() + longAfterNightHours * HOUR).find(
        (card) => card.id === "background-tasks"
      )?.headline
    ).toBe("A background task is taking longer than expected.");
  });
});
