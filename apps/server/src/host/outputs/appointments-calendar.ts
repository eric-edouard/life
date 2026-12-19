import { existsSync } from "node:fs";
import { join } from "node:path";

import { clock, DAY } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { digest } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import { oneAtATimeAcross } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { LIFE_STATE_DIR } from "../../core/paths";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import { pushIdOf } from "../../core/push-id";
import { refuseOutwardInCopy } from "../../core/replay";
import { readPreferences, settings } from "../../core/settings";
import {
  isAppointmentEvent,
  readAppointmentCalendar,
  readAppointmentEvents,
  readCalendarArrivals,
  readStoredAppointments,
} from "../../memory/appointments/appointments";
import type { PublishedMeeting } from "../../memory/appointments/arrival-appointments";
import {
  isSameMeeting,
  meetingTimeOf,
  meetingTimingOf,
  publishedMeetingOf,
} from "../../memory/appointments/arrival-appointments";
import type { Draft } from "../../memory/appointments/calendar-events";
import {
  DESCRIPTION_MAX,
  heldOf,
  mapLinksOf,
  reconcile,
} from "../../memory/appointments/calendar-events";
import type { Planned } from "../../memory/appointments/planned-appointments";
import {
  isAhead,
  isArrival,
  plannedOf,
} from "../../memory/appointments/planned-appointments";
import {
  APPOINTMENT_EVENTS,
  APPOINTMENTS,
} from "../../memory/store/memory-paths";
import { zoneNow } from "../../memory/time/zone-store";
import { clip } from "../../memory/units/units";
import { AppointmentEvent } from "../../records/appointment-event";
import type { CalendarEvent } from "../../sources/calendar/google-calendar-events";
import { notifyPhone } from "../../sources/voice-server/voice-server-push";
import type { GoogleCalendar } from "./google-calendar";
import { googleCalendar } from "./google-calendar";

// The appointments in his calendar (his request, 8 Nov 2026): `memory/appointments.json` and the appointments agreed
// in new lines (`memory/appointments/arrival-appointments.ts`, his word of 21 Nov 2026) brought into the `appointments` setting's
// calendar, his own, so his agents plan around them. One sync at a time, across processes (`inTurn`): the watcher's, every
// 30 minutes, and on his Remove or Undo (from the connector, or the main session on his words). An appointment's first event pushes `calendar.added`. Life touches only its own events there
// (found by `lifeOutput=appointments`) and reads their bounds and private properties, including `lifeConfirmed`, which an agent sets once he
// confirms one. An event he or an agent removed, or he removed by Remove, is his no: recorded as
// `refused`, it is never written again, until his Undo (`restored`). One Life removes (its appointment gone) is recorded as `removed`, so the
// same appointment coming back is written again.

const OUTPUT = { lifeOutput: "appointments" } as const;
/** Appointments whose `calendar.added` push failed: retried at the next sync, bounded to a day. */
export const UNSENT_APPOINTMENT_PUSHES = join(
  LIFE_STATE_DIR,
  "watch",
  "unsent-appointment-pushes.json"
);
const UNSENT_PUSH_FOR_MS = DAY;

/** Whether he agreed it in new lines, and its meeting link: kept on its event too (`lifeAgreed`, `lifeLink`, `lifeUnit`), past the window the arrival is read in. */
const agreedOf = (a: Planned) =>
  isArrival(a) ? { link: a.link, unit: a.unit } : a.agreed;

/** What an appointment was read from, as its event lines name it: its facts, or its messages. */
const citesOf = (a: Planned) =>
  isArrival(a) ? { messages: a.messages } : { observations: a.observations };

/** One appointment as its event: marked `(Life)` and shown as free until confirmed, its popup `reminderMinutes` before (his `calendarReminderMinutes`). */
export function appointmentDraft(
  a: Planned,
  isConfirmed: boolean,
  published?: PublishedMeeting,
  reminderMinutes = PREFERENCE_DEFAULTS.calendarReminderMinutes
) {
  const when = meetingTimeOf(a, zoneNow(), published);
  const lines = [
    isConfirmed
      ? "Added by Life from your messages, confirmed."
      : "Added by Life from your messages, not confirmed yet.",
    ...(!isArrival(a) && a.timeGuessed ? ["The time is Life's guess."] : []),
    ...mapLinksOf({ name: a.place }),
    ...(agreedOf(a)?.link ? [`Meeting link: ${agreedOf(a)?.link}`] : []),
    ...(agreedOf(a)?.unit ? [`Agreed in ${agreedOf(a)?.unit}.`] : []),
    isArrival(a)
      ? `Appointment ${a.id}.`
      : `Appointment ${a.id}, read from ${a.observations.join(", ")}.`,
  ].join("\n");
  // A long list of facts is cut, never the links above it.
  const text = clip(lines, DESCRIPTION_MAX);
  const draft = {
    ...when,
    isConfirmed,
    localStart: a.start,
    timing: meetingTimingOf(a),
    ...citesOf(a),
    ...(agreedOf(a) ? { agreed: agreedOf(a) } : {}),
    of: a.id,
    place: a.place,
    summary: isConfirmed ? a.title : `(Life) ${a.title}`,
    text,
    // Only another than the default is hashed: a change rewrites his events, the default keeps their hash.
    ...(reminderMinutes !== PREFERENCE_DEFAULTS.calendarReminderMinutes && {
      reminderMinutes,
    }),
  };
  return { ...draft, hash: digest("sha1", JSON.stringify(draft), 12) };
}
type AppointmentDraft = ReturnType<typeof appointmentDraft> & Draft;

const occurrenceFrom = (
  o:
    | {
        allDay?: boolean;
        from: string;
        localStart?: string;
        start?: string;
        to: string;
        zone?: string;
      }
    | undefined
): AppointmentEvent["occurrence"] =>
  o && {
    ...(o.allDay ? { allDay: true } : {}),
    from: o.from,
    ...((o.localStart ?? o.start) ? { start: o.localStart ?? o.start } : {}),
    to: o.to,
    ...(o.zone ? { zone: o.zone } : {}),
  };

const reminderOf = (minutes: number) =>
  minutes === 0 ? [] : [`popup:${minutes}m`];

const fieldsOf = (d: AppointmentDraft) => ({
  ...d,
  // One he agreed in new lines is busy at once (his word of 21 Nov 2026); one Life only read is free until confirmed.
  busy: d.isConfirmed || d.agreed !== undefined,
  description: d.text,
  location: d.place,
  // A reminder on screen only: a mail would come back into memory as a message. None is `[]`: no reminder at all.
  reminders: reminderOf(
    d.reminderMinutes ?? PREFERENCE_DEFAULTS.calendarReminderMinutes
  ),
});

/** Appends one line to `appointment-events.jsonl`. */
const appendEvent = (
  op: AppointmentEvent["op"],
  e: Pick<
    AppointmentEvent,
    | "appointment"
    | "calendar"
    | "confirmed"
    | "event"
    | "messages"
    | "observations"
    | "occurrence"
  >,
  now: Date
) => {
  appendJsonl(APPOINTMENT_EVENTS, AppointmentEvent, [
    AppointmentEvent.parse({
      appointment: e.appointment,
      at: now.toISOString(),
      calendar: e.calendar,
      // His confirmation travels only from his Remove to its Undo; a written event holds it itself.
      ...(e.confirmed && op !== "created" ? { confirmed: true } : {}),
      event: e.event,
      ...(e.messages
        ? { messages: e.messages }
        : { observations: e.observations }),
      ...(e.occurrence ? { occurrence: e.occurrence } : {}),
      op,
      schemaVersion: 1,
    }),
  ]);
  log("calendar.write", { appointment: e.appointment, event: e.event, op });
};

/** A listed candidate can take over its existing event or extend one that already ended. */
function canReuseUnlistedAppointment(
  published: PublishedMeeting,
  readings: Planned[],
  now: Date,
  hasArrivalReceipt: boolean
) {
  const at = now.toISOString();
  if (published.from > at) {
    return (
      hasArrivalReceipt &&
      readings.some(
        (a) => !isArrival(a) && isSameMeeting(published, a, published)
      )
    );
  }
  return (
    !!published.timing &&
    !published.allDay &&
    published.to <= at &&
    readings.some(
      (a) =>
        meetingTimingOf(a) !== published.timing && isAhead(a, now, published)
    )
  );
}

/** Look up only current candidates missing from the listing. */
async function readUnlistedAppointments(
  candidates: Planned[],
  listed: readonly CalendarEvent[],
  known: ReadonlyMap<string, AppointmentEvent>,
  cal: GoogleCalendar,
  calendar: string,
  now: Date
) {
  const listedIds = new Set(listed.map((e) => e.id));
  const found: CalendarEvent[] = [];
  for (const [id, readings] of Map.groupBy(candidates, (a) => a.id)) {
    const last = known.get(id);
    if (
      last?.op !== "created" ||
      last.calendar !== calendar ||
      listedIds.has(last.event) ||
      !readings.some((a) => !isArrival(a) || isAhead(a, now))
    ) {
      continue;
    }
    const event = await cal
      .read(last.event)
      .catch((error: unknown): undefined => {
        log("run.error", {
          ...errorOf(error),
          step: "appointmentsCalendar.read",
        });
      });
    if (event === null) {
      if (
        !listed.some(
          (e) => e.extendedProperties?.private?.lifeAppointment === id
        )
      ) {
        appendEvent("refused", last, now);
      }
      continue;
    }
    if (!isAppointmentEvent(event, last)) {
      continue;
    }
    const published = publishedMeetingOf(event, last.messages ? id : undefined);
    if (
      published &&
      canReuseUnlistedAppointment(published, readings, now, !!last.messages)
    ) {
      found.push(event);
    }
  }
  return found;
}

/** The push for an appointment's first event: its kind and an opaque id; the phone reads the event from the connector and writes the words. */
const isAddedPushSent = (of: string): Promise<boolean> =>
  // Quiet: it tells him, never interrupts (Life's own work waits in the list, his yes of 25 Nov 2026).
  notifyPhone({
    kind: "calendar.added",
    level: "passive",
    pushId: pushIdOf(of),
  });

/** Delivers newly added and still-fresh unsent appointment pushes, keeping any failed ones for the next sync (bounded to a day). */
const deliverAddedPushes = async (
  newlyAdded: readonly string[],
  now: Date
): Promise<void> => {
  const before: Record<string, string> | undefined = readJson<
    Record<string, string>
  >(UNSENT_APPOINTMENT_PUSHES);
  const nowMs: number = now.getTime();
  const nowIso: string = now.toISOString();
  const latest: Map<string, AppointmentEvent> =
    readAppointmentEvents().byAppointment;
  const pending: Map<string, string> = new Map();
  const priorEntries: [string, string][] = Object.entries(before ?? {});
  for (const [id, at] of priorEntries) {
    if (
      nowMs - Date.parse(at) < UNSENT_PUSH_FOR_MS &&
      latest.get(id)?.op === "created"
    ) {
      pending.set(id, at);
    }
  }
  for (const id of newlyAdded) {
    if (!pending.has(id)) {
      pending.set(id, nowIso);
    }
  }
  if (pending.size === 0) {
    if (before !== undefined && Object.keys(before).length > 0) {
      writeJson(UNSENT_APPOINTMENT_PUSHES, {});
    }
    return;
  }
  const preState: Record<string, string> = Object.fromEntries(pending);
  writeJson(UNSENT_APPOINTMENT_PUSHES, preState);
  const stillUnsent: Record<string, string> = {};
  // One at a time, in order.
  await Array.fromAsync(pending, async ([id, at]): Promise<void> => {
    if (!(await isAddedPushSent(id))) {
      stillUnsent[id] = at;
    }
  });
  writeJson(UNSENT_APPOINTMENT_PUSHES, stillUnsent);
};

const recordUpdatedOccurrence = (
  d: AppointmentDraft,
  id: string,
  now: Date
) => {
  const last = readAppointmentEvents().byAppointment.get(d.of);
  const next = occurrenceFrom(d);
  const moved =
    last?.occurrence?.from !== next?.from ||
    last?.occurrence?.to !== next?.to ||
    last?.occurrence?.zone !== next?.zone;
  if (last?.op === "created" && last.event === id && moved) {
    appendEvent("created", { ...last, occurrence: next }, now);
    return;
  }
  log("calendar.write", { appointment: d.of, event: id, op: "update" });
};

/** One sync, Remove or Undo at a time, across processes: the watcher's ticks, the connector's calls and the main session's share it. */
const inTurn = oneAtATimeAcross(join(LIFE_STATE_DIR, "appointments.lock"));

/** Brings his calendar in line with the appointments; null when it is not set up, or the night is rewriting its file. */
async function sync(now: Date) {
  const reminderMinutes = readPreferences().calendarReminderMinutes;
  const { appointmentsCalendar: appointments } = settings();
  if (!(appointments && isOn("appointmentsCalendar"))) {
    return null;
  }
  refuseOutwardInCopy("a write to his calendar");
  const file = readStoredAppointments();
  if (!file && existsSync(APPOINTMENTS)) {
    return null;
  }
  const cal = googleCalendar(appointments.calendar, appointments.account);
  const ledger = readAppointmentEvents();
  const known = ledger.byAppointment;
  const arrivals = readCalendarArrivals(now, ledger);
  const night = file?.appointments ?? [];
  const { listed, agreedOn, published } = await readAppointmentCalendar(
    now,
    known,
    (rows) =>
      readUnlistedAppointments(
        [...night, ...arrivals],
        rows,
        known,
        cal,
        appointments.calendar,
        now
      )
  );
  const held = heldOf(
    listed.map((e) => ({
      allDay: e.allDay,
      hash: e.props.lifeTiming ? e.props.lifeHash : undefined,
      id: e.id,
      of: e.of,
    }))
  );
  // Confirmed: its event says so, or his Undo brings back one he had confirmed.
  const confirmed = new Set([
    ...listed.flatMap((e) => (e.props.lifeConfirmed === "yes" ? [e.of] : [])),
    ...[...known].flatMap(([of, l]) =>
      l.op === "restored" && l.confirmed ? [of] : []
    ),
  ]);
  const events = readAppointmentEvents();
  const list = plannedOf(
    night,
    arrivals,
    agreedOn,
    (id) => known.has(id),
    now,
    published
  ).filter((a) => {
    const last = events.byAppointment.get(a.id);
    return (
      last?.op !== "refused" &&
      (last?.op !== "created" ||
        last.calendar !== appointments.calendar ||
        held.has(a.id))
    );
  });
  // An arrival's event stays until it ends, past the window it is read in; with no night file yet (a new install),
  // every event stays: none is removed for want of the night's reading. One he removed never stays.
  const isKept = (of: string) => {
    const last = events.byAppointment.get(of);
    return (
      last?.op !== "refused" &&
      (!file || (last?.op === "created" && last.messages !== undefined))
    );
  };
  const { create, remove, update } = reconcile(
    list.map((a) =>
      appointmentDraft(
        a,
        confirmed.has(a.id),
        published.get(a.id),
        reminderMinutes
      )
    ),
    held,
    isKept
  );
  const props = (d: AppointmentDraft) => ({
    ...OUTPUT,
    lifeAppointment: d.of,
    lifeHash: d.hash,
    lifeTiming: d.timing,
    ...(d.allDay ? {} : { lifeStart: d.localStart }),
    ...(d.zone ? { lifeZone: d.zone } : {}),
    ...(d.isConfirmed ? { lifeConfirmed: "yes" } : {}),
    ...(d.agreed ? { lifeAgreed: "yes" } : {}),
    ...(d.agreed?.link ? { lifeLink: d.agreed.link } : {}),
    ...(d.agreed?.unit ? { lifeUnit: d.agreed.unit } : {}),
  });
  for (const e of remove) {
    // Recorded first: a crash before the delete leaves an event the next tick removes again, never a false refusal.
    // Only over `created`: his no (`refused`) is never written over.
    const last = readAppointmentEvents().byAppointment.get(e.of);
    if (last?.event === e.id && last.op === "created") {
      appendEvent(
        "removed",
        {
          ...last,
          occurrence: last.occurrence ?? occurrenceFrom(published.get(e.of)),
        },
        now
      );
    }
    await cal.remove(e.id);
  }
  for (const { d, id } of update) {
    await cal.update(id, fieldsOf(d), props(d));
    recordUpdatedOccurrence(d, id, now);
  }
  const newlyAdded: string[] = [];
  try {
    for (const d of create) {
      const event = await cal.create(fieldsOf(d), props(d));
      appendEvent(
        "created",
        {
          ...d,
          appointment: d.of,
          calendar: appointments.calendar,
          event,
          occurrence: occurrenceFrom(d),
        },
        now
      );
      if (!events.created.has(d.of)) {
        newlyAdded.push(d.of);
      }
    }
  } finally {
    // A create Google refuses never loses the push of one it took before it.
    await deliverAddedPushes(newlyAdded, now);
  }
  return {
    appointments: list.length,
    created: create.length,
    removed: remove.length,
    updated: update.length,
  };
}

/** The sheet uses the bounds of the event the ledger names, when its calendar is enabled. */
export async function readPublishedMeeting(last: AppointmentEvent) {
  const s = settings().appointmentsCalendar;
  if (!(s && isOn("appointmentsCalendar")) || last.op !== "created") {
    return;
  }
  const event = await googleCalendar(last.calendar, s.account).read(last.event);
  if (!isAppointmentEvent(event, last)) {
    return;
  }
  return publishedMeetingOf(
    event,
    last.messages ? last.appointment : undefined
  );
}

/** The watcher's sync, in turn. */
export const syncAppointments = (now = clock()) => inTurn(() => sync(now));

type Changed =
  | { result: "removed" | "restored" }
  | { reason: string; result: "failed" };
const failed = (reason: string): Changed => ({ reason, result: "failed" });

/**
 * His Remove (his token only, `remove_or_restore_life_appointment`): Google deletes the event (already gone counts), then his no is
 * recorded (`refused`), so it is never written again; a failed delete records nothing.
 */
export const removeAppointment = (id: string, now = clock()) =>
  inTurn(async (): Promise<Changed> => {
    const { appointmentsCalendar: s } = settings();
    const last = readAppointmentEvents().byAppointment.get(id);
    if (!(s && isOn("appointmentsCalendar"))) {
      return failed("the calendar is off");
    }
    refuseOutwardInCopy("a write to his calendar");
    if (last?.op !== "created") {
      return last?.op === "refused"
        ? { result: "removed" }
        : failed("it is not in your calendar");
    }
    const cal = googleCalendar(last.calendar, s.account);
    let wasConfirmed = false;
    let { occurrence } = last;
    try {
      const event = await cal.removeOwned(last.event, {
        lifeAppointment: last.appointment,
        lifeOutput: "appointments",
      });
      if (event) {
        wasConfirmed =
          event.extendedProperties?.private?.lifeConfirmed === "yes";
        occurrence =
          occurrenceFrom(publishedMeetingOf(event)) ?? last.occurrence;
      }
    } catch (e) {
      return failed((e as Error).message);
    }
    appendEvent(
      "refused",
      { ...last, confirmed: wasConfirmed || undefined, occurrence },
      now
    );
    return { result: "removed" };
  });

/**
 * His Undo of a Remove: his no is lifted (`restored`) and the sync writes the event again; when it cannot (a sync
 * failed, or Life no longer holds the appointment), his no is recorded again.
 */
export const restoreAppointment = (id: string, now = clock()) =>
  inTurn(async (): Promise<Changed> => {
    const last = readAppointmentEvents().byAppointment.get(id);
    if (last?.op !== "refused") {
      return last?.op === "created"
        ? { result: "restored" }
        : failed("it was not removed");
    }
    appendEvent("restored", last, now);
    const error = await sync(now).then(
      () => null,
      (e: Error) => e.message
    );
    // Its own outcome, never the whole sync's: written again, it is restored whatever failed after it.
    if (readAppointmentEvents().byAppointment.get(id)?.op === "created") {
      return { result: "restored" };
    }
    appendEvent("refused", last, now);
    return failed(error ?? "Life no longer holds it, or the calendar is off");
  });
