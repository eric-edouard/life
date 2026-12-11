import { HOUR } from "../../core/clock";
import { isOn } from "../../core/outputs";
import { localTime } from "../../memory/time/zone-store";
import type { Card } from "./card";
import { firstOf } from "./card";
import type { lifeStatus } from "./life";

const CRASH_LOOP_FAILURES = 3;
const jobFailureHeadlineOf = (state: string): string =>
  state === "stuck"
    ? "A background task is taking longer than expected."
    : "A background task stopped unexpectedly.";

/** Health records stay detailed on the wire; status cards show only Life's approved words. */
export const jobCards = (
  status: Pick<Awaited<ReturnType<typeof lifeStatus>>, "backup" | "jobs">,
  now: number
): Card[] => {
  const cards: Card[] = [];
  const { backup } = status;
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
  const failed = status.jobs.find(
    (job) => job.state === "failed" || job.state === "stuck"
  );
  if (failed) {
    cards.push({
      at: failed.lastFailedAt ?? failed.startedAt,
      group: "capture",
      headline:
        (failed.consecutiveFailures ?? 0) >= CRASH_LOOP_FAILURES &&
        failed.state !== "stuck"
          ? "A background task keeps stopping."
          : jobFailureHeadlineOf(failed.state),
      id: "background-tasks",
      name: "Life",
      tone: "bad",
      word: failed.state,
    });
  }
  return cards;
};
