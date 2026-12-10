import { HOUR } from "../../core/clock";
import { isOn } from "../../core/outputs";
import { localTime } from "../../memory/time/zone-store";
import { type Card, firstOf } from "./card";
import type { lifeStatus } from "./life";

/** Health records stay detailed on the wire; status cards show only Life's approved words. */
export function jobCards(
  status: Pick<Awaited<ReturnType<typeof lifeStatus>>, "backup" | "jobs">,
  now: number
): Card[] {
  const cards: Card[] = [];
  const { backup } = status;
  if (isOn("backup")) {
    const overdue =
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
        overdue,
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
    const headline =
      failed.state === "stuck"
        ? "A background task is taking longer than expected."
        : "A background task stopped unexpectedly.";
    cards.push({
      at: failed.lastFailedAt ?? failed.startedAt,
      group: "capture",
      headline:
        (failed.consecutiveFailures ?? 0) >= 3 && failed.state !== "stuck"
          ? "A background task keeps stopping."
          : headline,
      id: "background-tasks",
      name: "Life",
      tone: "bad",
      word: failed.state,
    });
  }
  return cards;
}
