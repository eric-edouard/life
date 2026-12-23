import type { Database } from "bun:sqlite";

import { z } from "zod";

import type { Reminder } from "../../agent-service-reads/reminder-reads";
import {
  isRingOver,
  openRemindersOf,
  reminderById,
  ReminderLater,
  zoneOfReminder,
} from "../../agent-service-reads/reminder-reads";
import {
  nextRingOf,
  ReminderSchedule,
  ScheduleFields,
  WallTime,
  zonedAt,
} from "../../agent-service-reads/reminder-schedule";
import { clock, MIN, SECOND } from "../../core/clock";
import { newId } from "../../core/hash";
import { notDone } from "../../core/refused";
import { isTimeZone } from "../../core/time-zone";
import { writing } from "../store/agent-service-writes";
import { insertReminder, updateReminder } from "../store/reminder-writes";
import { finishRing, putOffRing, reminderLineOf } from "./reminders";

// What the main session writes of his reminders, on his words (`change_reminder`): set, change, stop, and his answer in
// words. Ringing is `reminders.ts`'s, by code.

const Minutes = z.number().positive().max(5_256_000);
const When = ScheduleFields.extend({
  at: WallTime.optional().describe(
    "Its first time as the clock shows it there, YYYY-MM-DDTHH:MM"
  ),
  between: ScheduleFields.shape.between.describe(
    "With minute or hour: only between these hours each day, starting again at the first"
  ),
  days: ScheduleFields.shape.days.describe(
    "Only on these days of the week; with monthDays, both (the first Monday: mon and 1 to 7)"
  ),
  inMinutes: Minutes.optional().describe(
    "Instead of `at`, for a duration he said: this long from now"
  ),
  monthDays: ScheduleFields.shape.monthDays.describe(
    "Only on these days of the month; -1 is the last"
  ),
  times: ScheduleFields.shape.times.describe(
    "With day, week, month or year: several times on each day, HH:MM"
  ),
  until: ScheduleFields.shape.until.describe("No ring after this"),
});
type When = z.infer<typeof When>;

export const ReminderChange = z.strictObject({
  action: z.enum(["set", "change", "done", "later", "skip", "stop"]),
  later: ReminderLater.optional().describe(
    "What Later means for it, from his words and what it is about: {minutes} or {at: HH:MM}. Default 10 minutes"
  ),
  reminder: z
    .string()
    .max(40)
    .optional()
    .describe("Its id (`rem_…`), as his reminders list it; all but `set`"),
  ringAgainMinutes: z
    .int()
    .min(1)
    .nullable()
    .optional()
    .describe("Unanswered, it rings again every so many minutes; null: once"),
  said: z.string().trim().min(1).max(2000).describe("His exact words"),
  staleMinutes: z
    .int()
    .min(1)
    .nullable()
    .optional()
    .describe(
      "Unanswered so long after its time, it no longer matters: it leaves the thread, and a missed one is not rung; null: it waits for him"
    ),
  when: When.optional().describe(
    "When it rings (`set`, `change`), or when it comes back (`later`, `at` or `inMinutes` alone)"
  ),
  words: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .optional()
    .describe("What it says when it rings, to him, in his language"),
  zone: z
    .string()
    .max(80)
    .nullable()
    .optional()
    .describe(
      "Only when its time belongs to a place (a flight, a call there): that IANA zone; null or left out: wherever he is"
    ),
});
export type ReminderChange = z.infer<typeof ReminderChange>;

const DEFAULT_LATER: ReminderLater = { minutes: 10 };

const instantIn = (minutes: number, now: Date) =>
  new Date(now.getTime() + minutes * MIN).toISOString();

/** The schedule he meant: a duration becomes an instant, or the wall time it falls on when it repeats by days. */
const scheduleOf = (
  { inMinutes, at, ...when }: When,
  zone: string,
  now: Date
): ReminderSchedule => {
  if (at !== undefined && inMinutes !== undefined) {
    throw notDone("give `at` or `inMinutes`, not both.");
  }
  const unit = when.every?.unit;
  const isByTheClock = unit === "minute" || unit === "hour";
  if (at === undefined && inMinutes === undefined && !when.every) {
    throw notDone("say when it rings: `at` or `inMinutes`.");
  }
  if (at === undefined && inMinutes === undefined && !isByTheClock && !when.times) {
    throw notDone("say the time of day: `at` or `times`.");
  }
  const instant = instantIn(inMinutes ?? 0, now);
  const start =
    at ??
    (unit === undefined || isByTheClock
      ? instant
      : zonedAt(instant, zone)
          .toPlainDateTime()
          .toString({ smallestUnit: "minute" }));
  const schedule = ReminderSchedule.safeParse({
    ...when,
    at: start,
    // Times alone start today, those still ahead.
    ...(at === undefined && inMinutes === undefined && when.times
      ? { at: `${start.slice(0, 10)}T00:00` }
      : {}),
  });
  if (!schedule.success) {
    throw notDone(schedule.error.issues.map((i) => i.message).join("; "));
  }
  return schedule.data;
};

const checkedZone = (zone: string | null | undefined) => {
  if (zone !== null && zone !== undefined && !isTimeZone(zone)) {
    throw notDone(`no time zone ${zone}.`);
  }
  return zone;
};

const refuseIfNeverRings = (
  schedule: ReminderSchedule,
  zone: string,
  now: Date
) => {
  if (!nextRingOf(schedule, zone, zonedAt(now, zone))) {
    throw notDone(
      `that never rings: it is ${zonedAt(now, zone).toPlainDateTime().toString({ smallestUnit: "minute" })} there now.`
    );
  }
};

/** "In 20 minutes" asked again under this is a retry; "in 5 and in 6 minutes" are two. */
const RETRY_WITHIN_MS = 30 * SECOND;

function setReminder(
  db: Database,
  c: ReminderChange,
  said: string,
  askedEntry: number | null,
  now: Date
): string {
  if (c.words === undefined || c.when === undefined) {
    throw notDone("a new reminder needs `words` and `when`.");
  }
  const zone = checkedZone(c.zone) ?? null;
  const here = zoneOfReminder({ zone });
  const schedule = scheduleOf(c.when, here, now);
  refuseIfNeverRings(schedule, here, now);
  // Asked again in the same words (a retry): the one already there.
  const same = openRemindersOf(db).find(
    (r) =>
      r.words === c.words &&
      r.zone === zone &&
      r.asked_entry === askedEntry &&
      JSON.stringify({ ...r.schedule, at: "" }) ===
        JSON.stringify({ ...schedule, at: "" }) &&
      Math.abs(Date.parse(r.schedule.at) - Date.parse(schedule.at)) <
        RETRY_WITHIN_MS
  );
  if (same) {
    return same.id;
  }
  const id = newId("rem");
  insertReminder(db, {
    again_minutes: c.ringAgainMinutes ?? null,
    asked_entry: askedEntry,
    created_at: now.toISOString(),
    id,
    last: zonedAt(now, here),
    later: c.later ?? DEFAULT_LATER,
    said,
    schedule,
    stale_minutes: c.staleMinutes ?? null,
    words: c.words,
    zone,
  });
  return id;
}

const isStanding = (r: Reminder, now: Date) =>
  r.entry_id !== null &&
  (r.answered === null || r.answered === "later") &&
  !isRingOver(r, now);

/** Changes what he named and keeps the rest. A new time leaves the ring standing now behind; an ended one is put back. */
function editReminder(
  db: Database,
  r: Reminder,
  c: ReminderChange,
  said: string,
  now: Date
) {
  const zone = c.zone === undefined ? r.zone : (checkedZone(c.zone) ?? null);
  const here = zoneOfReminder({ zone });
  const isRetimed = c.when !== undefined || zone !== r.zone;
  const schedule = c.when ? scheduleOf(c.when, here, now) : r.schedule;
  const isNothingNamed =
    c.words === undefined &&
    c.later === undefined &&
    c.ringAgainMinutes === undefined &&
    c.staleMinutes === undefined;
  const isPutBack =
    r.state !== "open" || (r.answered === "done" && isNothingNamed);
  // Its ring he had answered waits for him again; without one, there must be a time left.
  const waitsAgain = isPutBack && !isRetimed && r.entry_id !== null;
  if (isRetimed || (r.state !== "open" && !waitsAgain)) {
    refuseIfNeverRings(schedule, here, now);
  }
  updateReminder(db, r.id, {
    again_minutes:
      c.ringAgainMinutes === undefined ? r.again_minutes : c.ringAgainMinutes,
    later: c.later ?? r.later,
    revision: r.revision + 1,
    said,
    schedule,
    stale_minutes:
      c.staleMinutes === undefined ? r.stale_minutes : c.staleMinutes,
    words: c.words ?? r.words,
    zone,
    ...(isRetimed || r.state !== "open" ? { last: zonedAt(now, here) } : {}),
    ...(isPutBack ? { ended_at: null, state: "open" as const } : {}),
    ...(waitsAgain ? { answered: null } : {}),
    ...(isRetimed
      ? {
          again_at: null,
          ...(isStanding(r, now) ? { answered: "moved" as const } : {}),
        }
      : {}),
  });
}

const DONE_LINES = {
  change: "Reminder changed",
  done: "Reminder done",
  later: "Reminder put off",
  set: "Reminder set",
  skip: "Next reminder skipped",
  stop: "Reminder stopped",
} as const;

/** How many of its next times the answer names, so what Life says of it is read, never worked out. */
const NEXT_SHOWN = 3;

const nextTimesOf = (r: Reminder) => {
  const out: string[] = [];
  let last = r.last;
  while (r.state === "open" && out.length < NEXT_SHOWN) {
    const next = nextRingOf(r.schedule, zoneOfReminder(r), last);
    if (!next) {
      break;
    }
    out.push(next.toString({ smallestUnit: "minute" }));
    last = next;
  }
  return out;
};

/**
 * Applies his words to one reminder: what it is now, its next times, and its receipt line (`what`). `before`, on a
 * change, is what it was, so his "put it back" can be done.
 */
export function changeReminder(
  db: Database,
  c: ReminderChange,
  said: string,
  askedEntry: number | null
) {
  return writing(db, () => {
    const now = clock();
    const before =
      c.reminder === undefined ? undefined : reminderById(db, c.reminder);
    let id: string;
    if (c.action === "set") {
      id = setReminder(db, c, said, askedEntry, now);
    } else {
      if (!before) {
        throw notDone(
          `no reminder ${c.reminder ?? "named"}: his reminders are listed with his words.`
        );
      }
      id = before.id;
      answerInWords(db, before, c, said, now);
    }
    const r = reminderById(db, id);
    if (!r) {
      throw notDone("the reminder is gone.");
    }
    return {
      result: {
        ...reminderLineOf(r),
        nextTimes: nextTimesOf(r),
        ...(c.action === "change" && before
          ? { before: reminderLineOf(before) }
          : {}),
        ...(c.action === "set" || c.action === "change"
          ? {
              tellHim:
                "In one line, exactly what it will do, from `nextTimes`, and that his computer must be on for it to ring.",
            }
          : {}),
      },
      what: `${DONE_LINES[c.action]}: ${r.words}`,
    };
  });
}

function answerInWords(
  db: Database,
  r: Reminder,
  c: ReminderChange,
  said: string,
  now: Date
) {
  const zone = zoneOfReminder(r);
  if (c.action === "change") {
    editReminder(db, r, c, said, now);
    return;
  }
  if (c.action === "stop") {
    if (r.state !== "stopped") {
      updateReminder(db, r.id, {
        again_at: null,
        ended_at: now.toISOString(),
        revision: r.revision + 1,
        state: "stopped",
      });
    }
    return;
  }
  if (r.state !== "open") {
    throw notDone("it has ended: `change` puts it back.");
  }
  const next = nextRingOf(r.schedule, zone, r.last);
  if (c.action === "skip") {
    if (!next) {
      throw notDone("it has no next time.");
    }
    const after = nextRingOf(r.schedule, zone, next);
    updateReminder(db, r.id, {
      last: next,
      revision: r.revision + 1,
      ...(after || isStanding(r, now)
        ? {}
        : { ended_at: now.toISOString(), state: "done" as const }),
    });
    return;
  }
  if (c.action === "done" && r.schedule.every === undefined) {
    finishRing(db, { ...r, last: next ?? r.last }, now);
    return;
  }
  if (!isStanding(r, now)) {
    throw notDone(
      "no ring of it waits for his answer: `skip` passes over its next time, `change` moves it."
    );
  }
  if (c.action === "done") {
    finishRing(db, r, now);
    return;
  }
  putOffRing(
    db,
    r,
    now,
    c.when === undefined ? undefined : laterFrom(c.when, zone, now)
  );
}

const laterFrom = (when: When, zone: string, now: Date): string => {
  const { every, ...once } = when;
  if (every !== undefined) {
    throw notDone("`later` is one time: `change` moves the reminder itself.");
  }
  const at = nextRingOf(scheduleOf(once, zone, now), zone, zonedAt(now, zone));
  if (!at) {
    throw notDone("that time has passed.");
  }
  return at.toInstant().toString();
};
