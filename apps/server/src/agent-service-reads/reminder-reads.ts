import type { Database } from "bun:sqlite";
import { z } from "zod";

import { DAY, MIN } from "../core/clock";
import { parseJsonWith } from "../core/json";
import { pushIdOf } from "../core/push-id";
import { systemZone } from "../core/platform";
import { deletionsNow } from "../memory/corrections/corrections";
import { zoneNow } from "../memory/time/zone-store";
import { hasTable } from "./agent-service-shape";
import { nextRingOf, ReminderSchedule } from "./reminder-schedule";

// His reminders (docs/glossary.md, "reminder") as the agent service's store holds them. One a deletion names is hidden here
// before the agent service blanks it (`blankDeletedReminders`).

/** What Later means: so many minutes on, or the next time the clock shows that hour where the reminder is. */
export const ReminderLater = z.union([
  z.strictObject({ minutes: z.int().min(1) }),
  z.strictObject({ at: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u) }),
]);
export type ReminderLater = z.infer<typeof ReminderLater>;

interface ReminderRow {
  /** When it rings again before its next time: his Later, or nobody answered (`again_minutes`). */
  again_at: string | null;
  again_minutes: number | null;
  /** How the ring standing now ended: his Done or Later, or its time was changed under it (`moved`). */
  answered: "done" | "later" | "moved" | null;
  asked_entry: number | null;
  created_at: string;
  due_at: string | null;
  ended_at: string | null;
  entry_id: number | null;
  id: string;
  last: string;
  later: string;
  revision: number;
  ring: number;
  said: string;
  schedule: string;
  since_ring: number;
  stale_minutes: number | null;
  state: "done" | "open" | "stopped";
  words: string;
  zone: string | null;
}

/** A reminder, its stored JSON read. */
export type Reminder = Omit<ReminderRow, "last" | "later" | "schedule"> & {
  last: Temporal.ZonedDateTime;
  later: ReminderLater;
  schedule: ReminderSchedule;
};

const reminderOf = (r: ReminderRow): Reminder => ({
  ...r,
  last: Temporal.ZonedDateTime.from(r.last),
  later: parseJsonWith(r.later, ReminderLater, "reminder later"),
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
          `select * from reminder where deleted_at is null and ${where} order by created_at, id`
        )
        .all(...values)
        .filter((r) => !isReminderGone(r))
        .map(reminderOf)
    : [];

/** The reminders still waiting to ring or to be answered, oldest first. */
export const openRemindersOf = (db: Database) =>
  readRows(db, "state = 'open'");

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

/** Every reminder not yet blanked, for a deletion's preview. */
export const undeletedReminders = (db: Database) => readRows(db, "1");

/** The zone reminder `r` is read in now: its own, or where he is. */
export const zoneOfReminder = (r: Pick<Reminder, "zone">) =>
  r.zone ?? zoneNow() ?? systemZone() ?? "UTC";

/** When reminder `r` rings next: its schedule's next time, or the sooner one it rings again at. */
export function nextTimeOf(r: Reminder): Temporal.ZonedDateTime | undefined {
  const zone = zoneOfReminder(r);
  const scheduled = nextRingOf(r.schedule, zone, r.last);
  const again =
    r.again_at === null
      ? undefined
      : Temporal.Instant.from(r.again_at).toZonedDateTimeISO(zone);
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

/** One push id per reminder, so each ring's notification replaces the last and an old one opens the ring standing now. */
export const reminderPushIdOf = (id: string) => pushIdOf(`reminder:${id}`);

/** What a thread entry says of the reminder it is a ring of: his phone's Done and Later send `id`, `revision` and `ring` back. */
export interface ReminderRing {
  /** When it rings again after his Later. */
  again?: string;
  id: string;
  revision: number;
  ring: number;
  state: "done" | "later" | "over" | "waiting";
  /** Unanswered past this, it leaves the thread. */
  until?: string;
}

const ringStateOf = (r: Reminder): ReminderRing["state"] => {
  if (r.answered === "done") {
    return "done";
  }
  if (r.state !== "open" || r.answered === "moved") {
    return "over";
  }
  return r.answered ?? "waiting";
};

/** The rings standing on the thread, by entry. */
export function reminderRingsByEntry(db: Database): Map<number, ReminderRing> {
  return new Map(
    readRows(db, "entry_id is not null").map((r) => {
      const state = ringStateOf(r);
      const until = staleAtOf(r);
      return [
        r.entry_id ?? 0,
        {
          id: r.id,
          revision: r.revision,
          ring: r.ring,
          state,
          ...(state === "later" && r.again_at !== null
            ? { again: r.again_at }
            : {}),
          ...(state === "waiting" && until !== undefined ? { until } : {}),
        },
      ];
    })
  );
}
