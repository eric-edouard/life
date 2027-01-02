import type { Database } from "bun:sqlite";

import { z } from "zod";

import { DAY, MIN } from "../core/clock";
import { parseJsonWith } from "../core/json";
import type { NotificationSound } from "../core/notification-sound";
import { systemZone } from "../core/platform";
import { pushIdOf } from "../core/push-id";
import { deletionsNow } from "../memory/corrections/corrections";
import { linkWordsOf } from "../memory/refs/refs";
import { zoneNow } from "../memory/time/zone-store";
import { readCursor } from "./agent-service-read";
import { hasTable } from "./agent-service-shape";
import {
  isEveryTime,
  isOnEvent,
  nextRingOf,
  ReminderSchedule,
} from "./reminder-schedule";
import { repeatWordsOf } from "./reminder-words";
import { saidOnEntry } from "./thread-history-reads";
import { shownEntryOf } from "./thread-reads";

// His reminders (docs/glossary.md, "reminder") as the agent service's store holds them. One a deletion names is hidden here
// before the agent service blanks it (`blankDeletedReminders`).

interface ReminderRow {
  /** 1: it rings as an alarm on his iPhone, not a notification. */
  alarm: number | null;
  /** When it rings again before its next time: his Later, or nobody answered (`again_minutes`). */
  again_at: string | null;
  again_minutes: number | null;
  /** How the ring standing now ended: his Done or Later, or its time was changed under it (`moved`). */
  answered: "done" | "later" | "moved" | null;
  /** When he said Done or Later. */
  answered_at: string | null;
  asked_entry: number | null;
  /** The row before his newest change or answer, as JSON: what Undo puts back, until it rings again. */
  before: string | null;
  created_at: string;
  due_at: string | null;
  ended_at: string | null;
  entry_id: number | null;
  id: string;
  last: string;
  /** One useful fact under the title. */
  line: string | null;
  /** When its ring standing now rang. */
  rang_at: string | null;
  revision: number;
  ring: number;
  said: string;
  schedule: string;
  since_ring: number;
  /** What its ring plays; null: his choice for reminders. */
  sound: NotificationSound | null;
  stale_minutes: number | null;
  state: "done" | "open" | "stopped";
  /** What to do, in his language. */
  title: string;
  zone: string | null;
}

/** A reminder, its stored JSON read. */
export type Reminder = Omit<ReminderRow, "last" | "schedule"> & {
  last: Temporal.ZonedDateTime;
  schedule: ReminderSchedule;
};

const reminderOf = (r: ReminderRow): Reminder => ({
  ...r,
  last: Temporal.ZonedDateTime.from(r.last),
  schedule: parseJsonWith(r.schedule, ReminderSchedule, "reminder schedule"),
});

const isReminderGone = (
  r: Pick<ReminderRow, "id">,
  gone = deletionsNow().refs
) => gone.has(r.id);

const readRows = (
  db: Database,
  where: string,
  ...values: (number | string)[]
): Reminder[] =>
  hasTable(db, "reminder")
    ? db
        .query<ReminderRow, (number | string)[]>(
          `select reminder.*, rang_at from reminder left join (select id as rung_entry, asked_at as rang_at from thread_entry) on rung_entry = entry_id where deleted_at is null and ${where} order by created_at, id`
        )
        .all(...values)
        .filter((r) => !isReminderGone(r))
        .map(reminderOf)
    : [];

/** The reminders still waiting to ring or to be answered, oldest first. */
export const openRemindersOf = (db: Database) => readRows(db, "state = 'open'");

/** The open ones, and those that ended in the last day, so "put it back" finds its reminder. */
export const remindersTold = (db: Database, now: Date) =>
  readRows(
    db,
    "(state = 'open' or ended_at >= ?)",
    new Date(now.getTime() - DAY).toISOString()
  );

/** Reminder `id`, whatever its state. */
export const reminderById = (db: Database, id: string) =>
  readRows(db, "id = ?", id).at(0);

/** The reminder whose ring thread entry `entry` is now. */
export const reminderOfEntry = (db: Database, entry: number) =>
  readRows(db, "entry_id = ?", entry).at(0);

const Times = z.object({
  last: z.string(),
  schedule: z.string(),
  zone: z.string().nullable(),
});
/** Reminder `r` at the times it had `before` his newest change or answer, those Undo puts back. */
export const atTimesBefore = (
  { last: _last, schedule: _schedule, ...r }: Reminder,
  before: string
): Reminder =>
  reminderOf({ ...r, ...parseJsonWith(before, Times, "reminder before") });

const DueBefore = z.object({ due_at: z.string().nullable() });
/** The time the ring standing `before` his newest change or answer was for: a Later moves `due_at` itself. */
export const dueBefore = (before: string) =>
  parseJsonWith(before, DueBefore, "reminder before").due_at;

/** Every reminder not yet blanked, for a deletion's preview. */
export const undeletedReminders = (db: Database) => readRows(db, "1");

/** The zone reminder `r` is read in now: its own, or where he is. */
export const zoneOfReminder = (r: Pick<Reminder, "zone">) =>
  r.zone ?? zoneNow() ?? systemZone() ?? "UTC";

/** Whether reminder `r` still waits for the event it is on: a tell writes `due_at`, a new event clears it; one for every time always does. */
export const isAwaitingEvent = (r: Reminder) =>
  r.state === "open" &&
  isOnEvent(r.schedule) &&
  (r.due_at === null || isEveryTime(r.schedule));

/** Whether his Later holds reminder `r`: it rings at that moment, and its schedule waits until then. */
export const isPutOff = (r: Pick<Reminder, "again_at" | "answered">) =>
  r.answered === "later" && r.again_at !== null;

/** When reminder `r` rings next: the moment his Later picked, else the sooner of its schedule's next time and the one it rings again at. */
export function nextTimeOf(r: Reminder): Temporal.ZonedDateTime | undefined {
  const zone = zoneOfReminder(r);
  const scheduled = nextRingOf(r.schedule, zone, r.last);
  const again =
    r.again_at === null
      ? undefined
      : Temporal.Instant.from(r.again_at).toZonedDateTimeISO(zone);
  if (again && isPutOff(r)) {
    return again;
  }
  if (scheduled && again) {
    return again.epochMilliseconds <= scheduled.epochMilliseconds
      ? again
      : scheduled;
  }
  return scheduled ?? again;
}

/** When the ring standing now stops mattering; none: it stays until he answers. */
export const staleAtOf = (
  r: Pick<Reminder, "due_at" | "stale_minutes">
): string | undefined =>
  r.due_at === null || r.stale_minutes === null
    ? undefined
    : new Date(Date.parse(r.due_at) + r.stale_minutes * MIN).toISOString();

/** Whether nobody answered the ring standing now and it stopped mattering. */
export const isRingOver = (r: Reminder, now: Date) => {
  const stale = staleAtOf(r);
  return (
    r.answered === null &&
    stale !== undefined &&
    Date.parse(stale) <= now.getTime()
  );
};

/** Past this, a ring says which time it was for: the computer was asleep or Life was off. */
export const LATE_AFTER_MS = 2 * MIN;

/** Whether the ring standing now came late, not again because nobody answered. */
const isRungLate = (r: Reminder) =>
  r.rang_at !== null &&
  r.due_at !== null &&
  (r.ring === r.since_ring || r.again_minutes === null) &&
  Date.parse(r.rang_at) - Date.parse(r.due_at) > LATE_AFTER_MS;

/** Set on a ring's entry that rests on something he marked sensitive: its notification shows his own title and line alone. */
export const discreetCursorOf = (entry: number) => `discreet-ring:${entry}`;

/** Set on a ring's entry Life skipped on proof it was done: the instant it was for, `undone` once his Undo took that back. */
export const skipCursorOf = (entry: number) => `reminder-skip:${entry}`;

/** The skip the ring standing now is, while it still is one: the instant it was for and why, in the judge's words. */
export const skipOf = (db: Database, r: Reminder) => {
  if (r.entry_id === null || r.answered !== "done") {
    return undefined;
  }
  const due = readCursor(db, skipCursorOf(r.entry_id));
  // None once what said why is deleted: the row says no more than Done.
  const why =
    due === null || due === "undone" || !shownEntryOf(db, r.entry_id)
      ? undefined
      : saidOnEntry(db, r.entry_id)?.said.split("\n\n").at(-1);
  return due === null || why === undefined
    ? undefined
    : { due, why: linkWordsOf(why) };
};

/** One push id per reminder, so each ring's notification replaces the last and an old one opens the ring standing now. */
export const reminderPushIdOf = (id: string) => pushIdOf(`reminder:${id}`);

/**
 * A reminder as his phone draws it, on the entry that is its ring or on an answer that names it: his taps (`ReminderAnswer`)
 * send `id`, `revision` and `ring` back. Read live from the store, so an old answer never says an old time.
 */
export interface ShownReminder {
  /** When it rings again after his Later. */
  again?: string;
  /** When he said Done or Later. */
  answeredAt?: string;
  /** The time it is for: earlier than the entry's own when it rang late or again. */
  due?: string;
  id: string;
  /** Its ring came late: its row says so beside `line`. */
  late?: true;
  line?: string;
  /** When it rings next. */
  next?: string;
  revision: number;
  ring: number;
  /** Life skipped this ring on proof it was done: why, as the row's second line, in place of when he did it. */
  skipped?: string;
  /** What its ring plays; none: his choice for reminders. */
  sound?: NotificationSound;
  /** `set`: nothing to answer, it rings at `next`. `over`: a ring left behind by a new time. */
  state: "done" | "later" | "over" | "set" | "stopped" | "waiting";
  title: string;
  /** His newest change or answer can be taken back. */
  undo?: true;
  /** Unanswered past this, it leaves the thread. */
  until?: string;
  /** What a repeating one does, its hours in braces for his phone to write: "Weekdays at {10:00}". */
  when?: string;
}

const ringStateOf = (r: Reminder): ShownReminder["state"] => {
  if (r.state === "stopped") {
    return "stopped";
  }
  if (r.answered === "done") {
    return "done";
  }
  if (r.state !== "open" || r.answered === "moved") {
    return "over";
  }
  return r.answered ?? "waiting";
};

/** How reminder `r` stands on an answer given at `since` that names it: a ring he answered before then is history, not news. None: never answered, with nothing left ahead, it is gone. */
const rowStateOf = (
  r: Reminder,
  since: string,
  now: Date
): ShownReminder["state"] | undefined => {
  if (r.state === "stopped") {
    return "stopped";
  }
  const ring = ringStateOf(r);
  if (r.entry_id !== null && ring === "waiting" && !isRingOver(r, now)) {
    return "waiting";
  }
  if (isPutOff(r)) {
    return "later";
  }
  const isNews = r.answered_at !== null && r.answered_at >= since;
  if (ring === "done" && (isNews || r.state === "done")) {
    return "done";
  }
  return r.state === "open" &&
    (isAwaitingEvent(r) || nextRingOf(r.schedule, zoneOfReminder(r), r.last))
    ? "set"
    : undefined;
};

const shownReminderOf = (
  db: Database,
  r: Reminder,
  state: ShownReminder["state"]
): ShownReminder => {
  const next = r.state === "open" ? nextTimeOf(r) : undefined;
  const until = staleAtOf(r);
  const when = repeatWordsOf(r.schedule, r.zone);
  const skipped = state === "done" ? skipOf(db, r)?.why : undefined;
  return {
    ...(skipped === undefined ? {} : { skipped }),
    id: r.id,
    revision: r.revision,
    ring: r.ring,
    state,
    title: r.title,
    ...(r.answered_at === null ? {} : { answeredAt: r.answered_at }),
    ...(r.before === null ? {} : { undo: true }),
    ...(r.due_at === null ? {} : { due: r.due_at }),
    ...(r.line === null ? {} : { line: r.line }),
    ...(r.sound === null ? {} : { sound: r.sound }),
    ...(state === "waiting" && isRungLate(r) ? { late: true } : {}),
    ...(next ? { next: next.toInstant().toString() } : {}),
    ...(when === undefined ? {} : { when }),
    ...(state === "later" && r.again_at !== null ? { again: r.again_at } : {}),
    ...(state === "waiting" && until !== undefined ? { until } : {}),
  };
};

/** The rings standing on the thread, by entry. */
export const reminderRingsByEntry = (
  db: Database
): Map<number, ShownReminder> =>
  new Map(
    readRows(db, "entry_id is not null").map((r) => {
      const state = ringStateOf(r);
      // A skip he took back before its time: a plain row again, still the one the chat shows.
      const isTakenBack =
        state === "over" &&
        readCursor(db, skipCursorOf(r.entry_id ?? 0)) === "undone";
      return [
        r.entry_id ?? 0,
        shownReminderOf(db, r, isTakenBack ? "set" : state),
      ];
    })
  );

/**
 * The reminders `ids` that an answer given at `since` names, each once, one he deleted or that is gone left out. One
 * the answer did not act on (`acted`) offers Undo only for what was done since: never for what stood before he asked.
 */
export const remindersShown = (
  db: Database,
  ids: readonly string[],
  since: string,
  now: Date,
  acted: ReadonlySet<string> = new Set()
): ShownReminder[] =>
  [...new Set(ids)].flatMap((id) => {
    const r = reminderById(db, id);
    const state = r && rowStateOf(r, since, now);
    if (!(r && state)) {
      return [];
    }
    const { undo, ...shown } = shownReminderOf(db, r, state);
    const isFresh =
      acted.has(id) ||
      (r.answered_at ?? "") >= since ||
      (r.ended_at ?? "") >= since;
    return [isFresh && undo ? { ...shown, undo } : shown];
  });
