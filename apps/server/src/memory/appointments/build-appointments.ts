import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

import { daysBefore } from "../../core/clock";
import { writeWhole } from "../../core/files";
import { log } from "../../core/log";
import type { Appointments } from "../../records/appointment";
import { Appointment } from "../../records/appointment";
import type { AppointmentEvent } from "../../records/appointment-event";
import type { Observation } from "../../records/observation";
import { ObservationId } from "../../records/observation";
import { eventKey } from "../../records/source";
import type { CalendarEvent } from "../../sources/calendar/google-calendar-events";
import { readCalendarEvent } from "../../sources/calendar/google-calendar-events";
import { NO_DELETIONS } from "../corrections/deletions";
import type { ObservationStatusInputs } from "../corrections/status-folds";
import { observationStatusOf } from "../corrections/status-folds";
import { readObservationsAhead } from "../index/memory-reads";
import { peopleReadsOf } from "../people/people-reads";
import { readPeople } from "../people/read-people";
import { begin, checkedEntries, inputsOf, readsOf } from "../runs/run";
import { APPOINTMENTS } from "../store/memory-paths";
import { dayNow, readEventZone, wall, zoneNow } from "../time/zone-store";
import type { CitedReceipt } from "./appointments";
import {
  isAppointmentEvent,
  readAppointmentCalendar,
  readAppointmentEvents,
  readCalendarArrivals,
  readStoredAppointments,
} from "./appointments";
import type {
  ArrivalAppointment,
  Meeting,
  PublishedMeeting,
} from "./arrival-appointments";
import {
  arrivalIdOf,
  isLocalTime,
  isSameMeeting,
  isSuppressedByCancellation,
  matchingArrivalsOf,
  meetingTimeOf,
  publishedMeetingOf,
  readArrivalCancellations,
} from "./arrival-appointments";

// The appointments step (his request, 8 Nov 2026): one call reads his active facts ahead of him and groups and
// times them into appointments; code keeps the ids of those held, and takes over the id of an appointment the arrival
// reader found whose messages its facts cite (`arrivalsCitedBy`), so one meeting is one event. Extraction decides which fact holds; this step only
// reads what holds now. Rewritten whole when its inputs change. `host/outputs/appointments-calendar.ts` puts them in his
// calendar.

const APPOINTMENTS_PROMPT = "memory-appointments.v3";
/** An undated plan counts this many days after it was said. */
const UNDATED_DAYS = 30;

const occurrenceOfLine = (
  line: AppointmentEvent
): PublishedMeeting | undefined =>
  line.occurrence && {
    ...line.occurrence,
    arrivalId: line.messages ? line.appointment : undefined,
  };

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
        (typeof o.when === "string" && o.when !== ""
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

const observationIdsKeyOf = (facts: readonly string[]) =>
  facts.toSorted().join(" ");

export function appointmentReadingsOf(
  reply: unknown,
  ctx: {
    shown: ReadonlySet<string>;
    refused: readonly (readonly string[])[];
    today: string;
  }
) {
  // Whole days are written as days, timed ones with their hour, both edges real calendar dates.
  const valid = Reply.refine(
    (a) =>
      a.facts.every((f) => ctx.shown.has(f)) &&
      isLocalTime(a.start, !a.allDay) &&
      isLocalTime(a.end, !a.allDay) &&
      !isRefused(a.facts, ctx.refused) &&
      a.end.slice(0, 10) >= ctx.today &&
      a.end >= a.start
  );
  return checkedEntries(
    z.object({ appointments: z.array(z.unknown()) }).parse(reply).appointments,
    valid,
    (a) => observationIdsKeyOf(a.facts),
    () => true
  );
}

type Readings = ReturnType<typeof appointmentReadingsOf>;
/** Recover a zone-less arrival's original wall start when the night expresses the same instant in another zone. */
function isOriginalArrival(
  a: Meeting,
  id: string,
  zone: string | undefined,
  from: string
) {
  if (typeof zone !== "string" || zone === "") {
    return false;
  }
  const local = a.allDay ? null : wall(from, zone);
  const start = local ? `${local.day} ${local.hms.slice(0, 5)}` : a.start;
  return (
    arrivalIdOf({ ...a, start, zone: null }) === id &&
    isSameMeeting({ ...a, start, zone }, a)
  );
}

function isOriginalReceipt(
  a: Meeting,
  line: AppointmentEvent,
  zoned: string,
  createdAt: string | undefined,
  from: string
) {
  const stored = occurrenceOfLine(line);
  if (stored) {
    return isSameMeeting(stored, a);
  }
  return (
    zoned === line.appointment ||
    isOriginalArrival(a, line.appointment, readEventZone(createdAt), from)
  );
}

/** Only the receipts of the messages these facts cite. Nominate their matching original clocks, or the sole cited receipt
 * for verification by its provider id. Neither history size nor unrelated messages add provider calls. */
function citedReceiptsOf(
  entries: Readings["entries"],
  ahead: Observation[],
  events: ReturnType<typeof readAppointmentEvents>
) {
  const byFact = new Map(
    ahead.map((o) => {
      const key = eventKey({ id: o.source.ref, source: o.source.channel });
      const lines = (events.byMessage.get(key) ?? []).flatMap((id) => {
        const line = events.byAppointment.get(id);
        return line?.messages?.includes(key) === true &&
          (line.op === "created" || line.op === "refused")
          ? [line]
          : [];
      });
      return [o.id, lines] as const;
    })
  );
  const receipts = new Map<string, CitedReceipt>();
  for (const [i, a] of entries.entries()) {
    const citations = Map.groupBy(
      a.facts.flatMap((fact) =>
        (byFact.get(fact) ?? []).map((line) => ({ fact, line }))
      ),
      (c) => c.line
    );
    if (!citations.size) {
      continue;
    }
    const local = arrivalIdOf({ ...a, zone: null });
    const here = zoneNow();
    const zoned = arrivalIdOf({ ...a, zone: a.zone ?? here ?? null });
    const { from } = meetingTimeOf(a, here);
    for (const [line, evidence] of citations) {
      const id = line.appointment;
      const original = isOriginalReceipt(
        a,
        line,
        zoned,
        events.created.get(id)?.latest,
        from
      );
      if (!original && id !== local && citations.size > 1) {
        continue;
      }
      const receipt: CitedReceipt = receipts.get(id) ?? {
        facts: [],
        isGone: line.op === "refused",
        line,
        original: new Set<number>(),
      };
      receipt.facts.push(...evidence.map((c) => c.fact));
      if (original) {
        receipt.original.add(i);
      }
      receipts.set(id, receipt);
    }
  }
  return receipts;
}

/** Read only nominated receipts missing from this listing. Transient errors throw; a mismatched event marks only its receipt unverified. */
async function readCitedEvents(
  receipts: ReadonlyMap<string, CitedReceipt>,
  listed: readonly CalendarEvent[],
  s: { account: string; calendar: string }
) {
  const byId = new Map(listed.map((e) => [e.id, e]));
  const found: CalendarEvent[] = [];

  for (const receipt of receipts.values()) {
    const { line } = receipt;
    if (line.op !== "created" || line.calendar !== s.calendar) {
      continue;
    }
    const listedEvent = byId.get(line.event);
    const e =
      listedEvent ??
      (await readCalendarEvent(line.calendar, s.account, line.event));
    if (e === null) {
      // The watcher verifies the deletion and writes the refusal under this id.
      receipt.isGone = !listed.some(
        (other) =>
          other.extendedProperties?.private?.lifeAppointment ===
          line.appointment
      );
    } else if (!(isAppointmentEvent(e, line) && publishedMeetingOf(e))) {
      receipt.unverified = true;
      log("run.error", {
        appointment: line.appointment,
        error: "mismatched cited calendar event",
        event: line.event,
        step: "appointments",
      });
    } else if (!listedEvent) {
      found.push(e);
    }
  }
  return found;
}

function verifiedInputsOf(
  readings: Readings,
  published: ReadonlyMap<string, PublishedMeeting | undefined> | undefined,
  receipts: ReadonlyMap<string, CitedReceipt> | undefined
) {
  const unverifiedReceipts = [...(receipts?.values() ?? [])].filter(
    (r) => r.unverified === true
  );
  const unverifiedFacts = new Set(unverifiedReceipts.flatMap((r) => r.facts));
  const unverifiedIds = new Set(
    unverifiedReceipts.map((r) => r.line.appointment)
  );
  const active = readings.entries.flatMap((entry, index) =>
    entry.facts.some((f) => unverifiedFacts.has(f)) ? [] : [{ entry, index }]
  );
  const entries = active.map((a) => a.entry);
  const indexMap = new Map(active.map((a, i) => [a.index, i]));
  const verifiedReceipts = [...(receipts ?? [])].filter(
    ([, receipt]) => receipt.unverified !== true
  );
  const withReceipts = new Map(published);
  const missing = entries.map(() => new Set<string>());
  for (const [id, receipt] of verifiedReceipts) {
    if (!receipt.isGone) {
      continue;
    }
    if (!withReceipts.has(id)) {
      const stored = occurrenceOfLine(receipt.line);
      if (stored) {
        withReceipts.set(id, stored);
      }
    }
    for (const orig of receipt.original) {
      const i = indexMap.get(orig);
      if (i !== undefined) {
        missing[i]?.add(id);
      }
    }
  }
  return {
    entries,
    invalid: readings.invalid + (readings.entries.length - entries.length),
    missing,
    published: withReceipts,
    unverifiedIds,
    verifiedReceipts,
  };
}

/**
 * The model's reply checked: each appointment citing only facts it was shown, not refused (`isRefused`), ending today
 * or later, once per set of facts. Code keeps the ids: a reading takes the id of the held appointment it shares the
 * most facts with (a fact a newer one replaced counts as the newer, `replacedBy`), else a new id from its facts. A held
 * one the reply leaves out stays while every fact it cites is shown (active), none is cited by a kept one and it has
 * not ended: it goes when its facts do, never by a reading that forgot it (its event may be one he confirmed).
 */
export function checkedAppointments(
  readings: Readings,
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
    /** Appointment ids cancelled in later arrival reads (not overridden by owner Undo): excluded from kept and stays. */
    cancelled?: ReadonlySet<string>;
    /** Whether an id has calendar event lines: a held id without one gives way to the arrival's of the same start. */
    hasEvent?: (id: string) => boolean;
    held: readonly Appointment[];
    receipts?: ReadonlyMap<string, CitedReceipt>;
    refused: readonly (readonly string[])[];
    replacedBy: (fact: string) => string | undefined;
    shown: ReadonlySet<string>;
    today: string;
  }
) {
  const {
    entries,
    invalid,
    missing,
    published,
    unverifiedIds,
    verifiedReceipts,
  } = verifiedInputsOf(readings, ctx.calendar?.published, ctx.receipts);
  const arrivals = ctx.arrivals ?? [];
  const arrivalIds = new Set([
    ...arrivals.map((a) => a.id),
    ...(ctx.calendar?.agreedOn.keys() ?? []),
    ...verifiedReceipts.map(([id]) => id),
  ]);
  const matches = matchingArrivalsOf(
    arrivals.map((a) => [a.id, a.meeting] as const),
    published,
    arrivalIds
  );
  const matching = entries.map(
    (a, i) => new Set([...matches(a), ...(missing[i] ?? [])])
  );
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
        return {
          eligible:
            split || ctx.receipts?.get(h.id)?.isGone === true
              ? atStart(h.id)
              : undefined,
          facts,
          id: h.id,
        };
      }),
      ...verifiedReceipts.map(([id, receipt]) => ({
        eligible: atStart(id),
        facts: receipt.facts,
        id,
      })),
      ...arrivals.map((a) => ({ ...a, eligible: atStart(a.id) })),
    ]
  );
  // A new reading of an arrival's meeting takes its id, so the id holds once the arrival is past its window.
  const taken = new Set(ids.filter((id) => id !== undefined));
  const arrivalOf = (
    a: Meeting,
    heldId?: string,
    original?: ReadonlySet<string>
  ) => {
    const candidates = [...(original ?? []), ...matches(a, heldId)];
    const id = candidates.find((candidate) => !taken.has(candidate));
    if (typeof id === "string" && id !== "") {
      taken.add(id);
    }
    return id;
  };
  // night-never-creates (his answer 4): a reading is one Life holds or found from messages, moved or kept; one that is
  // neither, or cancelled in later messages, goes.
  const kept = entries.flatMap(({ facts, ...a }, i): Appointment[] => {
    const existingId = ids[i];
    const id =
      typeof existingId === "string" &&
      existingId !== "" &&
      ctx.hasEvent?.(existingId) !== false
        ? existingId
        : (arrivalOf(a, existingId, missing[i]) ?? existingId);
    return id !== undefined && id !== "" && ctx.cancelled?.has(id) !== true
      ? [{ ...a, id, observations: facts, timeGuessed: false }]
      : [];
  });
  const keptIds = new Set(kept.map((a) => a.id));
  const cited = new Set(kept.flatMap((a) => a.observations));
  // A held one kept as it was takes an arrival's id the same way, so its id holds past the arrival's window too.
  const stays = ctx.held
    .filter(
      (h) =>
        !keptIds.has(h.id) &&
        ctx.cancelled?.has(h.id) !== true &&
        h.observations.every((f) => ctx.shown.has(f) && !cited.has(f)) &&
        !isRefused(h.observations, ctx.refused) &&
        h.end.slice(0, 10) >= ctx.today
    )
    .map((h) =>
      ctx.hasEvent?.(h.id) === false && !unverifiedIds.has(h.id)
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
  // Every held one, so a fact that survives a deletion keeps its appointment's id; its title may not (below).
  const last = readStoredAppointments(NO_DELETIONS);
  const held = last?.appointments ?? [];
  const shownIds = new Set(
    readStoredAppointments()?.appointments.map((a) => a.id)
  );
  // Present civil date (not the historical pending-cut date) determines which meetings are still ahead.
  const presentToday = dayNow(step.now);
  const { observations, statusInputs } = await readObservationsAhead(
    peopleReadsOf(await readPeople()),
    {
      fromDay: presentToday,
      includeIds: held.flatMap((a) => a.observations),
      undatedFromDay: daysBefore(presentToday, UNDATED_DAYS),
    }
  );
  const ahead = observationsAheadOf(
    observations,
    statusInputs,
    presentToday,
    new Set(held.flatMap((a) => a.observations))
  );
  const input = {
    held: held.map((a) => ({
      end: a.end,
      observations: a.observations,
      start: a.start,
      title: shownIds.has(a.id) ? a.title : undefined,
    })),
    here: zoneNow() ?? null,
    observations: ahead.map((o) => ({
      id: o.id,
      modality: o.modality ?? null,
      quote: o.quote,
      said: o.date,
      text: o.text,
      when: o.when,
    })),
    today: presentToday,
  };
  const initialEvents = readAppointmentEvents();
  const cancelledIds = [
    ...readArrivalCancellations(
      step.now,
      undefined,
      undefined,
      undefined,
      initialEvents.restored
    ).keys(),
  ].toSorted();
  const inputs = inputsOf(APPOINTMENTS_PROMPT, {
    ...input,
    ...(cancelledIds.length > 0 ? { cancelled: cancelledIds } : {}),
  });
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
          const cancelledMap = readArrivalCancellations(
            step.now,
            undefined,
            undefined,
            undefined,
            events.restored
          );
          const cancelled = new Set(cancelledMap.keys());
          const ctx = {
            cancelled,
            held,
            refused: [...events.refused.values()],
            replacedBy: (f: string) => statusInputs.retired.get(f)?.by,
            shown: new Set(ahead.map((o) => o.id)),
            today: presentToday,
          };
          const readings = appointmentReadingsOf(reply, ctx);
          const receipts = citedReceiptsOf(readings.entries, ahead, events);
          const calendar = await readAppointmentCalendar(
            step.now,
            events.byAppointment,
            (listed, s) => readCitedEvents(receipts, listed, s)
          );
          const c = checkedAppointments(readings, {
            ...ctx,
            arrivals: arrivalsCitedBy(
              ahead,
              readCalendarArrivals(step.now, events, receipts).filter(
                (a) =>
                  !isSuppressedByCancellation(
                    a,
                    cancelledMap,
                    events.byAppointment
                  )
              )
            ),
            calendar,
            hasEvent: (id) => events.byAppointment.has(id),
            receipts,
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
  mkdirSync(dirname(APPOINTMENTS), { recursive: true });
  writeWhole(APPOINTMENTS, `${JSON.stringify(file, null, 1)}\n`);
  return step.end({ appointments: found.length, invalid, read: true });
}
