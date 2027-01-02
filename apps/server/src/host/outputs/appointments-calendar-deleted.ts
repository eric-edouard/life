import { DAY, iso } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { redact } from "../../core/redact";
import type {
  Draft,
  Meeting,
  Planned,
  PublishedMeeting,
} from "../../memory/appointments/calendar-events";
import {
  ARRIVAL_APPOINTMENT_DAYS,
  arrivalIdOf,
  isAppointmentEvent,
  isArrival,
  isSameMeeting,
  messageOfKey,
  plannedOf,
  publishedMeetingOf,
  readAppointmentEvents,
  readArrivalAppointments,
  readArrivalEvidence,
  readDeletedFacts,
  readStoredAppointments,
} from "../../memory/appointments/calendar-events";
import { isChatMessageTouched } from "../../memory/corrections/chat-deletions";
import { deletionsNow } from "../../memory/corrections/corrections";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import type { AppointmentEvent } from "../../records/appointment-event";
import type { CalendarEvent } from "../../sources/calendar/google-calendar-events";
import type { GoogleCalendar } from "./google-calendar";

export type StoredNight = NonNullable<
  ReturnType<typeof readStoredAppointments>
>["appointments"];

interface DraftFields {
  busy: boolean;
  description: string;
  location: string | null | undefined;
  reminders: string[];
  summary: string;
}

export interface DeletedEventsDeps<TDraft extends Draft & { hash: string }> {
  appendEvent: (
    op: AppointmentEvent["op"],
    e: Omit<AppointmentEvent, "op" | "at" | "schemaVersion">,
    now: Date
  ) => void;
  appointmentDraft: (
    a: Planned,
    isConfirmed: boolean,
    published?: PublishedMeeting,
    reminderMinutes?: number
  ) => TDraft;
  fieldsOf: (d: TDraft) => DraftFields;
  occurrenceFrom: (
    o?: PublishedMeeting & { localStart?: string }
  ) => AppointmentEvent["occurrence"];
  output: { readonly lifeOutput: "appointments" };
}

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
function isUntouched<TDraft extends Draft & { hash: string }>(
  e: CalendarEvent,
  d: TDraft,
  fieldsOf: (draft: TDraft) => DraftFields
) {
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
export function readDeletedEvents<TDraft extends Draft & { hash: string }>(
  now: Date,
  night: StoredNight,
  deps: DeletedEventsDeps<TDraft>
) {
  const { appendEvent, appointmentDraft, fieldsOf, occurrenceFrom, output } =
    deps;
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
          appointmentDraft(planned, false, undefined, reminderMinutes),
          fieldsOf
        )
      )
    ) {
      return false;
    }
    await cal.removeOwned(line.event, {
      ...output,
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
