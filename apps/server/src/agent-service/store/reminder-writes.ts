import type { Database, SQLQueryBindings } from "bun:sqlite";

import { eventRefOf } from "../../agent-service-reads/agent-service-read";
import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  discreetCursorOf,
  reminderPushIdOf,
  skipCursorOf,
} from "../../agent-service-reads/reminder-reads";
import type { Reminder } from "../../agent-service-reads/reminder-reads";
import { runWrite, saveCursor, writing } from "./agent-service-writes";
import { dropOwedRemoval, oweThreadPush } from "./thread-push-queue";

// The store's writes of his reminders. Each ring is one transaction: its entry, the replaced one gone, the reminder moved
// on, and its push owed, so a crash never rings twice nor loses a ring.

type Fields = Partial<Omit<Reminder, "created_at" | "id">>;

const stored = (value: Fields[keyof Fields]): SQLQueryBindings => {
  if (value instanceof Temporal.ZonedDateTime) {
    return value.toString();
  }
  return typeof value === "object" && value !== null
    ? JSON.stringify(value)
    : (value ?? null);
};

/** The events `wait` with `until` left unjudged, by reminder: their refs (`eventRefOf`), never a word of theirs. */
export const heldCursorOf = (reminder: string) => `reminder-held:${reminder}`;

/** What a look at reminder `reminder` is about: what turn `turn` of assignment `assignment` was handed, and what an earlier look put off. */
export const eventsOfLook = (
  db: Database,
  reminder: string,
  turn: number | null = null,
  assignment: string | null = null
) =>
  db
    .query<
      { event_id: string; name: string; payload: string; ref: string },
      [string, string | null, number | null, string]
    >(
      `select e.event_id, e.name, e.payload, ${eventRefOf("e")} as ref from event e join assignment a on a.id = e.assignment_id
       where a.reminder_id = ?1 and ((e.assignment_id = ?2 and ${eventRefOf("e")} in (select ref from turn_input where turn_id = ?3 and source = 'event'))
         or (e.consumed_at is not null and ${eventRefOf("e")} in (select value from json_each((select value from cursor where name = ?4)))))
       order by e.received_at, e.rowid`
    )
    .all(reminder, assignment, turn, heldCursorOf(reminder));

/** Reminder `id`'s one wait over its life, open or closed. */
export const reminderWaitOf = (db: Database, id: string) =>
  db
    .query<AssignmentRow, [string]>(
      "select * from assignment where reminder_id = ?"
    )
    .get(id);

/** Sets `fields` on reminder `id`, unless his deletion blanked it. */
export const updateReminder = (db: Database, id: string, fields: Fields) => {
  const entries = Object.entries(fields);
  runWrite(
    db,
    `update reminder set ${entries.map(([name]) => `${name} = ?`).join(", ")} where id = ? and deleted_at is null`,
    [...entries.map(([, value]) => stored(value)), id]
  );
};

/** What his change or answer may write of a reminder: Undo puts back all of it. */
const UNDONE = [
  "again_at",
  "again_minutes",
  "alarm",
  "answered",
  "answered_at",
  "due_at",
  "ended_at",
  "last",
  "line",
  "said",
  "schedule",
  "sound",
  "stale_minutes",
  "state",
  "title",
  "zone",
] as const satisfies readonly (keyof Reminder)[];

/** Keeps reminder `id` as it stands, just before his change or answer is written. */
export const keepBefore = (db: Database, id: string) =>
  runWrite(
    db,
    `update reminder set before = json_object(${UNDONE.map((c) => `'${c}', ${c}`).join(", ")}) where id = ? and deleted_at is null`,
    [id]
  );

/** Puts reminder `id` back as `keepBefore` kept it, once. */
export const restoreBefore = (db: Database, id: string) =>
  runWrite(
    db,
    `update reminder set ${UNDONE.map((c) => `${c} = before ->> '${c}'`).join(", ")}, before = null, revision = revision + 1 where id = ? and before is not null and deleted_at is null`,
    [id]
  );

export const insertReminder = (
  db: Database,
  r: Pick<
    Reminder,
    | "again_minutes"
    | "alarm"
    | "asked_entry"
    | "created_at"
    | "id"
    | "last"
    | "line"
    | "said"
    | "schedule"
    | "sound"
    | "stale_minutes"
    | "title"
    | "zone"
  >
) =>
  runWrite(
    db,
    "insert into reminder (id, said, title, line, schedule, zone, again_minutes, stale_minutes, asked_entry, last, created_at, alarm, sound, state, revision) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 1)",
    [
      r.id,
      r.said,
      r.title,
      r.line,
      stored(r.schedule),
      r.zone,
      r.again_minutes,
      r.stale_minutes,
      r.asked_entry,
      stored(r.last),
      r.created_at,
      r.alarm,
      r.sound,
    ]
  );

/** A ring's entry back to his own words alone: what Life said of it no longer holds. */
export const unsayOnEntry = (
  db: Database,
  { entry, reminder, words }: { entry: number; reminder: string; words: string }
) =>
  runWrite(
    db,
    "update thread_entry set answer = ?, refs = ? where id = ? and deleted_at is null",
    [words, JSON.stringify([reminder]), entry]
  );

/**
 * Takes a ring's entry off the thread, true once none shows. The newest entry of all stays for now: its id would be given
 * to the next one, and an id his phone or a deletion holds names one entry for good. One his deletion blanked stays.
 */
const removeRingEntry = (db: Database, entry: number) => {
  runWrite(
    db,
    "delete from thread_entry where id = ?1 and kind = 'reminder' and deleted_at is null and id < (select max(id) from thread_entry)",
    [entry]
  );
  return (
    db
      .query("select 1 from thread_entry where id = ? and deleted_at is null")
      .get(entry) === null
  );
};

/** Rings reminder `r`: its new entry on the thread in place of the last one, `next` written on it, its push owed unless `isQuiet`. `refs`: the records `answer` links, so deleting one hides it. */
export const ringReminder = (
  db: Database,
  r: Pick<Reminder, "entry_id" | "id" | "ring">,
  {
    answer,
    isQuiet = false,
    next,
    now,
    refs = [],
  }: {
    answer: string;
    isQuiet?: boolean;
    next: Fields;
    now: Date;
    refs?: readonly string[];
  }
): number =>
  writing(db, () => {
    const at = now.toISOString();
    const entry = Number(
      runWrite(
        db,
        "insert into thread_entry (asked_at, answer, refs, answered_at, kind) values (?1, ?2, ?3, ?1, 'reminder')",
        [at, answer, JSON.stringify([r.id, ...refs])]
      ).lastInsertRowid
    );
    if (r.entry_id !== null) {
      removeRingEntry(db, r.entry_id);
    }
    updateReminder(db, r.id, {
      ...next,
      answered: null,
      answered_at: null,
      before: null,
      entry_id: entry,
      ring: r.ring + 1,
    });
    if (!isQuiet) {
      // Its rings share one push id: a removal still owed for one he deleted would take this one.
      dropOwedRemoval(db, reminderPushIdOf(r.id));
      oweThreadPush(db, "thread.answered", entry, now);
    }
    return entry;
  });

/** Takes the ring of `r` off the thread when nobody answered it and it stopped mattering; tried again while it is the newest entry. */
export const clearRing = (db: Database, r: Pick<Reminder, "entry_id" | "id">) =>
  writing(db, () => {
    if (r.entry_id !== null && removeRingEntry(db, r.entry_id)) {
      updateReminder(db, r.id, { again_at: null, entry_id: null });
    }
  });

/** Stops and blanks the reminders his deletion names; their ids, each once. */
export const blankReminders = (
  db: Database,
  ids: readonly string[],
  at: string
) =>
  writing(db, () =>
    ids.flatMap((id) => {
      // What it waited for can name a person, a chat, words of a message or a place.
      runWrite(
        db,
        "update assignment set wait_events = '[]' where reminder_id = ?",
        [id]
      );
      const unchecked = db
        .query<{ id: number }, [string]>(
          "select id from thread_entry where ask_key glob 'reminder-unchecked:' || ? || ':*' and deleted_at is null"
        )
        .all(id)
        .map((e) => e.id);
      const rings = db
        .query<{ id: number }, [string]>(
          "select id from thread_entry where kind = 'reminder' and refs ->> '$[0]' = ?"
        )
        .all(id);
      for (const ring of rings) {
        saveCursor(db, skipCursorOf(ring.id), null);
        saveCursor(db, discreetCursorOf(ring.id), null);
      }
      const gone = db
        .query<{ entry: number | null; id: string }, [string, string]>(
          "update reminder set said = '', title = '', line = null, before = null, schedule = json_object('at', ?1), state = 'stopped', again_at = null, ended_at = coalesce(ended_at, ?1), deleted_at = ?1 where id = ?2 and deleted_at is null returning id, entry_id as entry"
        )
        .get(at, id);
      return gone ? [{ ...gone, unchecked }] : [];
    })
  );

/** Takes what no turn has read off a reminder's wait, so it wakes none. The rows stay: no event is queued for it twice. */
export const setAsideEvents = (db: Database, assignment: string, at: string) =>
  runWrite(
    db,
    "update event set dropped_at = ?1 where assignment_id = ?2 and consumed_at is null and dropped_at is null",
    [at, assignment]
  );

export const reopenReminderWait = (
  db: Database,
  w: { agent: string; assignment: string; until: string }
) =>
  runWrite(
    db,
    "update assignment set closed_at = null, outcome = null, why_not_started = null, agent_id = ?1, wait_until = ?2 where id = ?3",
    [w.agent, w.until, w.assignment]
  );

/** A reminder's wait hears from `at` on. */
export const restartReminderWait = (
  db: Database,
  assignment: string,
  at: string
) =>
  runWrite(db, "update assignment set opened_at = ? where id = ?", [
    at,
    assignment,
  ]);

/**
 * Every event since the wait opened but those in `told` (a JSON list of ids) is judged again. A turn that settled would
 * consume what it was handed as it ends: that hand-out is taken back.
 */
export const judgeUntoldEventsAgain = (
  db: Database,
  assignment: string,
  told: string
) => {
  runWrite(
    db,
    `delete from turn_input where source = 'event' and turn_id in (select id from turn where assignment_id = ?1 and ended_at is null and outcome is not null)
     and ref not in (select ${eventRefOf("e")} from event e where e.assignment_id = ?1 and e.event_id in (select value from json_each(?2)))`,
    [assignment, told]
  );
  runWrite(
    db,
    "update event set consumed_at = null, dropped_at = null where assignment_id = ?1 and julianday(received_at) >= julianday((select opened_at from assignment where id = ?1)) and event_id not in (select value from json_each(?2))",
    [assignment, told]
  );
};
