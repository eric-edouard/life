import { existsSync } from "node:fs";
import { join } from "node:path";

import { clock, DAY, iso } from "../../core/clock";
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
import { redact } from "../../core/redact";
import { refuseOutwardInCopy } from "../../core/replay";
import {
  isOnlyWhatHeAsks,
  readPreferences,
  settings,
} from "../../core/settings";
import type {
  Draft,
  Meeting,
  Planned,
  PublishedMeeting,
} from "../../memory/appointments/calendar-events";
import {
  ARRIVAL_APPOINTMENT_DAYS,
  DESCRIPTION_MAX,
  arrivalIdOf,
  isAhead,
  isAppointmentEvent,
  isArrival,
  isSameMeeting,
  isSuppressedByCancellation,
  mapLinksOf,
  meetingTimeOf,
  meetingTimingOf,
  messageOfKey,
  plannedOf,
  publishedMeetingOf,
  readAppointmentCalendar,
  readAppointmentEvents,
  readArrivalAppointments,
  readArrivalCancellations,
  readArrivalEvidence,
  readCalendarArrivals,
  readDeletedFacts,
  readStoredAppointments,
  reconcile,
} from "../../memory/appointments/calendar-events";
import { isChatMessageTouched } from "../../memory/corrections/chat-deletions";
import { deletionsNow } from "../../memory/corrections/corrections";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import {
  APPOINTMENT_EVENTS,
  APPOINTMENTS,
} from "../../memory/store/memory-paths";
import { zoneNow } from "../../memory/time/zone-store";
import { clip } from "../../memory/units/units";
import { notifyPhone } from "../../phone-push/voice-server-push";
import { AppointmentEvent } from "../../records/appointment-event";
import type { CalendarEvent } from "../../sources/calendar/google-calendar-events";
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
  o?: PublishedMeeting & { localStart?: string }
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
  e: Omit<AppointmentEvent, "op" | "at" | "schemaVersion">,
  now: Date
) => {
  appendJsonl(APPOINTMENT_EVENTS, AppointmentEvent, [
    {
      ...e,
      at: now.toISOString(),
      confirmed: op === "created" ? undefined : e.confirmed,
      op,
      schemaVersion: 1,
    },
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

/** Delivers newly added and still-fresh unsent appointment pushes, keeping any failed ones for the next sync (bounded to a day). Under his Only what I ask none goes, then or later: the appointment is in his calendar and in Life. */
const deliverAddedPushes = async (
  newlyAdded: readonly string[],
  now: Date
): Promise<void> => {
  const before = readJson<Record<string, string>>(UNSENT_APPOINTMENT_PUSHES);
  if (isOnlyWhatHeAsks()) {
    if (before) {
      writeJson(UNSENT_APPOINTMENT_PUSHES, {});
    }
    return;
  }
  const latest = readAppointmentEvents().byAppointment;
  const pending = new Map(
    Object.entries(before ?? {}).filter(
      ([id, at]) =>
        now.getTime() - Date.parse(at) < DAY && latest.get(id)?.op === "created"
    )
  );
  for (const id of newlyAdded) {
    pending.set(id, pending.get(id) ?? now.toISOString());
  }
  if (!pending.size && !Object.keys(before ?? {}).length) {
    return;
  }
  writeJson(UNSENT_APPOINTMENT_PUSHES, Object.fromEntries(pending));
  if (!pending.size) {
    return;
  }
  for (const id of pending.keys()) {
    if (await isAddedPushSent(id)) {
      pending.delete(id);
    }
  }
  writeJson(UNSENT_APPOINTMENT_PUSHES, Object.fromEntries(pending));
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

type StoredNight = NonNullable<
  ReturnType<typeof readStoredAppointments>
>["appointments"];

/** All that Google and gog return of an event Life wrote and nobody changed: any other field is a change of his. */
const UNCHANGED_EVENT_FIELDS = new Set([
  "created",
  "creator",
  "description",
  "end",
  "endDayOfWeek",
  "endLocal",
  "etag",
  "eventTimezone",
  "eventType",
  "extendedProperties",
  "htmlLink",
  "iCalUID",
  "id",
  "kind",
  "location",
  "organizer",
  "reminders",
  "sequence",
  "start",
  "startDayOfWeek",
  "startLocal",
  "status",
  "summary",
  "timezone",
  "transparency",
  "updated",
]);

/**
 * Whether an event reads exactly as Life would write `d`, so he has not edited it: the hash Life wrote it with, and every
 * field it set, still as `d` has them; nothing added, never confirmed. Anything else reads as edited.
 */
function isUntouched(e: CalendarEvent, d: AppointmentDraft) {
  const props = e.extendedProperties?.private ?? {};
  const f = fieldsOf(d);
  const published = publishedMeetingOf(e);
  const reminders = (e.reminders?.overrides ?? []).map(
    (r) => `${r.method}:${r.minutes}m`
  );
  return (
    props.lifeHash === d.hash &&
    props.lifeConfirmed !== "yes" &&
    Object.keys(e).every((field) => UNCHANGED_EVENT_FIELDS.has(field)) &&
    Date.parse(published?.from ?? "") === Date.parse(d.from) &&
    Date.parse(published?.to ?? "") === Date.parse(d.to) &&
    e.summary === redact(f.summary) &&
    (e.location ?? "") === redact(f.location ?? "") &&
    e.description === f.description &&
    (e.transparency !== "transparent") === f.busy &&
    // gog leaves a false `useDefault` out.
    e.reminders?.useDefault !== true &&
    reminders.join(",") === f.reminders.join(",")
  );
}

/**
 * The events Life wrote from words he has since deleted or cut (his decision of 24 Dec 2026, #4820). `held` names them:
 * the sync never removes one on its own. `remove` removes those whose words are all gone and that he has not edited.
 */
function readDeletedEvents(now: Date, night: StoredNight) {
  const d = deletionsNow();
  const { byAppointment, created } = readAppointmentEvents();
  const lines = [...byAppointment.values()].filter((l) => l.op === "created");
  const facts = readDeletedFacts(
    [
      ...lines.flatMap((l) => l.observations ?? []),
      ...night.flatMap((a) => a.observations),
    ],
    d
  );
  const shown = new Set([
    ...(readStoredAppointments()?.appointments ?? []).map((a) => a.id),
    ...readArrivalAppointments(now).map((a) => a.id),
  ]);
  const raw = readArrivalAppointments(now, undefined, undefined, NO_DELETIONS);
  const hidden = new Set(
    [...night, ...raw].flatMap((a) => (shown.has(a.id) ? [] : [a.id]))
  );
  // Every read since the first event was written, its own window before that.
  const since = iso(
    Math.min(
      now.getTime(),
      ...lines.map((l) => Date.parse(created.get(l.appointment)?.first ?? l.at))
    ) -
      ARRIVAL_APPOINTMENT_DAYS * DAY
  );
  const evidence = readArrivalEvidence(since, d);
  const touched = lines.filter(
    (l) =>
      hidden.has(l.appointment) ||
      (l.observations ?? []).some((id) => facts.touched.has(id)) ||
      (l.messages ?? []).some((key) => {
        const { id, source } = messageOfKey(key);
        return isChatMessageTouched(source, id, d) || evidence.isGoneWhole(key);
      })
  );

  /** Whether every fact and every message went whole: a cut, or one he has not named, keeps the event. */
  const isAllGone = (
    observations: readonly string[],
    messages: readonly string[]
  ) => {
    const { gone } = readDeletedFacts(observations, d);
    return (
      observations.every((f) => gone.has(f)) &&
      messages.every(evidence.isGoneWhole)
    );
  };

  async function removeOne(
    line: AppointmentEvent,
    cal: GoogleCalendar,
    reminderMinutes: number
  ) {
    const id = line.appointment;
    const own = night.find((a) => a.id === id);
    if (
      !isAllGone(
        [...(line.observations ?? []), ...(own?.observations ?? [])],
        line.messages ?? []
      )
    ) {
      return false;
    }
    const event = await cal.read(line.event);
    if (event && !isAppointmentEvent(event, line)) {
      return false;
    }
    const arrivals = readArrivalAppointments(
      now,
      undefined,
      since,
      NO_DELETIONS
    );
    const props = event?.extendedProperties?.private ?? {};
    const published = publishedMeetingOf(
      event ?? undefined,
      line.messages ? id : undefined
    );
    // What the sync wrote, from the readings as they were before his deletion.
    const planned: Planned | undefined =
      plannedOf(
        night,
        arrivals,
        new Map(
          props.lifeAgreed === "yes"
            ? [
                [
                  id,
                  {
                    link: props.lifeLink ?? null,
                    ...(props.lifeUnit === undefined
                      ? {}
                      : { unit: props.lifeUnit }),
                  },
                ],
              ]
            : []
        ),
        (k) => byAppointment.has(k),
        now,
        new Map([[id, published]])
      ).find((a) => a.id === id) ??
      own ??
      arrivals.find((a) => a.id === id);
    // The entry compared may rest on more than the event's line names (a night's entry joined with an agreed line).
    if (
      planned &&
      !(isArrival(planned)
        ? isAllGone([], planned.messages)
        : isAllGone(planned.observations, planned.arrival?.messages ?? []))
    ) {
      return false;
    }
    // Words that survive for the same meeting, under its id or another, past or ahead, keep it.
    const meetings = [published, planned].filter((m) => m !== undefined);
    const isSame = (other: Meeting) =>
      meetings.some((m) => isSameMeeting(m, other));
    if (
      evidence.surviving.some((r) => arrivalIdOf(r) === id || isSame(r)) ||
      (readStoredAppointments()?.appointments ?? []).some(isSame)
    ) {
      return false;
    }
    const removed = () =>
      appendEvent(
        "removed",
        {
          ...line,
          occurrence: line.occurrence ?? occurrenceFrom(published),
        },
        now
      );
    if (event === null) {
      // Gone already, his words with it: a removal whose answer was lost, never taken as his no.
      removed();
      return false;
    }
    // Against the reading's own time, never the event's: a time he moved and the sync took up is still his edit.
    if (
      !(
        event &&
        planned &&
        isUntouched(
          event,
          appointmentDraft(planned, false, undefined, reminderMinutes)
        )
      )
    ) {
      return false;
    }
    await cal.removeOwned(line.event, {
      ...OUTPUT,
      lifeAppointment: id,
    });
    removed();
    return true;
  }

  return {
    held: new Set(touched.map((l) => l.appointment)),
    /** Never fails the sync: one that can't be checked stays, and is tried again. */
    async remove(
      calendar: string,
      cal: GoogleCalendar,
      drafted: ReadonlySet<string>,
      reminderMinutes: number
    ) {
      let removed = 0;
      // shortcut: a kept event is read again each sync; record the keep if there are ever many.
      for (const line of touched) {
        if (line.calendar !== calendar || drafted.has(line.appointment)) {
          continue;
        }
        try {
          if (await removeOne(line, cal, reminderMinutes)) {
            removed += 1;
          }
        } catch (error) {
          log("run.error", {
            ...errorOf(error),
            step: "appointmentsCalendar.deleted",
          });
        }
      }
      return removed;
    },
  };
}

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
  const deleted = readDeletedEvents(
    now,
    readStoredAppointments(NO_DELETIONS)?.appointments ?? []
  );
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
  const blocked = new Set(listed.filter((e) => !e.owned).map((e) => e.of));
  const held = Map.groupBy(listed, (e) => e.of);
  // Confirmed: its event says so, or his Undo brings back one he had confirmed.
  const confirmed = new Set([
    ...listed.flatMap((e) => (e.props.lifeConfirmed === "yes" ? [e.of] : [])),
    ...[...known].flatMap(([of, l]) =>
      l.op === "restored" && l.confirmed ? [of] : []
    ),
  ]);
  const events = readAppointmentEvents();
  const cancelled = readArrivalCancellations(
    now,
    undefined,
    undefined,
    undefined,
    events.restored
  );
  const activeArrivals = arrivals.filter(
    (a) => !isSuppressedByCancellation(a, cancelled, events.byAppointment)
  );
  const list = plannedOf(
    night,
    activeArrivals,
    agreedOn,
    (id) => known.has(id),
    now,
    published
  ).filter((a) => {
    const last = events.byAppointment.get(a.id);
    if (blocked.has(a.id) || cancelled.has(a.id)) {
      return false;
    }
    return (
      last?.op !== "refused" &&
      (last?.op !== "created" ||
        last.calendar !== appointments.calendar ||
        held.has(a.id))
    );
  });
  // An arrival's event stays until it ends, past the window it is read in (unless cancelled in later messages); with no
  // night file yet (a new install), every non-cancelled event stays: none is removed for want of the night's reading.
  const isKept = (of: string) => {
    const last = events.byAppointment.get(of);
    if (!last || blocked.has(of) || deleted.held.has(of)) {
      return true;
    }
    if (cancelled.has(of)) {
      return false;
    }
    return (
      last.op !== "refused" &&
      (!file || (last.op === "created" && last.messages !== undefined))
    );
  };
  const recovered = new Map<AppointmentDraft, string>();
  const drafts = list.map((a) =>
    appointmentDraft(
      a,
      confirmed.has(a.id),
      published.get(a.id),
      reminderMinutes
    )
  );
  // No receipt: leave ambiguous or edited events untouched, even on subsequent syncs.
  const wanted = drafts.filter((d) => {
    const matches = held.get(d.of);
    if (!matches || events.byAppointment.has(d.of)) {
      return true;
    }
    const [e] = matches;
    const occurrence = published.get(d.of);
    if (
      matches.length === 1 &&
      e?.hash === d.hash &&
      occurrence?.timing === d.timing &&
      occurrence.from === d.from &&
      occurrence.to === d.to
    ) {
      recovered.set(d, e.id);
    }
    return false;
  });
  const { create, remove, update } = reconcile(wanted, held, isKept);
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
  let removedCount = 0;
  for (const e of remove) {
    // Recorded first: a crash before the delete leaves an event the next tick removes again, never a false refusal.
    // Only over `created`: his no (`refused`) is never written over.
    const last = readAppointmentEvents().byAppointment.get(e.of);
    if (cancelled.has(e.of)) {
      const live = await cal.read(e.id);
      if (live === null) {
        if (last?.event === e.id && last.op === "created") {
          appendEvent(
            "removed",
            {
              ...last,
              occurrence:
                last.occurrence ?? occurrenceFrom(published.get(e.of)),
            },
            now
          );
        }
        continue;
      }
      const liveProps = live?.extendedProperties?.private ?? {};
      if (
        !(
          live &&
          liveProps.lifeOutput === OUTPUT.lifeOutput &&
          liveProps.lifeAppointment === e.of
        )
      ) {
        log("run.error", {
          appointment: e.of,
          error: "refusing to remove non-Life calendar event on cancellation",
          event: e.id,
          step: "appointmentsCalendar.cancel",
        });
        continue;
      }
    }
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
    removedCount += 1;
  }
  for (const { d, id } of update) {
    await cal.update(id, fieldsOf(d), props(d));
    recordUpdatedOccurrence(d, id, now);
  }
  const removedAsDeleted = await deleted.remove(
    appointments.calendar,
    cal,
    new Set(drafts.map((d) => d.of)),
    reminderMinutes
  );
  const newlyAdded: string[] = [];
  try {
    for (const d of [...recovered.keys(), ...create]) {
      const event =
        recovered.get(d) ?? (await cal.create(fieldsOf(d), props(d)));
      appendEvent(
        "created",
        {
          messages: d.messages,
          observations: d.observations,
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
    removed: removedCount + removedAsDeleted,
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
    } catch (error) {
      return failed((error as Error).message);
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
      (syncError: unknown) =>
        syncError instanceof Error ? syncError.message : String(syncError)
    );
    // Its own outcome, never the whole sync's: written again, it is restored whatever failed after it.
    if (readAppointmentEvents().byAppointment.get(id)?.op === "created") {
      return { result: "restored" };
    }
    appendEvent("refused", last, now);
    return failed(error ?? "Life no longer holds it, or the calendar is off");
  });
