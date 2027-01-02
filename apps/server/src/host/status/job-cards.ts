import { HOUR } from "../../core/clock";
import { isOn } from "../../core/outputs";
import { localTime } from "../../memory/time/zone-store";
import type { Card } from "../health/card";
import { firstOf } from "../health/card";
import { JOB_FAILURE_LOOP } from "../health/job-status";
import type { lifeStatus } from "./life";

type Backup = Awaited<ReturnType<typeof lifeStatus>>["backup"];

/** The Backup card: a failed verification, then a failed run, then an old verification, before "verified". */
const backupCardOf = (backup: Backup, now: number): Card => {
  const isOverdue =
    backup?.verifiedAt === undefined ||
    backup.verifiedAt === "" ||
    now - Date.parse(backup.verifiedAt) > 48 * HOUR;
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
      Boolean(backup?.error),
      {
        headline: "The last backup didn't finish.",
        tone: "warn",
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
        headline:
          backup?.verifiedAt !== undefined && backup.verifiedAt !== ""
            ? localTime(backup.verifiedAt)
            : "",
        tone: "ok",
        word: "verified",
      },
    ]
  );
  return {
    at: backup?.verifiedAt,
    group: "outputs",
    id: "backup",
    name: "Backup",
    ...health,
    headline: health.headline ?? "",
  };
};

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
    cards.push(backupCardOf(backup, now));
  }
  const failed = jobs.find(
    (job) =>
      job.state === "stuck" ||
      // Running again hides nothing: a job each restart cuts short is always running when read.
      (job.state !== "off" &&
        // Nothing stopped: it waits for his step, which broken setup says itself (`screenCheckOf`).
        job.missingSetup === undefined &&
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
      word: failed.state === "stuck" ? "stuck" : "failed",
    });
  }
  return cards;
};
