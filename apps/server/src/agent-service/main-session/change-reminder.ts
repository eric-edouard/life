import type { Database } from "bun:sqlite";

import { z } from "zod";

import type { Reminder } from "../../agent-service-reads/reminder-reads";
import {
  isAwaitingEvent,
  isPutOff,
  isRingOver,
  nextTimeOf,
  openRemindersOf,
  reminderById,
  skipOf,
  zoneOfReminder,
} from "../../agent-service-reads/reminder-reads";
import {
  isAlarmRefused,
  isNeitherAllowed,
  isPhoneRinging,
} from "../../agent-service-reads/reminder-ringing";
import type { ReminderSchedule } from "../../agent-service-reads/reminder-schedule";
import {
  EventSchedule,
  everyOf,
  isEveryTime,
  isJudgedSchedule,
  isOnEvent,
  nextRingOf,
  ScheduleFields,
  TimedSchedule,
  WallTime,
  zonedAt,
} from "../../agent-service-reads/reminder-schedule";
import { clock, MIN, SECOND } from "../../core/clock";
import { newId } from "../../core/hash";
import type { NotificationSound } from "../../core/notification-sound";
import { SoundInput } from "../../core/notification-sound";
import { notDone } from "../../core/refused";
import { isTimeZone } from "../../core/time-zone";
import { meaningFilterRefusalOf } from "../../events/wait-filters";
import { syncReminderWait } from "../assignments/reminder-assignment";
import { writing } from "../store/agent-service-writes";
import {
  insertReminder,
  keepBefore,
  updateReminder,
} from "../store/reminder-writes";
import {
  LATER_MINUTES,
  finishRing,
  putOffRing,
  reminderLineOf,
  skippedOccurrenceOf,
  stopReminder,
  tellRingingPhones,
  undoNewest,
} from "./reminder-state";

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
  everyTime: EventSchedule.shape.everyTime.describe(
    "With `on`, when {{owner}} asks for every time: Life tells {{owner}} at each one {{owner}} meant, until {{owner}} stops it. Left out: at the first alone"
  ),
  inMinutes: Minutes.optional().describe(
    "Instead of `at`, for a duration {{owner}} said: this long from now"
  ),
  look: ScheduleFields.shape.look.describe(
    "Left out: it rings at its time. `good_moment`: no fixed ring, Life picks the moment from then on. `already_done`: it rings at its time unless Life finds it done in {{owner}}'s records"
  ),
  monthDays: ScheduleFields.shape.monthDays.describe(
    "Only on these days of the month; -1 is the last"
  ),
  on: EventSchedule.shape.on
    .optional()
    .describe(
      "Instead of a time, the events it waits for: any of these filters. Use `text_matches` for an exact word, or `meaning` for what is said in any wording or language (may take a few minutes; not with payments or places; combined with `person` or `chat`, both must hold). Life looks at each and tells {{owner}} at the one {{owner}} meant"
    ),
  times: ScheduleFields.shape.times.describe(
    "With day, week, month or year: several times on each day, HH:MM"
  ),
  until: ScheduleFields.shape.until.describe("No ring after this"),
  words: EventSchedule.shape.words
    .optional()
    .describe(
      'With `on`: when it comes, as {{owner}}\'s phone says it under the title, in {{owner}}\'s language: "When Sam writes", "Every time Sam writes"'
    ),
});
type When = z.infer<typeof When>;

export const ReminderChange = z.strictObject({
  action: z.enum(["set", "change", "done", "later", "stop"]),
  alarm: z
    .boolean()
    .optional()
    .describe(
      "True when {{owner}} asks to be woken or for an alarm, or says not to let {{owner}} miss it: it rings on {{owner}}'s iPhone as an alarm, through silent mode and Focus. False: a notification again. Left out: a notification when set, unchanged otherwise"
    ),
  reminder: z
    .string()
    .max(40)
    .optional()
    .describe(
      "Its id (`rem_…`), as {{owner}}'s reminders list it; all but `set`"
    ),
  line: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .nullable()
    .optional()
    .describe(
      "One useful fact under the title, from {{owner}}'s words or what you read (an amount, a place), never a repeat or a time; none: leave it out"
    ),
  ringAgainMinutes: z
    .int()
    .min(1)
    .nullable()
    .optional()
    .describe("Unanswered, it rings again every so many minutes; null: once"),
  said: z.string().trim().min(1).max(2000).describe("{{owner}}'s exact words"),
  sound: SoundInput.nullable()
    .optional()
    .describe(
      `${SoundInput.description}; null or left out when set: {{owner}}'s choice for reminders. An alarm keeps its own`
    ),
  staleMinutes: z
    .int()
    .min(1)
    .nullable()
    .optional()
    .describe(
      "Unanswered so long after its time, it no longer matters: it leaves the thread, and a missed one is not rung; null: it waits for {{owner}}"
    ),
  title: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .optional()
    .describe(
      'What to do, short, to {{owner}}, in {{owner}}\'s language: "Take your vitamins"'
    ),
  when: When.optional().describe(
    "When it rings (`set`, `change`), or when a `later` one comes back: `at` or `inMinutes` alone, an hour when {{owner}} said none"
  ),
  zone: z
    .string()
    .max(80)
    .nullable()
    .optional()
    .describe(
      "Only when its time belongs to a place (a flight, a call there): that IANA zone; null or left out: wherever {{owner}} is"
    ),
});
/** A change as given; `KeptReminderChange`, once its sound is one Life keeps (`keepSound`). */
export type ReminderChange = z.infer<typeof ReminderChange>;
export type KeptReminderChange = Omit<ReminderChange, "sound"> & {
  sound?: NotificationSound | null;
};

const instantIn = (minutes: number, now: Date) =>
  new Date(now.getTime() + minutes * MIN).toISOString();

const checkedSchedule = <T extends ReminderSchedule>(
  schema: z.ZodType<T>,
  input: unknown
): T => {
  const schedule = schema.safeParse(input);
  if (!schedule.success) {
    throw notDone(
      schedule.error.issues
        .map((i) => [...i.path, i.message].join(" "))
        .join("; ")
    );
  }
  return schedule.data;
};

/** The schedule he meant: a duration becomes an instant, or the wall time it falls on when it repeats by days. */
const scheduleOf = (
  { inMinutes, at, everyTime, on, words, ...when }: When,
  zone: string,
  now: Date
): ReminderSchedule => {
  if (on !== undefined || words !== undefined || everyTime) {
    if (
      at !== undefined ||
      inMinutes !== undefined ||
      Object.values<unknown>(when).some((v) => v !== undefined)
    ) {
      throw notDone(
        "`on` goes with `words` and `everyTime` alone: a time is another reminder."
      );
    }
    const parsed = checkedSchedule(EventSchedule, { everyTime, on, words });
    for (const f of parsed.on) {
      const refusal = meaningFilterRefusalOf(f);
      if (refusal !== null) {
        throw notDone(refusal);
      }
    }
    return parsed;
  }
  if (at !== undefined && inMinutes !== undefined) {
    throw notDone("give `at` or `inMinutes`, not both.");
  }
  const unit = when.every?.unit;
  const isByTheClock = unit === "minute" || unit === "hour";
  if (at === undefined && inMinutes === undefined && !when.every) {
    throw notDone("say when it rings: `at` or `inMinutes`.");
  }
  if (
    at === undefined &&
    inMinutes === undefined &&
    !isByTheClock &&
    !when.times
  ) {
    throw notDone("say the time of day: `at` or `times`.");
  }
  const instant = instantIn(inMinutes ?? 0, now);
  const start =
    at ??
    ((unit === undefined && when.look === undefined) || isByTheClock
      ? instant
      : zonedAt(instant, zone)
          .toPlainDateTime()
          .toString({ smallestUnit: "minute" }));
  return checkedSchedule(TimedSchedule, {
    ...when,
    at: start,
    // Times alone start today, those still ahead.
    ...(at === undefined && inMinutes === undefined && when.times
      ? { at: `${start.slice(0, 10)}T00:00` }
      : {}),
  });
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
  if (!isOnEvent(schedule) && !nextRingOf(schedule, zone, zonedAt(now, zone))) {
    throw notDone(
      `that never rings: it is ${zonedAt(now, zone).toPlainDateTime().toString({ smallestUnit: "minute" })} there now.`
    );
  }
};

/** "In 20 minutes" asked again under this is a retry; "in 5 and in 6 minutes" are two. */
const RETRY_WITHIN_MS = 30 * SECOND;

function setReminder(
  db: Database,
  c: KeptReminderChange,
  said: string,
  askedEntry: number | null,
  now: Date
): string {
  if (c.title === undefined || c.when === undefined) {
    throw notDone("a new reminder needs `title` and `when`.");
  }
  const zone = checkedZone(c.zone) ?? null;
  const here = zoneOfReminder({ zone });
  const schedule = scheduleOf(c.when, here, now);
  refuseIfNeverRings(schedule, here, now);
  // Asked again in the same words (a retry): the one already there.
  const same = openRemindersOf(db).find(
    (r) =>
      r.title === c.title &&
      r.zone === zone &&
      r.asked_entry === askedEntry &&
      JSON.stringify({ ...r.schedule, at: "" }) ===
        JSON.stringify({ ...schedule, at: "" }) &&
      (isOnEvent(r.schedule) ||
        isOnEvent(schedule) ||
        Math.abs(Date.parse(r.schedule.at) - Date.parse(schedule.at)) <
          RETRY_WITHIN_MS)
  );
  if (same) {
    return same.id;
  }
  const id = newId("rem");
  insertReminder(db, {
    again_minutes: c.ringAgainMinutes ?? null,
    alarm: c.alarm === true ? 1 : null,
    asked_entry: askedEntry,
    created_at: now.toISOString(),
    id,
    line: c.line ?? null,
    last: zonedAt(now, here),
    said,
    schedule,
    sound: c.sound ?? null,
    stale_minutes: c.staleMinutes ?? null,
    title: c.title,
    zone,
  });
  return id;
}

const isStanding = (r: Reminder, now: Date) =>
  r.entry_id !== null &&
  (r.answered === null || r.answered === "later") &&
  !isRingOver(r, now);

/** Whether a change names nothing but its time or zone. */
const isNothingNamed = (c: KeptReminderChange) =>
  c.title === undefined &&
  c.alarm === undefined &&
  c.line === undefined &&
  c.ringAgainMinutes === undefined &&
  c.sound === undefined &&
  c.staleMinutes === undefined;

/** The zone it keeps after a change. */
const zoneAfter = (r: Reminder, c: KeptReminderChange) =>
  c.zone === undefined ? r.zone : (checkedZone(c.zone) ?? null);

/** The fields a change names, over the reminder's own for the rest. */
const namedFieldsOf = (r: Reminder, c: KeptReminderChange) => ({
  again_minutes:
    c.ringAgainMinutes === undefined ? r.again_minutes : c.ringAgainMinutes,
  ...(c.alarm === undefined ? {} : { alarm: c.alarm ? 1 : null }),
  line: c.line === undefined ? r.line : c.line,
  sound: c.sound === undefined ? r.sound : c.sound,
  stale_minutes:
    c.staleMinutes === undefined ? r.stale_minutes : c.staleMinutes,
  title: c.title ?? r.title,
});

/** What a new time undoes: the ring standing now, and a skip. */
const retimedFieldsOf = (
  db: Database,
  r: Reminder,
  c: KeptReminderChange,
  now: Date
) => ({
  again_at: null,
  // A new time ends a skip too: that one is no longer "done".
  ...(isStanding(r, now) || (c.when && skipOf(db, r))
    ? { answered: "moved" as const }
    : {}),
});

/** A ring waiting for him rings again by what the change leaves: one put back, or a new spacing. */
const againFieldsOf = (
  isPutBack: boolean,
  c: KeptReminderChange,
  againMinutes: number | null,
  now: Date
) =>
  isPutBack || c.ringAgainMinutes !== undefined
    ? {
        again_at: againMinutes === null ? null : instantIn(againMinutes, now),
      }
    : {};

/** Changes what he named and keeps the rest. A new time leaves the ring standing now behind; an ended one is put back. */
function editReminder(
  db: Database,
  r: Reminder,
  c: KeptReminderChange,
  said: string,
  now: Date
) {
  const zone = zoneAfter(r, c);
  const here = zoneOfReminder({ zone });
  // An event comes in no zone.
  const isRetimed =
    c.when !== undefined || (zone !== r.zone && !isOnEvent(r.schedule));
  const schedule = c.when ? scheduleOf(c.when, here, now) : r.schedule;
  const isPutBack =
    r.state !== "open" || (r.answered === "done" && isNothingNamed(c));
  // A Done put back waits for him again; one moved, or stopped and put back, keeps its Done or Later.
  const answered =
    isPutBack && !isRetimed && r.state !== "stopped" ? null : r.answered;
  const named = namedFieldsOf(r, c);
  const changed = { ...r, answered, stale_minutes: named.stale_minutes };
  // With no ring left to answer, there must be a time ahead.
  const isFromNow =
    isRetimed || (r.state !== "open" && !isStanding(changed, now));
  if (isFromNow) {
    refuseIfNeverRings(schedule, here, now);
  }
  const isWaiting = answered === null && isStanding(changed, now);
  updateReminder(db, r.id, {
    ...named,
    answered,
    revision: r.revision + 1,
    said,
    schedule,
    zone,
    ...(isRetimed || r.state !== "open" ? { last: zonedAt(now, here) } : {}),
    // Its event, told or not, is waited for again.
    ...(isFromNow && isOnEvent(schedule) ? { due_at: null } : {}),
    ...(isPutBack ? { ended_at: null, state: "open" as const } : {}),
    ...(isWaiting ? againFieldsOf(isPutBack, c, named.again_minutes, now) : {}),
    ...(isRetimed ? retimedFieldsOf(db, r, c, now) : {}),
  });
}

/** How reminder `r` reaches him, for Life's one line at set or change: never that an alarm is set, only what will be. */
const howItRingsOf = (r: Reminder) => {
  if (isJudgedSchedule(r.schedule)) {
    const when = isOnEvent(r.schedule)
      ? `that Life looks when it happens and tells him ${isEveryTime(r.schedule) ? "each time, until he stops it" : "once"}`
      : "that from then on Life picks a good moment and tells him";
    return `${when}, while his computer is on${r.alarm === 1 ? ", as a notification: an alarm needs its time set ahead on his iPhone" : ""}`;
  }
  if (r.alarm !== 1) {
    return isPhoneRinging()
      ? "that his iPhone rings it even with his computer off, once it has picked it up"
      : "that his computer must be on for it to ring";
  }
  if (everyOf(r.schedule)?.unit === "minute") {
    return "that it rings as a notification: an alarm can't repeat every minute";
  }
  if (isNeitherAllowed()) {
    return "that it won't ring on his iPhone: it lets neither Life's alarms nor its notifications through; he can allow them in iPhone Settings";
  }
  if (isAlarmRefused()) {
    return "that it rings as a notification, because his iPhone doesn't allow Life's alarms; he can allow them in iPhone Settings";
  }
  return "that it will ring as an alarm, through silent mode and Focus, once his iPhone has picked it up (not that it is set)";
};

const DONE_LINES = {
  change: "Reminder changed",
  done: "Reminder done",
  later: "Reminder put off",
  set: "Reminder set",
  stop: "Reminder stopped",
} as const;

/** How many of its next times the answer names, so what Life says of it is read, never worked out. */
const NEXT_SHOWN = 3;

const nextTimesOf = (r: Reminder) => {
  const out: string[] = [];
  let { last } = r;
  const putOff = isPutOff(r) ? nextTimeOf(r) : undefined;
  if (r.state === "open" && putOff) {
    out.push(putOff.toString({ smallestUnit: "minute" }));
    last = putOff;
  }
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
  c: KeptReminderChange,
  said: string,
  askedEntry: number | null
) {
  const out = writing(db, () => {
    const now = clock();
    const before =
      c.reminder === undefined ? undefined : reminderById(db, c.reminder);
    const was = before && reminderLineOf(db, before);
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
      if (isPutBackOfSkip(db, before, c)) {
        undoSkip(db, before, now);
      } else {
        if (c.action !== "stop" || before.state !== "stopped") {
          keepBefore(db, id);
        }
        answerInWords(db, before, c, said, now);
      }
    }
    // Asked again: what it waited for had rung, or he gives a done one a new wait.
    const isAskedAgain =
      c.action === "change" &&
      before !== undefined &&
      // A stop alone ends no wait.
      !isAwaitingEvent({
        ...before,
        state: before.state === "done" ? "done" : "open",
      }) &&
      (before.due_at !== null ||
        (before.state === "done" && c.when !== undefined));
    syncReminderWait(db, id, { before, isAskedAgain });
    const r = reminderById(db, id);
    if (!r) {
      throw notDone("the reminder is gone.");
    }
    return {
      result: {
        ...reminderLineOf(db, r),
        nextTimes: nextTimesOf(r),
        ...(c.action === "change" && was ? { before: was } : {}),
        ...(c.action === "set" || c.action === "change"
          ? {
              tellHim: `In one short line, ${isOnEvent(r.schedule) ? "what it waits for" : "when it starts, from `nextTimes`"}, and ${howItRingsOf(r)}. His phone draws its title and schedule under your words.`,
            }
          : {}),
      },
      what: `${DONE_LINES[c.action]}: ${r.title}`,
    };
  });
  // A new one has rung nowhere: the answer's push has the phones ask.
  if (c.action !== "set") {
    tellRingingPhones([out.result.id]);
  }
  return out;
}

/** A bare "put it back" on a ring Life skipped: his Undo in words. */
const isPutBackOfSkip = (db: Database, r: Reminder, c: KeptReminderChange) =>
  c.action === "change" &&
  c.when === undefined &&
  c.zone === undefined &&
  isNothingNamed(c) &&
  skipOf(db, r) !== undefined;

const undoSkip = (db: Database, r: Reminder, now: Date) => {
  const why = r.before === null ? undefined : undoNewest(db, r, r.before, now);
  const after = reminderById(db, r.id);
  // Changed since the skip: what was kept is no longer the ring before it.
  if (why !== undefined || r.before === null || (after && skipOf(db, after))) {
    throw notDone(
      why ??
        "its skipped ring can't be put back: `set` a new one-time reminder."
    );
  }
};

function answerInWords(
  db: Database,
  r: Reminder,
  c: KeptReminderChange,
  said: string,
  now: Date
) {
  const zone = zoneOfReminder(r);
  if (c.action === "change") {
    editReminder(db, r, c, said, now);
    return;
  }
  if (c.action === "stop") {
    stopReminder(db, r, now);
    return;
  }
  const skipped = skippedOccurrenceOf(db, r);
  if (skipped) {
    throw notDone(
      `its ring for ${skipped.wasFor} was skipped, not done by him: ${skipped.skippedAsAlreadyDone}. He wants it after all: \`change\` it with nothing else to put that ring back, or \`set\` a new one-time reminder.`
    );
  }
  if (r.state !== "open") {
    throw notDone("it has ended: `change` puts it back.");
  }
  if (
    c.action === "done" &&
    everyOf(r.schedule) === undefined &&
    !isEveryTime(r.schedule)
  ) {
    // Done before it rang: its one time is behind it.
    finishRing(
      db,
      { ...r, last: nextRingOf(r.schedule, zone, r.last) ?? r.last },
      now
    );
    return;
  }
  if (!isStanding(r, now)) {
    throw notDone("no ring of it waits for his answer: `change` moves it.");
  }
  if (c.action === "done") {
    finishRing(db, r, now);
    return;
  }
  putOffRing(
    db,
    r,
    laterFrom(c.when ?? { inMinutes: LATER_MINUTES }, zone, now)
  );
}

const laterFrom = (when: When, zone: string, now: Date): string => {
  const { every, ...once } = when;
  if ([every, once.on, once.look].some((v) => v !== undefined)) {
    throw notDone("`later` is one time: `change` moves the reminder itself.");
  }
  const at = nextRingOf(scheduleOf(once, zone, now), zone, zonedAt(now, zone));
  if (!at) {
    throw notDone("that time has passed.");
  }
  return at.toInstant().toString();
};
