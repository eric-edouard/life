import { DAY, iso } from "../../core/clock";
import { readJson } from "../../core/files";
import { readAppended } from "../../core/jsonl";
import { isOn } from "../../core/outputs";
import { settings } from "../../core/settings";
import { Appointments } from "../../records/appointment";
import { AppointmentEvent } from "../../records/appointment-event";
import type { CalendarEvent } from "../../sources/calendar/google-calendar-events";
import { readCalendarEvents } from "../../sources/calendar/google-calendar-events";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import {
  isGone,
  isObservationDeleted,
  sourceRefOf,
} from "../corrections/deletions";
import { readObservationsForRefs } from "../index/memory-reads";
import { APPOINTMENT_EVENTS, APPOINTMENTS } from "../store/memory-paths";
import { dayNow, dayStart, readEventZone, zoneNow } from "../time/zone-store";
import {
  publishedMeetingOf,
  readArrivalAppointments,
} from "./arrival-appointments";

export interface CitedReceipt {
  facts: string[];
  isGone: boolean;
  line: AppointmentEvent;
  original: Set<number>;
  unverified?: boolean;
}

/**
 * Which facts of `ids` his deletions reach: `touched`, what was read from it holds no more (`isObservationDeleted`);
 * `gone`, the fact, its message or its unit went whole (not a cut, nor only its day read again).
 */
export function readDeletedFacts(ids: readonly string[], d: Deletions) {
  const touched = new Set<string>();
  const gone = new Set<string>();
  if (!(d.refs.size || d.cuts.size || d.oldHashes.size)) {
    return { gone, touched };
  }
  const facts = new Map(
    readObservationsForRefs({ ids, sourceRefs: [], unitIds: [] }).map((o) => [
      o.id,
      o,
    ])
  );
  for (const id of ids) {
    const o = facts.get(id);
    if (isGone(id, d) || (o && isObservationDeleted(o, d))) {
      touched.add(id);
    }
    const whole = o
      ? [id, o.unit, o.source.ref, sourceRefOf(o.source.channel, o.source.ref)]
      : [id];
    if (whole.some((ref) => isGone(ref, d))) {
      gone.add(id);
    }
  }
  return { gone, touched };
}

/** The night's appointments, without those read from words he deleted: they show again only once read again. */
export function readStoredAppointments(d = deletionsNow()) {
  const file = Appointments.safeParse(readJson(APPOINTMENTS)).data;
  if (!file) {
    return null;
  }
  const { touched } = readDeletedFacts(
    file.appointments.flatMap((a) => a.observations),
    d
  );
  return {
    ...file,
    appointments: file.appointments.filter(
      (a) => !a.observations.some((id) => touched.has(id))
    ),
  };
}

/**
 * What the calendar sync wrote: each appointment's latest event line, when it was first written (`created`), and the
 * facts of each one refused and not restored since.
 */
export const readAppointmentEvents = () =>
  readAppended(
    APPOINTMENT_EVENTS,
    AppointmentEvent,
    () => ({
      byAppointment: new Map<string, AppointmentEvent>(),
      byMessage: new Map<string, string[]>(),
      created: new Map<string, { first: string; latest: string }>(),
      refused: new Map<string, string[]>(),
      restored: new Map<string, string>(),
    }),
    (acc, e) => {
      acc.byAppointment.set(e.appointment, e);
      if (e.op === "created") {
        const first = acc.created.get(e.appointment)?.first ?? e.at;
        acc.created.set(e.appointment, { first, latest: e.at });
        for (const message of e.messages ?? []) {
          const ids = acc.byMessage.get(message) ?? [];
          if (!ids.includes(e.appointment)) {
            acc.byMessage.set(message, [...ids, e.appointment]);
          }
        }
      }
      if (e.op === "refused" && e.observations) {
        acc.refused.set(e.appointment, e.observations);
      }
      if (e.op === "restored") {
        acc.refused.delete(e.appointment);
        const prev = acc.restored.get(e.appointment);
        if (prev === undefined || Date.parse(e.at) > Date.parse(prev)) {
          acc.restored.set(e.appointment, e.at);
        }
      }
    }
  );

/** A refused arrival has no provider bounds. Match its civil clock where that event was written, including after an Undo. */
export function readCalendarArrivals(
  now: Date,
  events: ReturnType<typeof readAppointmentEvents>,
  receipts?: ReadonlyMap<string, CitedReceipt>
) {
  return readArrivalAppointments(
    now,
    undefined,
    undefined,
    undefined,
    events.restored
  ).map((a) => {
    const line = events.byAppointment.get(a.id);
    if (
      (typeof a.zone === "string" && a.zone !== "") ||
      !(receipts?.get(a.id)?.isGone === true || line?.op === "refused")
    ) {
      return a;
    }
    return {
      ...a,
      zone:
        line?.occurrence?.zone ??
        readEventZone(events.created.get(a.id)?.latest) ??
        null,
    };
  });
}

/** A direct lookup belongs to this receipt only when both provider and Life identifiers agree. */
export const isAppointmentEvent = (
  event: CalendarEvent | null | undefined,
  line: AppointmentEvent
): event is CalendarEvent =>
  event?.id === line.event &&
  event.extendedProperties?.private?.lifeOutput === "appointments" &&
  event.extendedProperties.private.lifeAppointment === line.appointment;

/** Calendar evidence for both writers. Ignore an event his Remove deleted and prefer the ledger's event if Google lists two copies. */
export async function readAppointmentCalendar(
  now: Date,
  known: ReadonlyMap<string, AppointmentEvent>,
  readUnlisted?: (
    listed: readonly CalendarEvent[],
    s: { account: string; calendar: string }
  ) => Promise<CalendarEvent[]>
) {
  const s = settings().appointmentsCalendar;
  let events: CalendarEvent[] = [];
  if (s && isOn("appointmentsCalendar")) {
    events = await readCalendarEvents(
      s.calendar,
      s.account,
      dayStart(dayNow(now), zoneNow()).toISOString(),
      iso(now.getTime() + 400 * DAY),
      "lifeOutput=appointments"
    );
    if (readUnlisted) {
      events = events.concat(await readUnlisted(events, s));
    }
  }
  const listed = events
    .flatMap((e) => {
      const props = e.extendedProperties?.private;
      if (!props) {
        return [];
      }
      const of = props.lifeAppointment ?? "";
      const last = known.get(of);
      if (
        (last?.op === "refused" || last?.op === "restored") &&
        last.event === e.id
      ) {
        return [];
      }
      return [
        {
          allDay: e.start?.date !== undefined,
          hash: props.lifeTiming === undefined ? undefined : props.lifeHash,
          id: e.id,
          of,
          owned:
            props.lifeOutput === "appointments" &&
            !(
              "recurrence" in e ||
              "recurringEventId" in e ||
              "originalStartTime" in e
            ),
          props,
          published: publishedMeetingOf(
            e,
            last?.messages && last.event === e.id ? of : undefined
          ),
        },
      ];
    })
    .sort(
      (a, b) =>
        Number(known.get(b.of)?.event === b.id) -
        Number(known.get(a.of)?.event === a.id)
    );
  const preferred = new Map(listed.toReversed().map((e) => [e.of, e]));
  return {
    agreedOn: new Map(
      [...preferred].flatMap(([id, e]) =>
        e.props.lifeAgreed === "yes"
          ? [
              [
                id,
                {
                  link: e.props.lifeLink ?? null,
                  ...(typeof e.props.lifeUnit === "string" &&
                  e.props.lifeUnit !== ""
                    ? { unit: e.props.lifeUnit }
                    : {}),
                },
              ] as const,
            ]
          : []
      )
    ),
    listed,
    published: new Map([...preferred].map(([id, e]) => [id, e.published])),
  };
}

export type { Planned } from "./planned-appointments";
export { isAhead, isArrival, plannedOf } from "./planned-appointments";
