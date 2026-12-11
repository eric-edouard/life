import { HOUR } from "../../core/clock";
import { isOn } from "../../core/outputs";
import { localTime } from "../../memory/time/zone-store";
import { JOB_FAILURE_LOOP } from "../watcher/job-status";
import type { Card } from "./card";
import { firstOf } from "./card";
import type { lifeStatus } from "./life";

/** Health records stay detailed on the wire; status cards show only Life's approved words. */
export const jobCards = (
  {
    backup,
    jobs,
  }: Pick<Awaited<ReturnType<typeof lifeStatus>>, "backup" | "jobs">,
  now: number
): Card[] => {
  const cards: Card[] = [];
  if (isOn("backup")) {
    const isOverdue =
      !backup?.verifiedAt || now - Date.parse(backup.verifiedAt) > 48 * HOUR;
    const health = firstOf(
      [
        Boolean(backup?.verifyError),
        {
          headline: "Backup couldn't be verified.",
          tone: "bad",
          word: "failed",
        },
      ],
      [
        isOverdue,
        {
          headline: "Backup hasn't been verified recently.",
          tone: "warn",
          word: "unverified",
        },
      ],
      [
        true,
        {
          headline: backup?.verifiedAt ? localTime(backup.verifiedAt) : "",
          tone: "ok",
          word: "verified",
        },
      ]
    );
    cards.push({
      at: backup?.verifiedAt,
      group: "outputs",
      id: "backup",
      name: "Backup",
      ...health,
      headline: health.headline ?? "",
    });
  }
  const failed = jobs.find(
    (job) =>
      job.state === "stuck" ||
      (job.state === "failed" &&
        (job.consecutiveFailures ?? 0) >= JOB_FAILURE_LOOP)
  );
  if (failed) {
    cards.push({
      at: failed.lastFailedAt ?? failed.startedAt,
      group: "capture",
      headline:
        failed.state === "stuck"
          ? "A background task is taking longer than expected."
          : "A background task keeps stopping.",
      id: "background-tasks",
      name: "Life",
      tone: "bad",
      word: failed.state,
    });
  }
  return cards;
};
