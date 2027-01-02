import { clock, DAY, iso } from "../../core/clock";
import { pushIdOf } from "../../core/push-id";
import { redact } from "../../core/redact";
import type { AppointmentEvent } from "../../records/appointment-event";
import type { SourceEvent } from "../../records/source";
import {
  readAppointmentCalendar,
  readAppointmentEvents,
  readStoredAppointments,
} from "../appointments/appointments";
import type { PublishedMeeting } from "../appointments/arrival-appointments";
import {
  ARRIVAL_APPOINTMENT_DAYS,
  meetingTimeOf,
  readArrivalAppointments,
} from "../appointments/arrival-appointments";
import type { Planned } from "../appointments/planned-appointments";
import { isArrival, plannedOf } from "../appointments/planned-appointments";
import { visibleMatterBookOf } from "../matters/matter-hidden-sources";
import { matterOfSteps } from "../matters/matter-steps";
import type { readMatterBook } from "../matters/matters";
import type { People } from "../people/read-people";
import { readIndex } from "../store/read-index";
import { zoneNow } from "../time/zone-store";
import { messageWordsOf } from "../units/read-files";
import { clip, speakerOf } from "../units/units";

// One appointment as the phone's event sheet shows it (the designer's ruling of 21 Nov 2026): `read_life_calendar_appointment` by
// its push's id or its own, and `fetch` of its `apt_` ref. Worked out when read from the night's appointments, the
// arrival's (`memory/appointments/arrival-appointments.ts`) and the calendar sync's lines; nothing is stored for it.

/** Where an observation was said: its source and the message (or turn) it cites, from the index; null when none. */
export const readObservationSource = (id: string) =>
  readIndex((db) =>
    db
      .query<{ channel: string; ref: string }, [string]>(
        "select channel, ref from observations where id = ?"
      )
      .get(id)
  );

/** What the sheet reads, once per request: the people, the matter book, and a message by its key (`find-refs.ts`). */
export interface AppointmentReads {
  book: () => ReturnType<typeof readMatterBook>;
  message: (key: string) => SourceEvent | null;
  people: () => Promise<People>;
  published?: (last: AppointmentEvent) => Promise<PublishedMeeting | undefined>;
}

/** The message an appointment was read from: the arrival's one holding its quote (else its newest), else the night's first fact that opens. */
function sourceMessageOf(
  a: { messages: string[]; quote: string } | undefined,
  observations: readonly string[],
  reads: AppointmentReads
) {
  if (a) {
    const events = a.messages.toReversed().map(reads.message);
    const quoted = events.find((e) =>
      e ? messageWordsOf(e.text).includes(a.quote) : false
    );
    const found = quoted ?? events.find(Boolean);
    if (found) {
      return found;
    }
  }
  for (const id of observations) {
    const ref = readObservationSource(id);
    const e = ref && reads.message(`${ref.channel}|${ref.ref}`);
    if (e) {
      return e;
    }
  }
  return null;
}

/**
 * The appointment `q` names (its id, or its push's id), only one the sync wrote (an event line), as the calendar holds
 * it: the night's reading, and the arrival of the same id or meeting (read back to its first event, past the arrival's
 * window); null when Life holds none.
 */
async function readWrittenAppointment(
  q: { appointment?: string; pushId?: string },
  now: Date,
  readPublished: AppointmentReads["published"]
) {
  const { byAppointment, created, restored } = readAppointmentEvents();
  const id =
    q.appointment ??
    [...byAppointment.keys()].find((k) => pushIdOf(k) === q.pushId);
  if (typeof id !== "string" || id === "") {
    return null;
  }
  const last = byAppointment.get(id);
  if (!last) {
    return null;
  }
  const published = await readPublished?.(last);
  const firstAt = created.get(id)?.first;
  // Every arrival the sync could have read when it first wrote it: its whole window before that.
  const arrivals = readArrivalAppointments(
    now,
    undefined,
    typeof firstAt === "string" && firstAt !== ""
      ? iso(Date.parse(firstAt) - ARRIVAL_APPOINTMENT_DAYS * DAY)
      : undefined,
    undefined,
    restored
  );
  const night = readStoredAppointments()?.appointments ?? [];
  // A different published arrival can look like this meeting in the current zone. Use the watcher's bounds for the join.
  const calendar =
    readPublished &&
    night.length &&
    arrivals.some(
      (other) =>
        other.id !== id && byAppointment.get(other.id)?.op === "created"
    )
      ? await readAppointmentCalendar(now, byAppointment)
      : undefined;
  const bounds =
    calendar?.published ?? new Map<string, PublishedMeeting | undefined>();
  bounds.set(id, published);

  // The sync's own choice (`plannedOf`); one already over is as it was read.
  const a: Planned | undefined =
    plannedOf(
      night,
      arrivals,
      calendar?.agreedOn ?? new Map(),
      (k) => byAppointment.has(k),
      now,
      bounds
    ).find((p) => p.id === id) ??
    night.find((x) => x.id === id) ??
    arrivals.find((x) => x.id === id);
  if (!a) {
    return null;
  }
  const { arrival, observations } = isArrival(a)
    ? { arrival: a, observations: [] }
    : a;
  return {
    a,
    arrival,
    firstAt,
    id,
    last,
    observations,
    published,
  };
}

/** The appointment `q` names as the sheet shows it (`readWrittenAppointment`); null when Life holds none. */
export async function readAppointmentSheet(
  q: { appointment?: string; pushId?: string },
  reads: AppointmentReads,
  now = clock()
) {
  const held = await readWrittenAppointment(q, now, reads.published);
  if (!held) {
    return null;
  }
  const { a, arrival, firstAt, id, last, observations } = held;
  const fallback = meetingTimeOf(a, zoneNow());
  const stored = last.occurrence
    ? {
        allDay: Boolean(last.occurrence.allDay),
        from: last.occurrence.from,
        to: last.occurrence.to,
      }
    : undefined;
  const when = held.published ?? stored ?? fallback;
  const e = sourceMessageOf(arrival, observations, reads);
  const people = await reads.people();
  const matter = matterOfSteps(visibleMatterBookOf(await reads.book()), [
    ...(arrival ? [arrival.unit] : []),
    ...observations,
  ]);
  return {
    addedAt: firstAt ?? null,
    allDay: Boolean(when.allDay),
    appointment: id,
    endsAt: when.to,
    from: e && {
      at: e.at,
      chat: e.chat,
      message: `msg:${e.source}|${e.id}`,
      sender: people.partyOf(speakerOf(e.source, e, people.resolve)),
      text: clip(redact(messageWordsOf(e.text)), 300),
    },
    link: arrival?.link ?? null,
    matterId: matter?.id ?? null,
    pushId: pushIdOf(id),
    removedAt: last.op === "refused" ? last.at : null,
    startsAt: when.from,
    title: a.title,
    where: a.place,
  };
}
export type AppointmentSheet = NonNullable<
  Awaited<ReturnType<typeof readAppointmentSheet>>
>;
