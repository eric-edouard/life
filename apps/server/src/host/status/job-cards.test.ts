import { describe, expect, test } from "bun:test";
import { MIN } from "../../core/clock";
import { setSettings, settings } from "../../core/settings";
import { jobCards } from "./job-cards";

describe("status job-cards", (): void => {
  test("host-backup-verification-status: an unverified snapshot never replaces the last verified time", (): void => {
    const before = settings().backup;
    setSettings({ backup: { repository: "/tmp/made-up" } });
    const now = Date.parse("2026-12-10T10:00:00Z");
    try {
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
      expect(jobCards(status, now)[0]).toMatchObject({
        at: status.backup.verifiedAt,
        headline: "Backup couldn't be verified.",
        tone: "bad",
      });
      expect(
        jobCards({ ...status, backup: { okAt: status.backup.okAt } }, now)[0]
      ).toMatchObject({
        headline: "Backup hasn't been verified recently.",
        tone: "warn",
      });
    } finally {
      setSettings({ backup: before ?? null });
    }
  });
  test("host-job-failure-and-stuck-status: approved words distinguish a failed task, repeated failure and a still-running task", (): void => {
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
    expect(headline("failed")).toBe("A background task stopped unexpectedly.");
    expect(headline("failed", 3)).toBe("A background task keeps stopping.");
    expect(headline("stuck", 3)).toBe(
      "A background task is taking longer than expected."
    );
  });
});
