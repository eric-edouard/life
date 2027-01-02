import { z } from "zod";

import { DAY, daysBefore, HOUR, iso } from "../../core/clock";
import { digest } from "../../core/hash";
import { isTimeZone } from "../../core/time-zone";
import { isPromptFamily } from "../../models/prompt-parts";
import type { Appointment } from "../../records/appointment";
import { AppointmentId } from "../../records/appointment";
import type { AppointmentEvent } from "../../records/appointment-event";
import type { ModelAnalysisResult } from "../../records/model-analysis-result";
import {
  ARRIVAL_APPOINTMENT_READ,
  ArrivalAppointmentReply,
} from "../../records/model-analysis-result";
import type { CalendarEvent } from "../../sources/calendar/google-calendar-events";
import {
  isChatMessageGone,
  isChatMessageTouched,
} from "../corrections/chat-deletions";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isGone } from "../corrections/deletions";
import { READS, readRepliesSince } from "../people/read-replies";
import { READ_REPLIES } from "../store/memory-paths";
import { dayStart, zoneNow } from "../time/zone-store";
import { span } from "../units/episode-span";
import { locate } from "../units/quote-check";

// The appointments agreed in new lines (the arrival reader's `arrival_appointment` read, his word of 21 Nov 2026):
// worked out when read from its stored replies, never stored apart. The calendar sync (`host/outputs/appointments-calendar.ts`)
// writes them within minutes; the night's appointments step takes over the id of one its facts cite.

/** How far back the arrival's appointments are read: the sync, his Undo, the event sheet and the night's takeover. */
export const ARRIVAL_APPOINTMENT_DAYS = 30;

/** An appointment agreed in new lines: its id is its meeting key's hash, the same whichever lines agreed it. */
export type ArrivalAppointment = Omit<
  Appointment,
  "observations" | "timeGuessed"
> & {
  /** When the read was made. */
  at: string;
  /** A meeting link copied exactly from the lines (https). */
  link: string | null;
  /** The keys of the messages it was read from, oldest first. */
  messages: string[];
  quote: string;
  unit: string;
};

export type Meeting = Pick<Appointment, "allDay" | "end" | "start" | "zone">;

/** Calendar bounds: whole civil dates (exclusive end) or instants, with the source timing last written. */
export interface PublishedMeeting {
  allDay?: boolean;
  /** The ledger's arrival ID identifies its original clock even after its reply expires. */
  arrivalId?: string;
  from: string;
  /** The local start string written when this event was published (for preserving start across end-only edits). */
  start?: string;
  timing?: string;
  to: string;
  /** The IANA zone used when this event was published. */
  zone?: string;
}

const publishedMetaOf = (e: CalendarEvent | undefined) => {
  const props = e?.extendedProperties?.private;
  const lifeZone = props?.lifeZone;
  const zone =
    typeof lifeZone === "string" && lifeZone !== "" && isTimeZone(lifeZone)
      ? lifeZone
      : undefined;
  return {
    start: props?.lifeStart,
    timing: props?.lifeTiming,
    zone,
  };
};

export function publishedMeetingOf(
  e: CalendarEvent | undefined,
  arrivalId?: string
): PublishedMeeting | undefined {
  if (!e) {
    return undefined;
  }
  const { start, timing, zone } = publishedMetaOf(e);
  const meta = {
    arrivalId,
    timing,
    ...(typeof zone === "string" && zone !== "" ? { zone } : {}),
  };
  const startDate = e.start?.date;
  const endDate = e.end?.date;
  if (
    typeof startDate === "string" &&
    startDate !== "" &&
    typeof endDate === "string" &&
    endDate !== "" &&
    startDate < endDate
  ) {
    return { ...meta, allDay: true, from: startDate, to: endDate };
  }
  const from = Date.parse(e.start?.dateTime ?? "");
  const to = Date.parse(e.end?.dateTime ?? "");
  return Number.isFinite(from) && to > from
    ? {
        ...meta,
        from: new Date(from).toISOString(),
        ...(typeof start === "string" && start !== "" ? { start } : {}),
        to: new Date(to).toISOString(),
      }
    : undefined;
}

export const meetingTimingOf = (a: Meeting) =>
  digest("sha1", JSON.stringify([a.start, a.end, a.allDay, a.zone]), 12);

function preservedPublishedTimeOf(
  a: Meeting,
  published: PublishedMeeting,
  here: string | undefined
):
  | { allDay: boolean; from: string; to: string; zone: string | undefined }
  | undefined {
  if (a.allDay !== Boolean(published.allDay)) {
    return undefined;
  }
  if (published.timing === meetingTimingOf(a)) {
    return {
      allDay: a.allDay,
      from: published.from,
      to: published.to,
      zone: published.zone ?? a.zone ?? here,
    };
  }
  // An end-only edit on an unzoned event keeps its confirmed start and resolves the new end in its publication zone.
  if (
    !((typeof a.zone === "string" && a.zone !== "") || a.allDay) &&
    published.start === a.start &&
    typeof published.zone === "string" &&
    published.zone !== ""
  ) {
    const resolved = span({ ...a, day: a.start }, published.zone);
    return {
      allDay: false,
      from: published.from,
      to:
        resolved.to > published.from
          ? resolved.to
          : iso(Date.parse(published.from) + HOUR),
      zone: published.zone,
    };
  }
  return undefined;
}

/**
 * A published zone-less time survives travel until the source changes its local time. Without an event (including Undo),
 * resolve it in its own zone, else where he is now (`here`).
 */
export function meetingTimeOf(
  a: Meeting,
  here: string | undefined,
  published?: PublishedMeeting
) {
  const kept = published && preservedPublishedTimeOf(a, published, here);
  if (kept) {
    return kept;
  }
  const zone = a.zone ?? here;
  return { ...span({ ...a, day: a.start }, zone), zone };
}

/** A whole day's start where it is: its zone's midnight (two names of one zone are one). */
const dayAtOf = (a: Meeting) =>
  dayStart(a.start.slice(0, 10), a.zone ?? undefined).toISOString();

const resolvedStartOf = (a: Meeting) =>
  a.allDay
    ? dayStart(a.start.slice(0, 10), a.zone ?? undefined).toISOString()
    : span({ ...a, day: a.start }, a.zone ?? undefined).from;

/**
 * One meeting's key, for its id: when its zone is named, its resolved start instant, or its day's midnight there when
 * whole (two names of one zone are one meeting; two calls at 10:00, or two days, in two zones are two); else its local
 * start, which no move of his changes.
 */
export const meetingKeyOf = (a: Meeting) => {
  if (typeof a.zone !== "string" || a.zone === "") {
    return `${a.start} `;
  }
  const start = resolvedStartOf(a);
  return a.allDay ? `day ${start}` : start;
};

export const arrivalIdOf = (a: Meeting) =>
  `apt_${digest("sha1", `arrival ${meetingKeyOf(a)}`, 12)}`;

/**
 * Whether two readings are one meeting, the one rule of the sync's join and the night's takeover: one start instant
 * when timed; one day when whole, and one midnight when both name a zone (a reading without a zone is where he is).
 */
export const isSameMeeting = (
  a: Meeting | PublishedMeeting,
  b: Meeting,
  publishedB?: PublishedMeeting
) => {
  const here = zoneNow();
  if ("from" in a) {
    if (
      Boolean(a.allDay) !== b.allDay ||
      a.from !==
        meetingTimeOf(
          b,
          here,
          publishedB ??
            (typeof b.zone === "string" &&
            b.zone !== "" &&
            a.arrivalId === arrivalIdOf(b)
              ? a
              : undefined)
        ).from
    ) {
      return false;
    }
    if (!(a.allDay === true && typeof b.zone === "string" && b.zone !== "")) {
      return true;
    }
    const day = { ...b, end: daysBefore(a.to, 1), start: a.from };
    const unzoned = { ...day, zone: null };
    return typeof a.arrivalId === "string" && a.arrivalId !== ""
      ? [arrivalIdOf(day), arrivalIdOf(unzoned)].includes(a.arrivalId)
      : typeof a.timing !== "string" ||
          a.timing === "" ||
          [meetingTimingOf(day), meetingTimingOf(unzoned)].includes(a.timing);
  }
  if (a.allDay !== b.allDay) {
    return false;
  }
  if (!a.allDay) {
    return (
      meetingTimeOf(a, here).from === meetingTimeOf(b, here, publishedB).from
    );
  }
  return (
    a.start === b.start &&
    (!(
      typeof a.zone === "string" &&
      a.zone !== "" &&
      typeof b.zone === "string" &&
      b.zone !== ""
    ) ||
      dayAtOf(a) === dayAtOf(b))
  );
};

/** Both the night and the watcher match against the event an arrival already owns, even after its reply leaves the window. */
export function matchingArrivalsOf(
  arrivals: Iterable<readonly [string, Meeting]>,
  published?: ReadonlyMap<string, PublishedMeeting | undefined>,
  agreedIds: Iterable<string> = []
) {
  const meetings = new Map<string, Meeting | PublishedMeeting>(arrivals);
  for (const id of new Set([...meetings.keys(), ...agreedIds])) {
    const bounds = published?.get(id);
    if (bounds) {
      meetings.set(
        id,
        bounds.allDay === true && meetings.has(id)
          ? { ...bounds, arrivalId: id }
          : bounds
      );
    }
  }
  return (meeting: Meeting, nightId?: string) => {
    const ids = [...meetings]
      .filter(([, arrival]) =>
        isSameMeeting(
          arrival,
          meeting,
          typeof nightId === "string" && nightId !== ""
            ? published?.get(nightId)
            : undefined
        )
      )
      .map(([id]) => id);
    // A named venue and an unspecified venue can both fit a civil day. Prefer its original arrival ID when known.
    if (meeting.allDay && ids.length > 1) {
      const exact = arrivalIdOf(meeting);
      if (ids.includes(exact)) {
        return [exact];
      }
    }
    return ids;
  };
}

/** Latest non-overridden cancellation instant per appointment id across `lines`, order-independent (`Date.parse`). */
function latestCancellationsOf(
  lines: readonly ModelAnalysisResult[],
  restored?: ReadonlyMap<string, string>
): Map<string, string> {
  const cancelled = new Map<string, string>();
  for (const l of lines) {
    if (
      !(
        l.read === ARRIVAL_APPOINTMENT_READ &&
        !l.reply.agreed &&
        l.reply.cancelled &&
        isPromptFamily(l.madeBy.prompt, READS.arrival_appointment.prompt)
      )
    ) {
      continue;
    }
    const atMs = Date.parse(l.at);
    for (const c of l.reply.cancelled) {
      const restoredAt = restored?.get(c.id);
      if (restoredAt !== undefined && Date.parse(restoredAt) > atMs) {
        continue;
      }
      const prev = cancelled.get(c.id);
      if (prev === undefined || atMs > Date.parse(prev)) {
        cancelled.set(c.id, l.at);
      }
    }
  }
  return cancelled;
}

/** The one rule of what is an arrival appointment: an agreed line of the current prompt family, not superseded by a newer cancellation (unless overridden by a newer owner Undo), the first surviving one per meeting (`meetingKeyOf`: one meeting, one id). */
export function arrivalAppointmentsOf(
  lines: ModelAnalysisResult[],
  restored?: ReadonlyMap<string, string>
) {
  const cancelled = latestCancellationsOf(lines, restored);
  const ids = new Set<string>();
  return lines.flatMap((l): ArrivalAppointment[] => {
    if (
      !(
        l.read === ARRIVAL_APPOINTMENT_READ &&
        l.reply.agreed &&
        isPromptFamily(l.madeBy.prompt, READS.arrival_appointment.prompt)
      )
    ) {
      return [];
    }
    const id = arrivalIdOf(l.reply);
    const cancelledAt = cancelled.get(id);
    if (
      cancelledAt !== undefined &&
      Date.parse(l.at) <= Date.parse(cancelledAt)
    ) {
      return [];
    }
    if (ids.has(id)) {
      return [];
    }
    ids.add(id);
    const { agreed: _, people: __, ...r } = l.reply;
    return [
      {
        ...r,
        at: l.at,
        id,
        messages: l.messages,
        unit: l.unit,
      },
    ];
  });
}

/** Appointment ids cancelled in non-deleted arrival reads and not superseded by a newer agreement or owner Undo (`restored`). */
export function readArrivalCancellations(
  now: Date,
  where = READ_REPLIES,
  from?: string,
  d = deletionsNow(),
  restored?: ReadonlyMap<string, string>
): Map<string, string> {
  const window = iso(now.getTime() - ARRIVAL_APPOINTMENT_DAYS * DAY);
  const since =
    from !== undefined && from !== "" && from < window ? from : window;
  const lines = readRepliesSince(
    iso(Date.parse(since) - 2 * DAY),
    ARRIVAL_APPOINTMENT_READ,
    where
  ).filter((l) => l.at >= since && !isReadFromDeleted(l, d));
  const cancelled = latestCancellationsOf(lines, restored);
  if (cancelled.size === 0) {
    return cancelled;
  }
  const latestAgreed = new Map<string, string>();
  for (const l of lines) {
    if (
      !(
        l.read === ARRIVAL_APPOINTMENT_READ &&
        l.reply.agreed &&
        isPromptFamily(l.madeBy.prompt, READS.arrival_appointment.prompt)
      )
    ) {
      continue;
    }
    const id = arrivalIdOf(l.reply);
    const prev = latestAgreed.get(id);
    if (prev === undefined || Date.parse(l.at) > Date.parse(prev)) {
      latestAgreed.set(id, l.at);
    }
  }
  for (const [id, cancelledAt] of cancelled) {
    const agreedAt = latestAgreed.get(id);
    if (
      agreedAt !== undefined &&
      Date.parse(agreedAt) > Date.parse(cancelledAt)
    ) {
      cancelled.delete(id);
    }
  }
  return cancelled;
}

/** Whether an arrival appointment is suppressed by an active cancellation (directly by id, or by matching a cancelled appointment's stored occurrence at or before the cancellation instant). */
export function isSuppressedByCancellation(
  a: Pick<
    ArrivalAppointment,
    "allDay" | "at" | "end" | "id" | "start" | "zone"
  >,
  cancelled: ReadonlyMap<string, string>,
  byAppointment: ReadonlyMap<string, AppointmentEvent>
): boolean {
  const arrivalAtMs = Date.parse(a.at);
  const directAt = cancelled.get(a.id);
  if (directAt !== undefined && arrivalAtMs <= Date.parse(directAt)) {
    return true;
  }
  for (const [cancelledId, cancelledAt] of cancelled) {
    if (arrivalAtMs > Date.parse(cancelledAt)) {
      continue;
    }
    const occ = byAppointment.get(cancelledId)?.occurrence;
    if (occ && isSameMeeting(occ, a)) {
      return true;
    }
  }
  return false;
}

/** A message's key (`eventKey`) as its source and id. */
export const messageOfKey = (key: string) => {
  const at = key.indexOf("|");
  return { id: key.slice(at + 1), source: key.slice(0, at) };
};

/** Whether a read rests on words he deleted or cut: one of its messages, or its unit. */
const isReadFromDeleted = (l: ModelAnalysisResult, d: Deletions) =>
  l.read === ARRIVAL_APPOINTMENT_READ &&
  (isGone(l.unit, d) ||
    l.messages.some((key) => {
      const { id, source } = messageOfKey(key);
      return isChatMessageTouched(source, id, d);
    }));

/**
 * What every agreed read since `from`, past meetings too, says a removal rests on: whether a message went whole (itself,
 * or the whole unit a read of it was made in), and the reads still holding a message that did not.
 */
export function readArrivalEvidence(
  from: string,
  d: Deletions,
  where = READ_REPLIES
) {
  const reads = readRepliesSince(
    iso(Date.parse(from) - 2 * DAY),
    ARRIVAL_APPOINTMENT_READ,
    where
  ).flatMap((l) =>
    l.read === ARRIVAL_APPOINTMENT_READ && l.reply.agreed
      ? [{ messages: l.messages, reply: l.reply, unit: l.unit }]
      : []
  );
  const ofGoneUnits = new Set(
    reads.flatMap((r) => (isGone(r.unit, d) ? r.messages : []))
  );
  const isGoneWhole = (key: string) => {
    const { id, source } = messageOfKey(key);
    return ofGoneUnits.has(key) || isChatMessageGone(source, id, d);
  };
  return {
    isGoneWhole,
    surviving: reads.flatMap((r) =>
      r.messages.every(isGoneWhole) ? [] : [r.reply]
    ),
  };
}

/** The arrival appointments read in the last `ARRIVAL_APPOINTMENT_DAYS` (a read is filed by its first line's month, at most two days before it). */
export function readArrivalAppointments(
  now: Date,
  where = READ_REPLIES,
  /** Read back to here instead when it is earlier: the sheet of an event written before the window. */
  from?: string,
  /** What he deleted: a read from those words is left out. */
  d = deletionsNow(),
  /** Latest owner Undo (`restored`) instant per appointment id: overrides older cancellations. */
  restored?: ReadonlyMap<string, string>
) {
  const window = iso(now.getTime() - ARRIVAL_APPOINTMENT_DAYS * DAY);
  const since =
    from !== undefined && from !== "" && from < window ? from : window;
  const lines = readRepliesSince(
    iso(Date.parse(since) - 2 * DAY),
    ARRIVAL_APPOINTMENT_READ,
    where
  ).filter((l) => !isReadFromDeleted(l, d));
  // The sheet sees the same current reading as the watcher, with older replies only filling missing meetings.
  return arrivalAppointmentsOf(
    [
      ...lines.filter((l) => l.at >= window),
      ...(since < window
        ? lines.filter((l) => l.at >= since && l.at < window)
        : []),
    ],
    restored
  );
}

/** The reply as the model gives it, before the checks: strict, a field it invents refuses it. */
const Said = z.union([
  z
    .object({
      agreed: z.literal(true),
      allDay: z.boolean(),
      end: z.string().nullable(),
      link: z.string().nullable(),
      people: z.array(z.string()),
      place: z.string().nullable(),
      quote: z.string(),
      start: z.string(),
      title: z.string(),
      zone: z.string().nullable(),
    })
    .strict(),
  z
    .object({
      agreed: z.literal(false),
      cancelled: z
        .array(
          z
            .object({
              id: AppointmentId,
              quote: z.string().min(1),
            })
            .strict()
        )
        .max(10)
        .optional(),
    })
    .strict(),
]);
const Stored = ArrivalAppointmentReply.shape.reply;

/** A local time an hour later (`YYYY-MM-DD HH:MM`, no zone). */
const hourAfter = (local: string) =>
  iso(Date.parse(`${local.replace(" ", "T")}Z`) + HOUR)
    .slice(0, 16)
    .replace("T", " ");

const TIMED = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const URLS = /https:\/\/[^\s<>"]+/g;
const TRAILING = /[.,;:!?'"\]>]+$/;

/** Whether `local` is a real calendar day (`YYYY-MM-DD`), or a real day and time (`YYYY-MM-DD HH:MM`) when `timed`. */
export const isLocalTime = (local: string, timed: boolean) => {
  const shape = timed ? TIMED : DAY_ONLY;
  const at = Date.parse(
    `${local.replace(" ", "T")}${timed ? ":00" : "T00:00:00"}Z`
  );
  // A day or an hour out of range rolls over or fails to parse: written back, it is not the same text.
  return (
    shape.test(local) &&
    !Number.isNaN(at) &&
    iso(at).slice(0, local.length).replace("T", " ") === local
  );
};

/** The https addresses the lines hold, each whole: trailing punctuation and a closing bracket it did not open left out. */
const urlsOf = (lines: string[]) =>
  (lines.join("\n").match(URLS) ?? []).map((u) => {
    const trimmed = u.replace(TRAILING, "");
    const isOpen = (trimmed.match(/\(/g) ?? []).length;
    return trimmed.endsWith(")") && (trimmed.match(/\)/g) ?? []).length > isOpen
      ? trimmed.slice(0, -1)
      : trimmed;
  });

/** A link kept only when the lines hold that https address whole and it parses; else none (the appointment kept). */
const linkOf = (link: string | null, lines: string[]) =>
  typeof link === "string" &&
  link !== "" &&
  URL.canParse(link) &&
  urlsOf(lines).includes(link)
    ? link
    : null;

/** Why a reply that agrees is not kept, or null: its quote, its days and times, its zone. */
function problemOf(
  a: Extract<z.infer<typeof Said>, { agreed: true }>,
  read: {
    firstDay: string;
    lines: string[];
  }
) {
  const timed = !a.allDay;
  const at = locate(a.quote, read.lines);
  if (at === null || at.line !== at.lastLine) {
    return "its quote is not in one line";
  }
  if (
    !isLocalTime(a.start, timed) ||
    (a.end !== null && !isLocalTime(a.end, timed))
  ) {
    return "its days and times are not real ones, or disagree";
  }
  if (a.start.slice(0, 10) < read.firstDay) {
    return "it starts before the lines";
  }
  if ((a.end ?? a.start) < a.start) {
    return "it ends before it starts";
  }
  return null;
}

/**
 * The appointment read's reply as stored (`makeReplies`' `checked`): one that agrees, with its quote found in the lines
 * (stored as the lines say it), real days and times on both ends, of one precision (whole days written as days), a zone
 * the platform knows, a start on or after the lines' first day, an end on or after it (an hour after a timed start when
 * none is given, the same day for a whole one); a link kept only when an https address the lines hold whole (else
 * dropped, the appointment kept); at most 10 people, by name. Any other reply is stored as not agreed with why
 * (`refused`), so it is not asked again.
 */
export function checkedAppointmentReply(
  answer: unknown,
  read: { firstDay: string; heldIds?: ReadonlySet<string>; lines: string[] }
): z.infer<typeof Stored> {
  const said = Said.safeParse(answer);
  if (!said.success) {
    return { agreed: false, refused: "not the reply's shape" };
  }
  const a = said.data;
  if (!a.agreed) {
    if (!a.cancelled || a.cancelled.length === 0) {
      return { agreed: false };
    }
    const seen = new Set<string>();
    const checked: { id: string; quote: string }[] = [];
    for (const c of a.cancelled) {
      if (read.heldIds?.has(c.id) !== true) {
        return {
          agreed: false,
          refused: "a cancelled appointment is not one Life holds",
        };
      }
      const at = locate(c.quote, read.lines);
      if (at === null || at.line !== at.lastLine) {
        return { agreed: false, refused: "its quote is not in one line" };
      }
      if (!seen.has(c.id)) {
        seen.add(c.id);
        checked.push({ id: c.id, quote: at.verbatim });
      }
    }
    return (
      Stored.safeParse({ agreed: false, cancelled: checked }).data ?? {
        agreed: false,
        refused: "a field out of bounds",
      }
    );
  }
  const why = problemOf(a, read);
  if (why) {
    return { agreed: false, refused: why };
  }
  const kept = {
    ...a,
    end: a.end ?? (a.allDay ? a.start : hourAfter(a.start)),
    link: linkOf(a.link, read.lines),
    people: a.people.slice(0, 10),
    quote: locate(a.quote, read.lines)?.verbatim ?? a.quote,
  };
  // A link the stored shape refuses is dropped alone.
  const stored =
    Stored.safeParse(kept).data ??
    Stored.safeParse({ ...kept, link: null }).data;
  return stored ?? { agreed: false, refused: "a field out of bounds" };
}
