import type { Database, SQLQueryBindings } from "bun:sqlite";

import type { Reminder } from "../../agent-service-reads/reminder-reads";
import { reminderPushIdOf } from "../../agent-service-reads/reminder-reads";
import { runWrite, writing } from "./agent-service-writes";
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
    | "stale_minutes"
    | "title"
    | "zone"
  >
) =>
  runWrite(
    db,
    "insert into reminder (id, said, title, line, schedule, zone, again_minutes, stale_minutes, asked_entry, last, created_at, alarm, state, revision) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 1)",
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
    ]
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

/** Rings reminder `r`: its new entry on the thread in place of the last one, `next` written on it, its push owed. */
export const ringReminder = (
  db: Database,
  r: Pick<Reminder, "entry_id" | "id" | "ring">,
  { answer, next, now }: { answer: string; next: Fields; now: Date }
): number =>
  writing(db, () => {
    const at = now.toISOString();
    const entry = Number(
      runWrite(
        db,
        "insert into thread_entry (asked_at, answer, refs, answered_at, kind) values (?1, ?2, ?3, ?1, 'reminder')",
        [at, answer, JSON.stringify([r.id])]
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
    // Its rings share one push id: a removal still owed for one he deleted would take this one.
    dropOwedRemoval(db, reminderPushIdOf(r.id));
    oweThreadPush(db, "thread.answered", entry, now);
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
      const gone = db
        .query<{ entry: number | null; id: string }, [string, string]>(
          "update reminder set said = '', title = '', line = null, before = null, state = 'stopped', again_at = null, ended_at = coalesce(ended_at, ?1), deleted_at = ?1 where id = ?2 and deleted_at is null returning id, entry_id as entry"
        )
        .get(at, id);
      return gone ? [gone] : [];
    })
  );
