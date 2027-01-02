import type { Database } from "bun:sqlite";

import type {
  Reminder,
  ShownReminder,
} from "../../agent-service-reads/reminder-reads";
import {
  dueBefore,
  isAwaitingEvent,
  isPutOff,
  isRingOver,
  LATE_AFTER_MS,
  openRemindersOf,
  reminderById,
  reminderPushIdOf,
  remindersShown,
  skipCursorOf,
  skipOf,
  zoneOfReminder,
} from "../../agent-service-reads/reminder-reads";
import { phonesHolding } from "../../agent-service-reads/reminder-ringing";
import {
  dueRingOf,
  isJudgedSchedule,
  nextRingOf,
  zonedAt,
} from "../../agent-service-reads/reminder-schedule";
import { clock, MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { recordRung } from "../../host/connector/reminder-ringing-writes";
import { deletionsNow } from "../../memory/corrections/corrections";
import { isReminderRef } from "../../memory/refs/refs";
import type { ReminderAnswer } from "../../wire/main-session-wire";
import {
  forgetReminderEvents,
  syncReminderWait,
} from "../assignments/reminder-assignment";
import type { AgentService } from "../store/agent-service-writes";
import { saveCursor, writing } from "../store/agent-service-writes";
import {
  blankReminders,
  clearRing,
  keepBefore,
  ringReminder,
  updateReminder,
} from "../store/reminder-writes";
import { blankThreadEntries } from "../store/thread-entry-maintenance";
import { oweRemovals } from "../store/thread-push-queue";
import {
  againAfter,
  finishRing,
  lastSkippedOf,
  LATER_MINUTES,
  LATER_PASSED,
  putOffRing,
  reminderWordsOf,
  stopReminder,
  tellRingingPhones,
  undoNewest,
} from "./reminder-state";
import { startThreadPushRetries } from "./thread-pushes";

// His reminders ring here, from the tick, by code alone: no model, no turn, so they ring with the AI down, over budget or
// in requests-only mode (docs/glossary.md, "reminder"). Shared state transitions & formatting live in `reminder-state.ts`;
// what he set is `change-reminder.ts`'s; one that waits for an event or a good moment is told by `settle-reminder.ts`.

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

/** The schedule's time to ring now, if code is to ring it: from a judged one's time on a turn looks (`settle-reminder.ts`), and code only lets it go once it no longer matters. */
const codeRungOf = (r: Reminder, due: Zoned, now: Date) =>
  isJudgedSchedule(r.schedule) &&
  (r.stale_minutes === null ||
    due.epochMilliseconds + r.stale_minutes * MIN > now.getTime())
    ? undefined
    : due;

/** With nothing to ring: passes over what was missed, clears a ring that is over, ends a reminder with nothing ahead. */
function settleUnrung(
  db: Database,
  r: Reminder,
  now: Date,
  zone: string,
  scheduled: Zoned | undefined,
  again: string | undefined
) {
  // Missed while asleep, and no longer worth saying: on to the next one, silently.
  if (scheduled || again !== undefined) {
    updateReminder(db, r.id, {
      again_at: null,
      ...(scheduled ? { last: scheduled } : {}),
    });
    return;
  }
  if (r.entry_id !== null && isRingOver(r, now)) {
    clearRing(db, r);
    return;
  }
  if (
    r.again_at === null &&
    !isAwaitingEvent(r) &&
    (r.entry_id === null || r.answered !== null) &&
    nextRingOf(r.schedule, zone, r.last) === undefined
  ) {
    updateReminder(db, r.id, { ended_at: now.toISOString(), state: "done" });
  }
}

/** Moves reminder `r` on at `now`: rings it when due, once however many times passed, and ends it once nothing is left of it. */
function advance(db: Database, r: Reminder, now: Date): number | undefined {
  const here = zonedAt(now, zoneOfReminder(r));
  // His Later comes first: its schedule's times before that moment are skipped, not rung under it.
  const isHeld = isPutOff(r);
  const due = isHeld ? undefined : dueRingOf(r.schedule, r.last, here);
  const scheduled = due && codeRungOf(r, due, now);
  const again = isPastDue(r.again_at, now) ? r.again_at : undefined;
  const isStale = (at: string) =>
    r.stale_minutes !== null &&
    Date.parse(at) + r.stale_minutes * MIN <= now.getTime();
  const dueAt = scheduled?.toInstant().toString() ?? again;
  // Set on a phone: it rang there on time, whatever this computer did, so no push to that one and no "late".
  const holders =
    dueAt === undefined ? [] : phonesHolding(r, dueAt, scheduled !== undefined);

  if (
    dueAt !== undefined &&
    !isStale(scheduled ? dueAt : (r.due_at ?? dueAt))
  ) {
    const isLate =
      holders.length === 0 &&
      now.getTime() - Date.parse(dueAt) > LATE_AFTER_MS &&
      (scheduled !== undefined || r.answered === "later");
    const entry = ringReminder(db, r, {
      answer: isLate
        ? `${reminderWordsOf(r)}\n\n${lateLineOf(zonedAt(dueAt, here.timeZoneId), here)}`
        : reminderWordsOf(r),
      next: {
        again_at:
          r.again_minutes === null
            ? null
            : againAfter(dueAt, r.again_minutes, now),
        ...(scheduled
          ? { due_at: dueAt, last: scheduled, since_ring: r.ring + 1 }
          : {}),
        ...(isHeld ? { last: lastSkippedOf(r, here) } : {}),
      },
      now,
    });
    recordRung(entry, holders);
    return entry;
  }
  settleUnrung(db, r, now, here.timeZoneId, scheduled, again);
  return undefined;
}

/** Rings what is due and ends what is over; one that fails never holds the others. */
export function ringDueReminders({ db }: Pick<AgentService, "db">) {
  blankDeletedReminders(db);
  const now = clock();
  let failed: Error | undefined;
  for (const r of openRemindersOf(db)) {
    try {
      const entry = writing(db, () => {
        const rung = advance(db, r, now);
        syncReminderWait(db, r.id);
        return rung;
      });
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
    const gone = blankReminders(db, ids, at);
    const entries = gone.flatMap((r) => [
      ...(r.entry === null ? [] : [r.entry]),
      ...r.unchecked,
    ]);
    blankThreadEntries(db, entries, [], at);
    for (const r of gone) {
      forgetReminderEvents(db, r.id);
      syncReminderWait(db, r.id);
    }
    // Each one's, ringing or not: an iPhone that set its rings itself asks again on this push.
    oweRemovals(
      db,
      gone.map((r) => reminderPushIdOf(r.id)),
      at
    );
  });
};

/** How far a ring's moment on his phone may stand from the one worked out here. */
const PHONE_SLACK = 30 * SECOND;

/**
 * His answer to a ring his phone sounded by itself, for the time `due`: rung here first when the computer was off or has
 * not ticked yet. "stands": nothing left to do; a string: why not.
 */
const rungFor = (
  db: Database,
  r: Reminder,
  { answer, at, due, revision }: ReminderAnswer & { due: string },
  now: Date
): Reminder | "stands" | { why: string } => {
  const dueMs = Date.parse(due);
  if (r.revision !== revision || dueMs > now.getTime() + 5 * MIN) {
    return { why: CHANGED };
  }
  const rang = r.due_at === null ? undefined : Date.parse(r.due_at);
  // A newer ring took its place, or this is the same Later sent again after its moment rang.
  if (rang !== undefined && rang > dueMs + PHONE_SLACK) {
    // Done on the very ring he then put off: it is done, or it would ring again under a "saved".
    const putOffFrom =
      answer === "done" && isPutOff(r) && r.before !== null
        ? dueBefore(r.before)
        : null;
    if (
      putOffFrom !== null &&
      Math.abs(Date.parse(putOffFrom) - dueMs) <= PHONE_SLACK
    ) {
      return r;
    }
    const isSame =
      answer === "done" || (at !== undefined && rang === Date.parse(at));
    return isSame ? "stands" : { why: RANG_AGAIN };
  }
  if (rang === undefined || rang < dueMs - PHONE_SLACK) {
    advance(db, r, new Date(dueMs + PHONE_SLACK));
  }
  return reminderById(db, r.id) ?? { why: REMINDER_GONE };
};

/**
 * Whether he put off the ring for `dueMs` while it still mattered, and this computer holds nothing of it: the tick
 * passed it, or ended the reminder, before his Later arrived. Never one he stopped, or finished at that ring or since.
 */
const isOutrunByTheTick = (r: Reminder, dueMs: number, saidAt: Date) =>
  (r.state !== "open" ||
    r.entry_id === null ||
    r.due_at === null ||
    Date.parse(r.due_at) < dueMs - PHONE_SLACK) &&
  r.state !== "stopped" &&
  !(
    r.answered === "done" &&
    Date.parse(r.answered_at ?? "") >= dueMs - PHONE_SLACK
  ) &&
  (r.stale_minutes === null ||
    saidAt.getTime() < dueMs + r.stale_minutes * MIN);

/** His answer stands over a skip: the row says what he did, never that Life didn't ring. */
const answerOverSkip = (db: Database, r: Reminder) => {
  if (r.entry_id !== null && skipOf(db, r)) {
    saveCursor(db, skipCursorOf(r.entry_id), "undone");
  }
};

const REMINDER_GONE = "This reminder is gone.";
const CHANGED = "This reminder changed since. Open Life to see it.";
const RANG_AGAIN = "It rang again since. Answer the new one.";

/** Whether his Undo saw the answer standing now. His phone's clock keeps an instant to a millisecond or so. */
const isAnswerSeen = (r: Reminder, seen: string | undefined) =>
  r.answered_at === null || seen === undefined
    ? r.answered_at === null && seen === undefined
    : Math.abs(Date.parse(r.answered_at) - Date.parse(seen)) <= 1;

/** `answerReminder`, in its transaction. */
const answerRing = (db: Database, tap: ReminderAnswer): string | undefined => {
  const { answer, answeredAt, at, due, id, minutes, revision } = tap;
  let { ring } = tap;
  let r = reminderById(db, id);
  if (!r || (due === undefined && ring > r.ring)) {
    return REMINDER_GONE;
  }
  const now = clock();
  if (due !== undefined) {
    const rung = rungFor(db, r, { ...tap, due }, now);
    if (rung === "stands") {
      return undefined;
    }
    if ("why" in rung) {
      return rung.why;
    }
    r = rung;
    ({ ring } = rung);
  }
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
  // When he said it: his phone may have kept it until Life was back.
  const saidAt = new Date(
    Math.min(Date.parse(answeredAt ?? now.toISOString()), now.getTime())
  );
  const laterAt =
    at === undefined
      ? now.getTime() + (minutes ?? LATER_MINUTES) * MIN
      : Date.parse(at);
  if (
    answer === "later" &&
    due !== undefined &&
    // A ring Life skipped was never his Done, however late the skip.
    (skipOf(db, r) !== undefined ||
      isOutrunByTheTick(r, Date.parse(due), saidAt))
  ) {
    answerOverSkip(db, r);
    // Kept as the ring he put off, so a Done said on it from another phone finds it.
    updateReminder(db, id, { due_at: due });
    keepBefore(db, id);
    updateReminder(db, id, { ended_at: null, state: "open" });
    putOffRing(db, r, new Date(laterAt).toISOString());
    return undefined;
  }
  // Sent again after its answer was lost: it stands.
  if (answer === "done" && r.answered === "done") {
    answerOverSkip(db, r);
    return undefined;
  }
  // His Later before it reopened it with no row here: his Done of that ring still ends it.
  if (r.entry_id === null && !(due !== undefined && isPutOff(r))) {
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
    if (
      (r.answered ?? "later") !== "later" ||
      (due === undefined && isRingOver(r, saidAt))
    ) {
      return CHANGED;
    }
    // His phone's own Later may have rung there before it could be sent: it rings here at once, unpushed or late.
    if (laterAt <= saidAt.getTime() && due === undefined) {
      return LATER_PASSED;
    }
    const again = new Date(laterAt).toISOString();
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
};

/**
 * His tap on a reminder, from an owner app: why it was refused, or nothing once it stands. Safe to repeat: the
 * same answer to the same ring changes nothing the second time (a Later naming another moment moves it), and one to a ring since replaced by the next time's is over.
 */
export const answerReminder = (
  db: Database,
  tap: ReminderAnswer
): string | undefined =>
  writing(db, () => {
    const before = reminderById(db, tap.id);
    const why = answerRing(db, tap);
    syncReminderWait(db, tap.id, { before });
    return why;
  });

/** `answerReminder` as his phone hears it, with the reminder as it now stands: a row on an old page gets no other read. None: it is gone. */
export const tapReminder = (
  db: Database,
  tap: ReminderAnswer
): { done: boolean; reminder: ShownReminder | null; why?: string } => {
  const why = answerReminder(db, tap);
  if (why === undefined) {
    tellRingingPhones([tap.id]);
  }
  const reminder = remindersShown(db, [tap.id], "", clock()).at(0) ?? null;
  return { done: why === undefined, reminder, why };
};
