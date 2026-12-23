import type { Database } from "bun:sqlite";

import type {
  Reminder,
  ShownReminder,
} from "../../agent-service-reads/reminder-reads";
import {
  atTimesBefore,
  isPutOff,
  isRingOver,
  LATE_AFTER_MS,
  nextTimeOf,
  openRemindersOf,
  reminderById,
  remindersShown,
  zoneOfReminder,
} from "../../agent-service-reads/reminder-reads";
import {
  dueRingOf,
  nextRingOf,
  zonedAt,
} from "../../agent-service-reads/reminder-schedule";
import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { deletionsNow } from "../../memory/corrections/corrections";
import { isReminderRef } from "../../memory/refs/refs";
import type { ReminderAnswer } from "../../wire/main-session-wire";
import type { AgentService } from "../store/agent-service-writes";
import { writing } from "../store/agent-service-writes";
import {
  blankReminders,
  clearRing,
  keepBefore,
  restoreBefore,
  ringReminder,
  updateReminder,
} from "../store/reminder-writes";
import { blankThreadEntries } from "../store/thread-writes";
import { startThreadPushRetries } from "./thread-pushes";

// His reminders ring here, from the tick, by code alone: no model, no turn, so they ring with the AI down, over budget or
// in requests-only mode (docs/glossary.md, "reminder"). What he set is `change-reminder.ts`'s.

type Zoned = Temporal.ZonedDateTime;

const isPastDue = (at: string | null, now: Date): at is string =>
  at !== null && Date.parse(at) <= now.getTime();

/** "09:00", with its day when that is another one. */
const lateLineOf = (due: Zoned, now: Zoned) => {
  const hm = due.toPlainTime().toString({ smallestUnit: "minute" });
  const day = due.toPlainDate().equals(now.toPlainDate())
    ? ""
    : `${due.toPlainDate().toLocaleString("en-GB", { day: "numeric", month: "short", weekday: "short" })}, `;
  return `Late: this was for ${day}${hm}.`;
};

/** What a ring says, in the thread and on his phone. */
const wordsOf = (r: Reminder) =>
  r.line === null ? r.title : `${r.title}\n\n${r.line}`;

/** The last time his Later skipped, or where it stood. `last` is never the clock itself once it rings: that goes back in autumn and when he flies west. */
const lastSkippedOf = (r: Reminder, here: Zoned) =>
  dueRingOf(r.schedule, r.last, here) ?? r.last;

/** Moves reminder `r` on at `now`: rings it when due, once however many times passed, and ends it once nothing is left of it. */
function advance(db: Database, r: Reminder, now: Date): number | undefined {
  const here = zonedAt(now, zoneOfReminder(r));
  // His Later comes first: its schedule's times before that moment are skipped, not rung under it.
  const isHeld = isPutOff(r);
  const scheduled = isHeld ? undefined : dueRingOf(r.schedule, r.last, here);
  const again = isPastDue(r.again_at, now) ? r.again_at : undefined;
  const isStale = (at: string) =>
    r.stale_minutes !== null &&
    Date.parse(at) + r.stale_minutes * MIN <= now.getTime();
  const dueAt = scheduled?.toInstant().toString() ?? again;

  if (
    dueAt !== undefined &&
    !isStale(scheduled ? dueAt : (r.due_at ?? dueAt))
  ) {
    const isLate =
      now.getTime() - Date.parse(dueAt) > LATE_AFTER_MS &&
      (scheduled !== undefined || r.answered === "later");
    return ringReminder(db, r, {
      answer: isLate
        ? `${wordsOf(r)}\n\n${lateLineOf(zonedAt(dueAt, here.timeZoneId), here)}`
        : wordsOf(r),
      next: {
        again_at:
          r.again_minutes === null
            ? null
            : new Date(now.getTime() + r.again_minutes * MIN).toISOString(),
        ...(scheduled
          ? { due_at: dueAt, last: scheduled, since_ring: r.ring + 1 }
          : {}),
        ...(isHeld ? { last: lastSkippedOf(r, here) } : {}),
      },
      now,
    });
  }
  // Missed while asleep, and no longer worth saying: on to the next one, silently.
  if (scheduled || again !== undefined) {
    updateReminder(db, r.id, {
      again_at: null,
      ...(scheduled ? { last: scheduled } : {}),
    });
    return undefined;
  }
  if (r.entry_id !== null && isRingOver(r, now)) {
    clearRing(db, r);
    return undefined;
  }
  if (
    r.again_at === null &&
    (r.entry_id === null || r.answered !== null) &&
    nextRingOf(r.schedule, here.timeZoneId, r.last) === undefined
  ) {
    updateReminder(db, r.id, { ended_at: now.toISOString(), state: "done" });
  }
  return undefined;
}

/** Rings what is due and ends what is over; one that fails never holds the others. */
export function ringDueReminders({ db }: Pick<AgentService, "db">) {
  blankDeletedReminders(db);
  const now = clock();
  let failed: Error | undefined;
  for (const r of openRemindersOf(db)) {
    try {
      const entry = advance(db, r, now);
      if (entry !== undefined) {
        log("agent-service.reminder", { id: r.id, ok: true, ring: r.ring + 1 });
        // Not waited for: a slow push never holds the tick.
        startThreadPushRetries(db, entry);
      }
    } catch (error) {
      failed ??= error instanceof Error ? error : new Error(String(error));
    }
  }
  // The tick says it once a day (`runPhases`), and tries again at the next.
  if (failed) {
    throw failed;
  }
}

/** The reminders his deletion names, stopped and blanked, with the ring of theirs on the thread. */
export const blankDeletedReminders = (db: Database) => {
  const ids = [...deletionsNow().refs].filter(isReminderRef);
  if (ids.length === 0) {
    return;
  }
  const at = clock().toISOString();
  writing(db, () => {
    const entries = blankReminders(db, ids, at).flatMap((r) => r.entry ?? []);
    blankThreadEntries(db, entries, [], at);
  });
};

/** Later with no moment said: an hour. */
export const LATER_MINUTES = 60;

/** The ring standing now put off to `at`. */
export const putOffRing = (db: Database, r: Reminder, at: string) =>
  updateReminder(db, r.id, {
    again_at: at,
    answered: "later",
    answered_at: clock().toISOString(),
    due_at: at,
  });

/** Reminder `r` stopped. `again_at` stays: put back, his Later still holds. */
export const stopReminder = (db: Database, r: Reminder, now: Date) => {
  if (r.state !== "stopped") {
    updateReminder(db, r.id, {
      ended_at: now.toISOString(),
      revision: r.revision + 1,
      state: "stopped",
    });
  }
};

/**
 * Takes back his newest change or answer: `before`, or why not. Put back on its old time, or a repeating one after a stop, it
 * goes on from now: what it missed was his choice. An old time that has passed, with no ring to answer, is refused.
 */
const undoNewest = (
  db: Database,
  r: Reminder,
  before: string,
  now: Date
): string | undefined => {
  const back = atTimesBefore(r, before);
  const zone = zoneOfReminder(back);
  const last = lastSkippedOf(back, zonedAt(now, zone));
  const isRetimed =
    back.zone !== r.zone ||
    JSON.stringify(back.schedule) !== JSON.stringify(r.schedule);
  if (
    isRetimed &&
    r.entry_id === null &&
    nextRingOf(back.schedule, zone, last) === undefined
  ) {
    return LATER_PASSED;
  }
  restoreBefore(db, r.id);
  if (isRetimed || (r.state === "stopped" && r.schedule.every !== undefined)) {
    updateReminder(db, r.id, { last });
  }
  return undefined;
};

/** The ring standing now done: a repeating reminder waits for its next time, another is over. */
export const finishRing = (db: Database, r: Reminder, now: Date) => {
  const zone = zoneOfReminder(r);
  // Done while put off: the times his Later skipped stay skipped.
  const last =
    r.answered === "later" ? lastSkippedOf(r, zonedAt(now, zone)) : r.last;
  const next = nextRingOf(r.schedule, zone, last);
  updateReminder(db, r.id, {
    again_at: null,
    answered: "done",
    answered_at: now.toISOString(),
    last,
    ...(next ? {} : { ended_at: now.toISOString(), state: "done" }),
  });
};

const REMINDER_GONE = "This reminder is gone.";
const CHANGED = "This reminder changed since. Open Life to see it.";
const LATER_PASSED = "That time has passed.";
const RANG_AGAIN = "It rang again since. Answer the new one.";

/** Whether his Undo saw the answer standing now. His phone's clock keeps an instant to a millisecond or so. */
const isAnswerSeen = (r: Reminder, seen: string | undefined) =>
  r.answered_at === null || seen === undefined
    ? r.answered_at === null && seen === undefined
    : Math.abs(Date.parse(r.answered_at) - Date.parse(seen)) <= 1;

/**
 * His tap on a reminder, from his phone alone: why it was refused, or nothing once it stands. Safe to repeat: the
 * same answer to the same ring changes nothing the second time (a Later naming another moment moves it), and one to a ring since replaced by the next time's is over.
 */
export const answerReminder = (
  db: Database,
  { answer, answeredAt, at, id, minutes, revision, ring }: ReminderAnswer
): string | undefined =>
  writing(db, () => {
    const r = reminderById(db, id);
    if (!r || ring > r.ring) {
      return REMINDER_GONE;
    }
    const now = clock();
    if (answer === "undo") {
      // Sent again after its answer was lost: it stands.
      if (r.before === null && r.revision === revision + 1) {
        return undefined;
      }
      if (
        r.before === null ||
        r.revision !== revision ||
        r.ring !== ring ||
        !isAnswerSeen(r, answeredAt)
      ) {
        return CHANGED;
      }
      return undoNewest(db, r, r.before, now);
    }
    if (answer === "stop") {
      if (r.state === "stopped") {
        return undefined;
      }
      if (r.revision !== revision) {
        return CHANGED;
      }
      keepBefore(db, id);
      stopReminder(db, r, now);
      return undefined;
    }
    if (r.entry_id === null) {
      return CHANGED;
    }
    if (
      ring < r.since_ring ||
      (ring === r.ring && r.answered === answer && at === undefined)
    ) {
      return undefined;
    }
    if (answer === "done" && (r.answered === "done" || r.state === "stopped")) {
      return undefined;
    }
    if (r.revision !== revision || r.state !== "open") {
      return CHANGED;
    }
    if (answer === "later") {
      if (ring < r.ring) {
        return RANG_AGAIN;
      }
      if ((r.answered ?? "later") !== "later" || isRingOver(r, now)) {
        return CHANGED;
      }
      const due =
        at === undefined
          ? now.getTime() + (minutes ?? LATER_MINUTES) * MIN
          : Date.parse(at);
      if (due <= now.getTime()) {
        return LATER_PASSED;
      }
      const again = new Date(due).toISOString();
      // Sent twice: Undo still puts back what stood before the first.
      if (again === r.again_at && isPutOff(r)) {
        return undefined;
      }
      keepBefore(db, id);
      putOffRing(db, r, again);
      return undefined;
    }
    keepBefore(db, id);
    finishRing(db, r, now);
    return undefined;
  });

/** `answerReminder` as his phone hears it, with the reminder as it now stands: a row on an old page gets no other read. None: it is gone. */
export const tapReminder = (
  db: Database,
  tap: ReminderAnswer
): { done: boolean; reminder: ShownReminder | null; why?: string } => {
  const why = answerReminder(db, tap);
  const reminder = remindersShown(db, [tap.id], "", clock()).at(0) ?? null;
  return { done: why === undefined, reminder, why };
};

/** Reminder `r` as the main session is told of it: what it says, when it rings next, and how its last ring stands. */
export const reminderLineOf = (r: Reminder) => {
  const next = r.state === "open" ? nextTimeOf(r) : undefined;
  const wallOf = (z: Zoned) =>
    `${z.toPlainDateTime().toString({ smallestUnit: "minute" }).replace("T", " ")} ${z.toLocaleString("en-GB", { weekday: "short" })} (${z.timeZoneId})`;
  return {
    id: r.id,
    title: r.title,
    ...(r.line === null ? {} : { line: r.line }),
    said: r.said,
    schedule: r.schedule,
    zone: r.zone ?? "where he is",
    ...(r.again_minutes === null
      ? {}
      : { ringsAgainEveryMinutes: r.again_minutes }),
    ...(r.stale_minutes === null
      ? {}
      : { stopsMatteringAfterMinutes: r.stale_minutes }),
    state: r.state,
    ...(next ? { next: wallOf(next) } : {}),
    ...(r.entry_id === null
      ? {}
      : {
          lastRing: {
            answer: r.answered ?? "waiting for his answer",
            entry: r.entry_id,
          },
        }),
  };
};
