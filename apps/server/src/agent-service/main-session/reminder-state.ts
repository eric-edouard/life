import type { Database } from "bun:sqlite";

import { readCursor } from "../../agent-service-reads/agent-service-read";
import type { Reminder } from "../../agent-service-reads/reminder-reads";
import {
  atTimesBefore,
  dueBefore,
  isPutOff,
  nextTimeOf,
  reminderById,
  reminderPushIdOf,
  skipCursorOf,
  skipOf,
  zoneOfReminder,
} from "../../agent-service-reads/reminder-reads";
import { alarmStandingOf } from "../../agent-service-reads/reminder-ringing";
import {
  dueRingOf,
  everyOf,
  isEveryTime,
  isJudgedSchedule,
  isOnEvent,
  nextRingOf,
  zonedAt,
} from "../../agent-service-reads/reminder-schedule";
import { clock, MIN } from "../../core/clock";
import {
  notifyPhone,
  notifyRemovals,
} from "../../phone-push/voice-server-push";
import { saveCursor } from "../store/agent-service-writes";
import {
  restoreBefore,
  unsayOnEntry,
  updateReminder,
} from "../store/reminder-writes";

// Shared reminder state transitions, phone removal notices, and main-session formatting helpers.
// Used by tick/tap ringing (`reminders.ts`), conversational edits (`change-reminder.ts`),
// judged settlement (`settle-reminder.ts`), and main-session context (`main-session-open-items.ts`).

type Zoned = Temporal.ZonedDateTime;

/** Later with no moment said: an hour. */
export const LATER_MINUTES = 60;

export const LATER_PASSED = "That time has passed.";

/** What a ring says, in the thread and on his phone. */
export const reminderWordsOf = (r: Reminder) =>
  r.line === null ? r.title : `${r.title}\n\n${r.line}`;

/** The last time his Later skipped, or where it stood. `last` is never the clock itself once it rings: that goes back in autumn and when he flies west. */
export const lastSkippedOf = (r: Reminder, here: Zoned) =>
  dueRingOf(r.schedule, r.last, here) ?? r.last;

/** The next ring of one unanswered, on the beat of the one for `due`: a phone ringing by itself counts the same moments. */
export const againAfter = (due: string, minutes: number, now: Date) => {
  const from = Date.parse(due);
  const step = minutes * MIN;
  const beats = Math.floor((now.getTime() - from) / step) + 1;
  return new Date(from + beats * step).toISOString();
};

/**
 * His other iPhones set these reminders' rings too: once something of one stands, the silent push that closes cards takes
 * its notification there and has the phone ask again. Never waited for; an iPhone that gets none asks at its next contact.
 */
export const tellRingingPhones = (ids: readonly string[]) => {
  if (ids.length > 0) {
    void notifyRemovals(ids.map(reminderPushIdOf), notifyPhone);
  }
};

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
export const undoNewest = (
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
    !isOnEvent(back.schedule) &&
    r.entry_id === null &&
    nextRingOf(back.schedule, zone, last) === undefined
  ) {
    return LATER_PASSED;
  }
  const skip = skipOf(db, r);
  restoreBefore(db, r.id);
  if (
    skip &&
    r.entry_id !== null &&
    reminderById(db, r.id)?.answered === null
  ) {
    unsayOnEntry(db, {
      entry: r.entry_id,
      reminder: r.id,
      words: reminderWordsOf(r),
    });
    saveCursor(db, skipCursorOf(r.entry_id), "undone");
    // Ahead of its time there is nothing to answer yet (`moved`: this ring takes none), and it rings then.
    if (Date.parse(skip.due) > now.getTime()) {
      updateReminder(db, r.id, { answered: "moved" });
    }
  }
  if (
    isRetimed ||
    (r.state === "stopped" && everyOf(r.schedule) !== undefined)
  ) {
    updateReminder(db, r.id, { last });
  }
  return undefined;
};

/** The ring standing now done: a repeating reminder waits for its next time or event, another is over. */
export const finishRing = (db: Database, r: Reminder, now: Date) => {
  const zone = zoneOfReminder(r);
  // Done while put off: the times his Later skipped stay skipped.
  const last =
    r.answered === "later" ? lastSkippedOf(r, zonedAt(now, zone)) : r.last;
  const next = nextRingOf(r.schedule, zone, last);
  // Done while its Later is still ahead: `due_at` goes back to the ring he answered, never past now, or his phone's
  // Done on the next time would look older than a ring that never happened.
  const isAhead =
    isPutOff(r) && r.due_at !== null && Date.parse(r.due_at) > now.getTime();
  // After a second Later, or a change, what was kept before is ahead too.
  const kept = r.before === null ? null : dueBefore(r.before);
  const rang =
    kept !== null && Date.parse(kept) <= now.getTime()
      ? kept
      : now.toISOString();
  updateReminder(db, r.id, {
    again_at: null,
    ...(isAhead ? { due_at: rang } : {}),
    answered: "done",
    answered_at: now.toISOString(),
    last,
    ...(next || isEveryTime(r.schedule)
      ? {}
      : { ended_at: now.toISOString(), state: "done" }),
  });
};

const wallOf = (z: Zoned) =>
  `${z.toPlainDateTime().toString({ smallestUnit: "minute" }).replace("T", " ")} ${z.toLocaleString("en-GB", { weekday: "short" })} (${z.timeZoneId})`;

/** The ring Life skipped, as the main session is told of it: never done by him. */
export const skippedOccurrenceOf = (db: Database, r: Reminder) => {
  const skip = skipOf(db, r);
  return (
    skip && {
      skippedAsAlreadyDone: skip.why,
      wasFor: wallOf(
        Temporal.Instant.from(skip.due).toZonedDateTimeISO(zoneOfReminder(r))
      ),
    }
  );
};

/** Reminder `r` as the main session is told of it: what it says, when it rings next, and how its last ring stands. */
export const reminderLineOf = (db: Database, r: Reminder) => {
  const skipped = skippedOccurrenceOf(db, r);
  const isTakenBack =
    r.answered === "moved" &&
    r.entry_id !== null &&
    readCursor(db, skipCursorOf(r.entry_id)) === "undone";
  const next = r.state === "open" ? nextTimeOf(r) : undefined;
  return {
    id: r.id,
    title: r.title,
    ...(r.line === null ? {} : { line: r.line }),
    ...(r.alarm === 1 && r.state === "open"
      ? { alarm: alarmStandingOf(r) }
      : {}),
    said: r.said,
    schedule: r.schedule,
    zone: r.zone ?? "where he is",
    ...(r.again_minutes === null
      ? {}
      : { ringsAgainEveryMinutes: r.again_minutes }),
    ...(r.sound === null ? {} : { sound: r.sound }),
    ...(r.stale_minutes === null
      ? {}
      : { stopsMatteringAfterMinutes: r.stale_minutes }),
    state: r.state,
    ...(!next
      ? {}
      : isJudgedSchedule(r.schedule) && r.again_at === null
        ? { looksFrom: wallOf(next) }
        : { next: wallOf(next) }),
    ...(skipped ? { lastOccurrence: skipped } : {}),
    ...(r.entry_id === null || skipped || isTakenBack
      ? {}
      : {
          lastRing: {
            answer: r.answered ?? "waiting for his answer",
            entry: r.entry_id,
          },
        }),
  };
};
