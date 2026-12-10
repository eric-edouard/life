// ElevenLabs' credits as the job worker reads them: the plan's level, and the owner's email when they
// fall under 20 % and when they run out. Used up, nothing goes to ElevenLabs (it would answer 202 and
// never transcribe).
import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { transcriptionJobs as jobs, waitsForCredits } from "@voice/db/schema";
import { logChange } from "../change-log";
import type { Config } from "../config";
import { record } from "../events";
import { emailOwner } from "../push/alert";
import { credits } from "./elevenlabs";

interface Credits {
  checkedAt: string;
  limit: number;
  used: number;
}

// Under 20 % of the plan left is "low"; the owner hears of it, and of "out", at most this often.
const CREDITS_LOW_SHARE = 0.2;
const CREDITS_ALERT_EVERY_MS = 12 * 3600 * 1000;
const CREDITS_EMAIL = {
  low: "ElevenLabs credits are under 20 %",
  out: "ElevenLabs credits are used up: what needs Scribe waits",
} as const;
const levelOf = (plan: Credits | null) => {
  if (!plan) {
    return "ok" as const;
  }
  if (plan.used >= plan.limit) {
    return "out" as const;
  }
  return plan.limit - plan.used < plan.limit * CREDITS_LOW_SHARE
    ? ("low" as const)
    : ("ok" as const);
};

export function creditsWatch(
  db: Db,
  config: Config,
  now = () => clock().getTime()
) {
  let plan: Credits | null = null;
  const alerted: Partial<Record<"low" | "out", number>> = {};

  // Reads the plan's credits; the owner gets an email when they fall under 20 % and when they
  // run out, at most once per 12 h each.
  async function check() {
    const read = await credits(config);
    if (!read) {
      return;
    }
    const before = levelOf(plan);
    plan = { ...read, checkedAt: new Date(now()).toISOString() };
    const level = levelOf(plan);
    if (level !== "out") {
      // The blocks waiting for credits go now (after a restart too).
      const due = db
        .update(jobs)
        .set({ error: null, nextAttemptAt: null })
        .where(waitsForCredits())
        .returning({ id: jobs.id })
        .all();
      logChange(
        db,
        "job",
        due.map((j) => j.id)
      );
    }
    if (level === before) {
      return;
    }
    record(db, "elevenlabs.quota", { level, ...read });
    if (
      level === "ok" ||
      now() - (alerted[level] ?? Number.NEGATIVE_INFINITY) <
        CREDITS_ALERT_EVERY_MS
    ) {
      return;
    }
    alerted[level] = now();
    // Sent on its own: nothing waits for its delivery (the tick's work, paid sends).
    emailOwner(config, {
      key: `credits-${level}-${Math.floor(now() / CREDITS_ALERT_EVERY_MS)}`,
      subject: `Life: ${CREDITS_EMAIL[level]}`,
      text: `ElevenLabs: ${read.used} of ${read.limit} credits used. Used up, nothing goes to ElevenLabs until the plan is upgraded or renews: blocks the Mac transcribes alone still complete, the rest wait queued; nothing is lost.`,
    })
      .then((status) => record(db, "elevenlabs.quota_alert", { level, status }))
      .catch((error: unknown) =>
        record(db, "elevenlabs.quota_alert", { error: String(error), level })
      );
  }

  // The first read, done or failed: unread credits count as available, so nothing paid goes
  // before it (jobs.ts `paidSend` and `work`), whoever woke the worker first. Its alert email is
  // not waited for.
  let first: Promise<void> | undefined;
  const checkOnce = () => {
    const run = check();
    first ??= run.catch(() => undefined);
    return run;
  };
  return {
    check: checkOnce,
    // The same promise for every caller: paid sends asked while it runs go on in the order they asked.
    firstRead: () => {
      if (!first) {
        first = check().catch(() => undefined);
      }
      return first;
    },
    level: () => levelOf(plan),
    read: () => plan,
  };
}
