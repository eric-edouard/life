import { z } from "zod";
import { DAY, daysBefore, iso } from "../core/clock";
import { readAppended, readJson } from "../core/files";
import { digest } from "../core/hash";
import { isOn } from "../core/outputs";
import { settings } from "../core/settings";
import {
  Appointment,
  AppointmentEvent,
  Appointments,
} from "../records/appointment";
import type { Observation } from "../records/observation";
import { ObservationId } from "../records/observation";
import { eventKey } from "../records/source";
import {
  type CalendarEvent,
  readCalendarEvents,
} from "../sources/google-calendar-events";
import {
  type ArrivalAppointment,
  type Meeting,
  matchingArrivalsOf,
  publishedMeetingOf,
  readArrivalAppointments,
} from "./arrival-appointments";
import {
  APPOINTMENT_EVENTS,
  APPOINTMENTS,
  type ObservationStatusInputs,
  observationStatusOf,
} from "./memory-files";
import { begin, checkedEntries, inputsOf, readsOf } from "./run";
import { observationsNow, readPeople } from "./who";
import { dayNow, dayStart, zoneNow } from "./zones";

// The appointments step (his request, 8 Nov 2026): one call reads his active facts ahead of him and groups and
// times them into appointments; code keeps the ids of those held, and takes over the id of an appointment the arrival
// reader found whose messages its facts cite (`arrivalsCitedBy`), so one meeting is one event. Extraction decides which fact holds; this step only
// reads what holds now. Rewritten whole when its inputs change. `host/appointments-calendar.ts` puts them in his
// calendar.

const APPOINTMENTS_PROMPT = "memory-appointments.v1";
/** An undated plan counts this many days after it was said. */
const UNDATED_DAYS = 30;

export const readAppointments = () =>
  Appointments.safeParse(readJson(APPOINTMENTS)).data ?? null;

/**
 * What the calendar sync wrote: each appointment's latest event line, when it was first written (`created`), and the
 * facts of each one refused and not restored since.
 */
export const readAppointmentEvents = () =>
  readAppended(
    APPOINTMENT_EVENTS,
    AppointmentEvent,
    (last?: {
      byAppointment: Map<string, AppointmentEvent>;
      created: Map<string, string>;
      refused: Map<string, string[]>;
    }) => ({
      byAppointment: new Map(last?.byAppointment),
      created: new Map(last?.created),
      refused: new Map(last?.refused),
    }),
    (acc, e) => {
      acc.byAppointment.set(e.appointment, e);
      if (e.op === "created" && !acc.created.has(e.appointment)) {
        acc.created.set(e.appointment, e.at);
      }
      if (e.op === "refused" && e.observations) {
        acc.refused.set(e.appointment, e.observations);
      }
      if (e.op === "restored") {
        acc.refused.delete(e.appointment);
      }
    }
  );

/** Calendar evidence for both writers. Ignore an event his Remove deleted and prefer the ledger's event if Google lists two copies. */
export async function readAppointmentCalendar(
  now: Date,
  known: ReadonlyMap<string, AppointmentEvent>,
  readUnlisted?: (listed: readonly CalendarEvent[]) => Promise<CalendarEvent[]>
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
      events = events.concat(await readUnlisted(events));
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
          id: e.id,
          of,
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
                  ...(e.props.lifeUnit ? { unit: e.props.lifeUnit } : {}),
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

/** His no holds for any appointment citing every fact of one he refused, whatever its id. */
const isRefused = (
  facts: readonly string[],
  refused: readonly (readonly string[])[]
) => refused.some((r) => r.every((f) => facts.includes(f)));

/**
 * The facts the step reads: active ones for today or later (a confirmed booking is a fact; a hypothesis never), undated
 * plans said in the last `UNDATED_DAYS`, and every
 * active fact a held appointment cites, whatever its age.
 */
export function observationsAheadOf(
  observations: Observation[],
  statusInputs: ObservationStatusInputs,
  today: string,
  held: ReadonlySet<string>
) {
  const since = daysBefore(today, UNDATED_DAYS);
  return observations.filter(
    (o) =>
      observationStatusOf(o, statusInputs).state === "active" &&
      (held.has(o.id) ||
        (o.when
          ? o.when >= today && o.modality !== "conditional"
          : o.modality === "plan" && o.date >= since))
  );
}

/** One appointment as the model gives it: a place it writes empty or too long is no place. */
const Reply = z.object({
  allDay: Appointment.shape.allDay,
  end: Appointment.shape.end,
  facts: z.array(ObservationId).min(1),
  place: Appointment.shape.place.catch(null),
  start: Appointment.shape.start,
  timeGuessed: z.boolean().default(false),
  title: Appointment.shape.title,
  zone: Appointment.shape.zone.default(null),
});

/**
 * Which held appointment each reading is: the pairs sharing facts, the most alike first (shared over all their
 * facts), each held id to one reading at most; undefined for a new one.
 */
export function heldIdsOf(
  readings: readonly (readonly string[])[],
  held: readonly {
    facts: readonly string[];
    id: string;
    eligible?: (index: number) => boolean;
  }[]
) {
  const pairs = readings
    .flatMap((r, i) =>
      held
        .filter((h) => h.eligible?.(i) !== false)
        .map((h) => ({
          i,
          id: h.id,
          score:
            r.filter((f) => h.facts.includes(f)).length /
            new Set([...r, ...h.facts]).size,
        }))
    )
    .filter((p) => p.score > 0)
    .toSorted((a, b) => b.score - a.score);
  const ids: (string | undefined)[] = readings.map(() => undefined);
  const taken = new Set<string>();
  for (const p of pairs) {
    if (ids[p.i] === undefined && !taken.has(p.id)) {
      ids[p.i] = p.id;
      taken.add(p.id);
    }
  }
  return ids;
}

/**
 * The model's reply checked: each appointment citing only facts it was shown, not refused (`isRefused`), ending today
 * or later, once per set of facts. Code keeps the ids: a reading takes the id of the held appointment it shares the
 * most facts with (a fact a newer one replaced counts as the newer, `replacedBy`), else a new id from its facts. A held
 * one the reply leaves out stays while every fact it cites is shown (active), none is cited by a kept one and it has
 * not ended: it goes when its facts do, never by a reading that forgot it (its event may be one he confirmed).
 */
export function checkedAppointments(
  reply: unknown,
  ctx: {
    /** The arrival's appointments, each with the shown facts citing its messages and when it starts: a reading of them, or of its start, takes its id. */
    arrivals?: readonly {
      facts: readonly string[];
      id: string;
      meeting: Meeting;
    }[];
    calendar?: Pick<
      Awaited<ReturnType<typeof readAppointmentCalendar>>,
      "agreedOn" | "published"
    >;
    /** Whether an id has calendar event lines: a held id without one gives way to the arrival's of the same start. */
    hasEvent?: (id: string) => boolean;
    held: readonly Appointment[];
    refused: readonly (readonly string[])[];
    replacedBy: (fact: string) => string | undefined;
    shown: ReadonlySet<string>;
    today: string;
  }
) {
  // Whole days are written as days, timed ones with their hour, both edges alike.
  const valid = Reply.refine(
    (a) =>
      a.facts.every((f) => ctx.shown.has(f)) &&
      a.allDay === !a.start.includes(" ") &&
      a.allDay === !a.end.includes(" ") &&
      !isRefused(a.facts, ctx.refused) &&
      a.end.slice(0, 10) >= ctx.today &&
      a.end >= a.start
  );
  const observationIdsKeyOf = (facts: readonly string[]) =>
    facts.toSorted().join(" ");
  const { entries, invalid } = checkedEntries(
    z.object({ appointments: z.array(z.unknown()) }).parse(reply).appointments,
    valid,
    (a) => observationIdsKeyOf(a.facts),
    () => true
  );
  const arrivals = ctx.arrivals ?? [];
  const arrivalIds = new Set([
    ...arrivals.map((a) => a.id),
    ...(ctx.calendar?.agreedOn.keys() ?? []),
  ]);
  const matches = matchingArrivalsOf(
    arrivals.map((a) => [a.id, a.meeting] as const),
    ctx.calendar?.published,
    ctx.calendar?.agreedOn.keys()
  );
  const matching = entries.map((a) => new Set(matches(a)));
  const atStart = (id: string) => (i: number) => matching[i]?.has(id) === true;
  const ids = heldIdsOf(
    entries.map((a) => a.facts),
    // A held fact can move its meeting. An arrival's message can describe several meetings, so its vote needs a matching start.
    [
      ...ctx.held.map((h) => {
        const facts = h.observations.map((f) => ctx.replacedBy(f) ?? f);
        const split =
          arrivalIds.has(h.id) &&
          entries.filter((a) => a.facts.some((f) => facts.includes(f))).length >
            1;
        return { eligible: split ? atStart(h.id) : undefined, facts, id: h.id };
      }),
      ...arrivals.map((a) => ({ ...a, eligible: atStart(a.id) })),
    ]
  );
  // A new id is its facts' hash, hashed again while another appointment has it (a held one first read from them).
  const used = new Set([
    ...ctx.held.map((h) => h.id),
    ...arrivalIds,
    ...ids.filter(Boolean),
  ]);
  const newId = (facts: readonly string[]) => {
    let id = `apt_${digest("sha1", observationIdsKeyOf(facts), 12)}`;
    while (used.has(id)) {
      id = `apt_${digest("sha1", id, 12)}`;
    }
    used.add(id);
    return id;
  };
  // A new reading of an arrival's meeting takes its id, so the id holds once the arrival is past its window.
  const taken = new Set(ids.filter((id) => id !== undefined));
  const arrivalOf = (a: Meeting, heldId?: string) => {
    const id = matches(a, heldId).find((candidate) => !taken.has(candidate));
    if (id) {
      taken.add(id);
    }
    return id;
  };
  const kept = entries.map(
    ({ facts, ...a }, i): Appointment => ({
      ...a,
      id:
        (ids[i] && ctx.hasEvent?.(ids[i]) !== false
          ? ids[i]
          : (arrivalOf(a, ids[i]) ?? ids[i])) ?? newId(facts),
      observations: facts,
    })
  );
  const keptIds = new Set(kept.map((a) => a.id));
  const cited = new Set(kept.flatMap((a) => a.observations));
  // A held one kept as it was takes an arrival's id the same way, so its id holds past the arrival's window too.
  const stays = ctx.held
    .filter(
      (h) =>
        !keptIds.has(h.id) &&
        h.observations.every((f) => ctx.shown.has(f) && !cited.has(f)) &&
        !isRefused(h.observations, ctx.refused) &&
        h.end.slice(0, 10) >= ctx.today
    )
    .map((h) =>
      ctx.hasEvent?.(h.id) === false
        ? { ...h, id: arrivalOf(h, h.id) ?? h.id }
        : h
    );
  return { appointments: [...kept, ...stays], invalid };
}

/** The arrival's appointments with the facts that cite their messages (a fact's source as `eventKey`) and their meeting key. */
export const arrivalsCitedBy = (
  facts: readonly Pick<Observation, "id" | "source">[],
  arrivals: readonly Pick<
    ArrivalAppointment,
    "allDay" | "end" | "id" | "messages" | "start" | "zone"
  >[]
) =>
  arrivals.map((a) => ({
    facts: facts
      .filter((o) =>
        a.messages.includes(
          eventKey({ id: o.source.ref, source: o.source.channel })
        )
      )
      .map((o) => o.id),
    id: a.id,
    meeting: { allDay: a.allDay, end: a.end, start: a.start, zone: a.zone },
  }));

/** The nightly step: the appointments ahead of him, read again when their facts, the held ones or his day changed. */
export async function appointments() {
  const step = await begin("appointments", "main", {
    prompt: APPOINTMENTS_PROMPT,
  });
  const { observations, statusInputs } = await observationsNow(
    await readPeople()
  );
  const last = readAppointments();
  const held = last?.appointments ?? [];
  const ahead = observationsAheadOf(
    observations,
    statusInputs,
    step.today,
    new Set(held.flatMap((a) => a.observations))
  );
  const input = {
    held: held.map((a) => ({
      end: a.end,
      observations: a.observations,
      start: a.start,
      title: a.title,
    })),
    here: zoneNow() ?? null,
    observations: ahead.map((o) => ({
      id: o.id,
      said: o.date,
      text: o.text,
      when: o.when,
    })),
    today: step.today,
  };
  const inputs = inputsOf(APPOINTMENTS_PROMPT, input);
  if (last?.inputs === inputs) {
    return step.end({ appointments: held.length, read: false });
  }
  // A failed call, or a reply with no appointment it could keep, keeps the last ones: the next night reads again.
  const checked =
    ahead.length === 0
      ? { appointments: [], invalid: 0 }
      : await step.attempt(async () => {
          const reply = await step.ask({
            dir: step.dir,
            input,
            prompt: APPOINTMENTS_PROMPT,
            reads: readsOf(
              ahead.map((o) => ({ source: o.source.channel, unit: o.unit }))
            ),
          });
          const events = readAppointmentEvents();
          const calendar = await readAppointmentCalendar(
            step.now,
            events.byAppointment
          );
          const c = checkedAppointments(reply, {
            arrivals: arrivalsCitedBy(ahead, readArrivalAppointments(step.now)),
            calendar,
            hasEvent: (id) => events.byAppointment.has(id),
            held,
            refused: [...events.refused.values()],
            replacedBy: (f) => statusInputs.retired.get(f)?.by,
            shown: new Set(ahead.map((o) => o.id)),
            today: step.today,
          });
          if (c.appointments.length === 0 && c.invalid > 0) {
            throw new Error(`no valid appointment (${c.invalid} invalid)`);
          }
          return c;
        });
  if (!checked) {
    return step.end({ appointments: held.length, read: false });
  }
  const { appointments: found, invalid } = checked;
  const file: Appointments = {
    appointments: found,
    built: step.now.toISOString(),
    inputs,
    madeBy: step.madeBy(APPOINTMENTS_PROMPT),
    schemaVersion: 1,
  };
  await Bun.write(APPOINTMENTS, `${JSON.stringify(file, null, 1)}\n`);
  return step.end({ appointments: found.length, invalid, read: true });
}
