import type { Database } from "bun:sqlite";

import { z } from "zod";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  eventRefOf,
  filtersOf,
  openTurn,
  queuedEvents,
  readCursor,
  runtimeOf,
} from "../../agent-service-reads/agent-service-read";
import type { Reminder } from "../../agent-service-reads/reminder-reads";
import {
  isAwaitingEvent,
  isPutOff,
  reminderById,
  zoneOfReminder,
} from "../../agent-service-reads/reminder-reads";
import {
  dueRingOf,
  isJudgedSchedule,
  isLookedBefore,
  isOnEvent,
  nextRingOf,
  zonedAt,
} from "../../agent-service-reads/reminder-schedule";
import { clock, iso, MIN } from "../../core/clock";
import { newId } from "../../core/hash";
import { notDone } from "../../core/refused";
import { NO_AGENT_CHOICE } from "../runtimes/runtime-for";
import {
  closeOpenAssignment,
  saveCursor,
  writeWait,
  writing,
} from "../store/agent-service-writes";
import {
  addAssignment,
  insertAgent,
  setAgentRuntime,
} from "../store/agent-session-writes";
import {
  judgeUntoldEventsAgain,
  reopenReminderWait,
  restartReminderWait,
  setAsideEvents,
} from "../store/reminder-writes";
import { insertReminderUncheckedEntry } from "../store/thread-writes";
import { WAIT_TO } from "../wakes/wake-rule";
import { standingAgentOf } from "./role-agents";

// A judged reminder's wait (docs/glossary.md, "judged reminder"): one assignment of the reserved `reminders` agent, opened,
// kept and closed from the reminder as it stands (`syncReminderWait`, in every write of one). The polls and the wake rule
// hear it like any other; its turns read, and settle that reminder alone (`main-session/settle-reminder.ts`).
/** Why a wait of a good moment's reminder stands where its turn put it: kept until the reminder changes. */
const lookAgainReasonOf = (r: Pick<Reminder, "revision">) =>
  `looking again (${r.revision})`;

/** The reserved agent whose turns judge his reminders: registered with the first one, on his default agent choice. */
const remindersAgentOf = (db: Database): string => {
  const standing = standingAgentOf(db, "reminders");
  if (standing) {
    return standing.id;
  }
  const runtime = runtimeOf({ role: "reminders" });
  if (runtime === undefined) {
    throw notDone(NO_AGENT_CHOICE);
  }
  return insertAgent(db, { brief: "", role: "reminders", runtime }).id;
};

/** The reserved agent follows his default choice between two turns: each of its sessions is fresh, so nothing moves with it. */
export const followRemindersRuntime = (db: Database) => {
  const a = standingAgentOf(db, "reminders");
  const runtime = runtimeOf({ role: "reminders" });
  if (
    a !== undefined &&
    runtime !== undefined &&
    a.runtime !== runtime &&
    openTurn(db, a.id) === null
  ) {
    setAgentRuntime(db, a.id, runtime);
  }
};

/** The events `wait` with `until` left unjudged, by reminder: their refs (`eventRefOf`), never a word of theirs. */
const heldCursorOf = (reminder: string) => `reminder-held:${reminder}`;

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

/** Keeps `events` for the next look, in place of those kept before; none: nothing is left unjudged. */
export const holdEvents = (
  db: Database,
  reminder: string,
  events: readonly { ref: string }[]
) =>
  saveCursor(
    db,
    heldCursorOf(reminder),
    events.length > 0 ? JSON.stringify(events.map((e) => e.ref)) : null
  );

const toldCursorOf = (reminder: string) => `reminder-told:${reminder}`;

const toldOf = (db: Database, reminder: string): string[] =>
  z
    .array(z.string())
    .parse(JSON.parse(readCursor(db, toldCursorOf(reminder)) ?? "[]"));

/** Keeps which events the reminder was told or skipped on: no change or Undo has them judged again. */
export const markToldOfEvents = (
  db: Database,
  reminder: string,
  events: readonly { event_id: string }[]
) => {
  saveCursor(
    db,
    toldCursorOf(reminder),
    JSON.stringify([
      ...new Set([...toldOf(db, reminder), ...events.map((e) => e.event_id)]),
    ])
  );
};

/** Forgets what a deleted reminder heard. */
export const forgetReminderEvents = (db: Database, reminder: string) => {
  holdEvents(db, reminder, []);
  saveCursor(db, toldCursorOf(reminder), null);
  saveCursor(db, lookedCursorOf(reminder), null);
};

/** What a turn judges news against: his answers, the line and how it rings change nothing of it. */
const judgedOf = (r: Reminder | undefined) =>
  JSON.stringify([r?.title, r?.schedule]);

/** Reminder `id`'s one wait over its life, open or closed. */
const waitOf = (db: Database, id: string) =>
  db
    .query<AssignmentRow, [string]>(
      "select * from assignment where reminder_id = ?"
    )
    .get(id);

/** How long before a ring Life looks whether it is already done. */
const LOOK_AHEAD = 10 * MIN;

/** The ring of one looked at before (`isLookedBefore`) that is looked for next; none: put off, or nothing rings. */
const ringAheadOf = (r: Reminder) =>
  isLookedBefore(r.schedule) && r.state === "open" && !isPutOff(r)
    ? nextRingOf(r.schedule, zoneOfReminder(r), r.last)
    : undefined;

/** One look a ring, however it ended: the time of the ring looked at. */
const lookedCursorOf = (reminder: string) => `reminder-looked:${reminder}`;

export const markLooked = (
  db: Database,
  reminder: string,
  ring: Temporal.ZonedDateTime
) => saveCursor(db, lookedCursorOf(reminder), ring.toInstant().toString());

/** What of reminder `r` a turn may settle now: the event it still waits for, the ring it looks before (until it rings), or the time from which a good moment is looked for. */
export const lookingAt = (r: Reminder, now: Date) => {
  const ahead = ringAheadOf(r);
  if (ahead) {
    const left = ahead.epochMilliseconds - now.getTime();
    return left > 0 && left <= LOOK_AHEAD ? ahead : undefined;
  }
  if (isOnEvent(r.schedule)) {
    return isAwaitingEvent(r) ? true : undefined;
  }
  return r.state === "open" && !isPutOff(r) && r.schedule.look === "good_moment"
    ? dueRingOf(r.schedule, r.last, zonedAt(now, zoneOfReminder(r)))
    : undefined;
};

/** When a turn next looks at reminder `r`; none: nothing of it is left to judge. */
const lookAtOf = (
  db: Database,
  r: Reminder,
  s: AssignmentRow | null
): string | undefined => {
  const ahead = ringAheadOf(r);
  if (ahead) {
    return readCursor(db, lookedCursorOf(r.id)) === ahead.toInstant().toString()
      ? undefined
      : iso(ahead.epochMilliseconds - LOOK_AHEAD);
  }
  if (r.state !== "open" || !isJudgedSchedule(r.schedule)) {
    return undefined;
  }
  if (isOnEvent(r.schedule)) {
    // Nothing came for a year: a turn looks once, and waits on.
    return isAwaitingEvent(r)
      ? (s?.wait_until ?? iso(clock().getTime() + WAIT_TO))
      : undefined;
  }
  const zone = zoneOfReminder(r);
  if (
    typeof s?.wait_until === "string" &&
    s.wait_reason === lookAgainReasonOf(r) &&
    !isPutOff(r) &&
    dueRingOf(r.schedule, r.last, zonedAt(clock(), zone))
  ) {
    return s.wait_until;
  }
  const held =
    isPutOff(r) && r.again_at !== null ? [zonedAt(r.again_at, zone)] : [];
  return nextRingOf(r.schedule, zone, r.last, ...held)
    ?.toInstant()
    .toString();
};

/**
 * What becomes of wait `s` of reminder `r` once he changed or tapped it, the one place that is decided. News counts
 * from `opened_at`, which moves only when he asks again after it rang or was done; everything received since and not
 * told or skipped is judged against the reminder as it now stands.
 */
const changeWait = (
  db: Database,
  r: Reminder,
  s: AssignmentRow,
  isAskedAgain: boolean
) => {
  if (s.closed_at !== null) {
    reopenReminderWait(db, {
      agent: remindersAgentOf(db),
      assignment: s.id,
      until: iso(clock().getTime() + WAIT_TO),
    });
  }
  holdEvents(db, r.id, []);
  // To a time or a good moment: nothing is judged, and it is all kept for the way back.
  if (!isOnEvent(r.schedule)) {
    setAsideEvents(db, s.id, clock().toISOString());
    return;
  }
  // One that never waited for an event counts from now too: no list of what it was told says so.
  if (isAskedAgain || readCursor(db, toldCursorOf(r.id)) === null) {
    setAsideEvents(db, s.id, clock().toISOString());
    restartReminderWait(db, s.id, clock().toISOString());
  }
  const told = JSON.stringify(toldOf(db, r.id));
  judgeUntoldEventsAgain(db, s.id, told);
};

/**
 * Opens, keeps, moves or closes the wait of reminder `id` as the reminder stands now, in the caller's transaction. It
 * has one over its life, closed while nothing is left to judge.
 */
export const syncReminderWait = (
  db: Database,
  id: string,
  /** As it stood before a write of his; `isAskedAgain`: he asks for it anew. */
  { before, isAskedAgain }: { before?: Reminder; isAskedAgain?: boolean } = {}
): void =>
  writing(db, () => {
    const r = reminderById(db, id);
    let s = waitOf(db, id);
    const events = r && isOnEvent(r.schedule) ? r.schedule.on : [];
    const isChanged =
      s !== null &&
      (s.closed_at !== null ||
        isAskedAgain === true ||
        (before !== undefined && judgedOf(before) !== judgedOf(r)));
    // A time an earlier `when` set says nothing about this one.
    let until = r && lookAtOf(db, r, isChanged && events.length > 0 ? null : s);
    if (!r || until === undefined) {
      if (s) {
        const why =
          r?.state === "stopped"
            ? "stopped"
            : r && isOnEvent(r.schedule)
              ? "told"
              : "on a time";
        closeOpenAssignment(db, s.id, { outcome: why });
      }
      return;
    }
    until = new Date(until).toISOString();
    const reason = "his reminder";
    if (!s) {
      const assignment = newId("asg");
      addAssignment(db, {
        agentId: remindersAgentOf(db),
        id: assignment,
        matter: null,
        openedAt: clock().toISOString(),
        openedBy: "agent_service",
        reminder: id,
        waitReason: reason,
      });
      writeWait(db, assignment, { events, reason, until }, false);
    } else {
      if (isChanged) {
        changeWait(db, r, s, isAskedAgain === true);
        s = waitOf(db, id);
        // What is to judge is judged now, not behind the gap between two turns.
        const told = new Set(toldOf(db, id));
        if (
          s &&
          events.length > 0 &&
          queuedEvents(db, s.id).some((e) => !told.has(e.event_id))
        ) {
          until = clock().toISOString();
        }
      }
      if (
        s &&
        (isChanged ||
          until !== s.wait_until ||
          JSON.stringify(filtersOf(s)) !== JSON.stringify(events))
      ) {
        writeWait(db, s.id, { events, reason, until }, false);
      }
    }
    // The list, even empty, says it has waited for an event.
    if (events.length > 0 && readCursor(db, toldCursorOf(id)) === null) {
      markToldOfEvents(db, id, []);
    }
  });

/** The turn's own wait for reminder `r` on `s`: nothing yet, look again at `until` (an event also wakes it before). */
export const lookAgainAt = (
  db: Database,
  s: AssignmentRow,
  r: Reminder,
  until: string | undefined
) =>
  writeWait(
    db,
    s.id,
    {
      events: filtersOf(s),
      reason: lookAgainReasonOf(r),
      until: until ?? iso(clock().getTime() + WAIT_TO),
    },
    false
  );

/** Why Life can't judge a reminder now, as he reads it. */
export const UNCHECKED = {
  ai: "the AI isn’t answering. It’s still set, and I keep trying",
  spending:
    "checking it reached your AI spending limit. It’s still set, and I check again once you raise the limit",
} as const;

/** Says on his thread, once for each time a reminder is to be told and with no push, that Life can't judge it now. It stays set. */
export const tellUnchecked = (
  db: Database,
  s: Pick<AssignmentRow, "reminder_id">,
  why: keyof typeof UNCHECKED
): void => {
  const r =
    s.reminder_id === null ? undefined : reminderById(db, s.reminder_id);
  // A look before a ring that fails costs him nothing: it rings.
  if (r?.state === "open" && !isLookedBefore(r.schedule)) {
    insertReminderUncheckedEntry(db, {
      answer: `I can’t check your reminder “${r.title}” right now: ${UNCHECKED[why]}.`,
      at: clock().toISOString(),
      key: `reminder-unchecked:${r.id}:${r.revision}:${r.ring}`,
      reminder: r.id,
    });
  }
};

/** Ends a look before a ring that didn't settle: none other for that ring. */
export const endLookBefore = (
  db: Database,
  s: AssignmentRow,
  startedAt: string
) => {
  const r =
    s.reminder_id === null ? undefined : reminderById(db, s.reminder_id);
  const due =
    r !== undefined && isLookedBefore(r.schedule)
      ? lookingAt(r, clock())
      : undefined;
  // Rung since the look began: what is ahead now is the next ring, still to be looked at.
  const isSince =
    r !== undefined && r.last.epochMilliseconds > Date.parse(startedAt);
  if (r !== undefined && due !== undefined && due !== true && !isSince) {
    markLooked(db, r.id, due);
    syncReminderWait(db, r.id);
  }
};
