import { z } from "zod";
import { DAY, daysBefore, HOUR, iso, MIN } from "../../core/clock";
import { digest } from "../../core/hash";
import { isTimeZone } from "../../core/time-zone";
import { isPromptFamily } from "../../models/prompt-parts";
import type { Appointment } from "../../records/appointment";
import {
  ARRIVAL_APPOINTMENT_READ,
  ArrivalAppointmentReply,
  type ReadReply,
} from "../../records/read-reply";
import type { CalendarEvent } from "../../sources/google-calendar-events";
import { span } from "../episodes/episode-span";
import { READS, readRepliesSince } from "../people/read-replies";
import { READ_REPLIES } from "../store/memory-paths";
import { dayStart, legacyWallStart, zoneNow } from "../time/zone-store";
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
  const zone =
    props?.lifeZone && isTimeZone(props.lifeZone) ? props.lifeZone : undefined;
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
    return;
  }
  const { start, timing, zone } = publishedMetaOf(e);
  const meta = {
    arrivalId,
    timing,
    ...(zone ? { zone } : {}),
  };
  if (e.start?.date && e.end?.date && e.start.date < e.end.date) {
    return { ...meta, allDay: true, from: e.start.date, to: e.end.date };
  }
  const from = Date.parse(e.start?.dateTime ?? "");
  const to = Date.parse(e.end?.dateTime ?? "");
  return Number.isFinite(from) && to > from
    ? {
        ...meta,
        from: new Date(from).toISOString(),
        ...(start ? { start } : {}),
        to: new Date(to).toISOString(),
      }
    : undefined;
}

export const meetingTimingOf = (a: Meeting) =>
  digest("sha1", JSON.stringify([a.start, a.end, a.allDay, a.zone]), 12);

/** The original civil conversion is kept only for matching pre-existing persisted legacy arrival IDs. */
const legacyInstant = (local: string, zone: string | undefined) => {
  const [day = "", hm] = local.split(" ");
  return legacyWallStart(day, zone, hm).toISOString();
};

const matchesLegacyUnzoned = (a: Meeting, published: PublishedMeeting) => {
  if (published.timing || a.allDay || a.zone) {
    return false;
  }
  const wallFrom = Date.parse(`${a.start.replace(" ", "T")}:00Z`);
  const wallTo = Date.parse(`${a.end.replace(" ", "T")}:00Z`);
  const offsetFrom = wallFrom - Date.parse(published.from);
  const offsetTo = wallTo - Date.parse(published.to);
  const step = 15 * MIN;
  return (
    offsetFrom >= -12 * HOUR &&
    offsetFrom <= 14 * HOUR &&
    offsetFrom % step === 0 &&
    offsetTo >= -12 * HOUR &&
    offsetTo <= 14 * HOUR &&
    offsetTo % step === 0 &&
    Math.abs(offsetTo - offsetFrom) <= HOUR
  );
};

function preservedPublishedTimeOf(a: Meeting, published: PublishedMeeting) {
  if (a.allDay !== Boolean(published.allDay)) {
    return;
  }
  if (
    published.timing === meetingTimingOf(a) ||
    matchesLegacyUnzoned(a, published)
  ) {
    return {
      allDay: a.allDay,
      from: published.from,
      to: published.to,
      zone: published.zone ?? a.zone ?? zoneNow(),
    };
  }
  // An end-only edit on an unzoned event keeps its confirmed start and resolves the new end in its publication zone.
  if (!(a.zone || a.allDay) && published.start === a.start && published.zone) {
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
}

/** A published zone-less time survives travel until the source changes its local time. Without an event (including Undo), resolve it in the owner's zone. */
export function meetingTimeOf(a: Meeting, published?: PublishedMeeting) {
  const kept = published && preservedPublishedTimeOf(a, published);
  if (kept) {
    return kept;
  }
  const zone = a.zone ?? zoneNow();
  const civil = span({ ...a, day: a.start }, zone);
  const isLegacyGapOrFold =
    published &&
    !published.allDay &&
    !a.allDay &&
    a.zone &&
    civil.from !== published.from &&
    legacyInstant(a.start, a.zone) === published.from;
  return isLegacyGapOrFold
    ? { ...historicalMeetingTimeOf(a), zone: a.zone ?? undefined }
    : { ...civil, zone };
}

/** A removed event has no provider bounds. Its original explicit civil clock is the surviving historical evidence. */
export function historicalMeetingTimeOf(a: Meeting) {
  if (a.allDay || !a.zone) {
    return span({ ...a, day: a.start }, a.zone ?? zoneNow());
  }
  const from = legacyInstant(a.start, a.zone);
  const end = legacyInstant(a.end, a.zone);
  return {
    allDay: false,
    from,
    to: end > from ? end : iso(Date.parse(from) + HOUR),
  };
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
  if (!a.zone) {
    return `${a.start} `;
  }
  const start = resolvedStartOf(a);
  return a.allDay ? `day ${start}` : start;
};

export const arrivalIdOf = (a: Meeting) =>
  `apt_${digest("sha1", `arrival ${meetingKeyOf(a)}`, 12)}`;

/** Legacy arrival ID for pre-existing persisted receipts created under `legacyWallStart`. */
export const legacyArrivalIdOf = (a: Meeting) => {
  const key = a.zone
    ? (() => {
        const start = legacyInstant(a.start, a.zone);
        return a.allDay ? `day ${start}` : start;
      })()
    : `${a.start} `;
  return `apt_${digest("sha1", `arrival ${key}`, 12)}`;
};

/** Both the resolved arrival ID and any legacy ID that can still exist in stored receipts. */
export const arrivalIdsOf = (a: Meeting) => [
  ...new Set([arrivalIdOf(a), legacyArrivalIdOf(a)]),
];

/** Bind an arrival back to its pre-existing legacy ledger ID when one already exists. */
export function remapLegacyArrival(
  a: ArrivalAppointment,
  hasId: (id: string) => boolean
): ArrivalAppointment {
  if (hasId(a.id)) {
    return a;
  }
  const legacyId = legacyArrivalIdOf(a);
  return hasId(legacyId) ? { ...a, id: legacyId } : a;
}

/**
 * Whether two readings are one meeting, the one rule of the sync's join and the night's takeover: one start instant
 * when timed; one day when whole, and one midnight when both name a zone (a reading without a zone is where he is).
 */
export const isSameMeeting = (
  a: Meeting | PublishedMeeting,
  b: Meeting,
  publishedB?: PublishedMeeting
) => {
  if ("from" in a) {
    if (
      Boolean(a.allDay) !== b.allDay ||
      a.from !==
        meetingTimeOf(
          b,
          publishedB ??
            (b.zone && a.arrivalId && arrivalIdsOf(b).includes(a.arrivalId)
              ? a
              : undefined)
        ).from
    ) {
      return false;
    }
    if (!(a.allDay && b.zone)) {
      return true;
    }
    const day = { ...b, end: daysBefore(a.to, 1), start: a.from };
    const unzoned = { ...day, zone: null };
    return a.arrivalId
      ? [...arrivalIdsOf(day), arrivalIdOf(unzoned)].includes(a.arrivalId)
      : !a.timing ||
          [meetingTimingOf(day), meetingTimingOf(unzoned)].includes(a.timing);
  }
  if (a.allDay !== b.allDay) {
    return false;
  }
  if (!a.allDay) {
    return meetingTimeOf(a).from === meetingTimeOf(b, publishedB).from;
  }
  return (
    a.start === b.start && (!(a.zone && b.zone) || dayAtOf(a) === dayAtOf(b))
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
        bounds.allDay && meetings.has(id)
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
          nightId ? published?.get(nightId) : undefined
        )
      )
      .map(([id]) => id);
    // A named venue and an unspecified venue can both fit a civil day. Prefer its original arrival ID when known.
    if (meeting.allDay && ids.length > 1) {
      const exact = arrivalIdsOf(meeting).find((id) => ids.includes(id));
      if (exact) {
        return [exact];
      }
    }
    return ids;
  };
}

/** The one rule of what is an arrival appointment: an agreed line of the current prompt, the first one per meeting (`meetingKeyOf`: one meeting, one id). */
export function arrivalAppointmentsOf(lines: ReadReply[]) {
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

/** The arrival appointments read in the last `ARRIVAL_APPOINTMENT_DAYS` (a read is filed by its first line's month, at most two days before it). */
export function readArrivalAppointments(
  now: Date,
  where = READ_REPLIES,
  /** Read back to here instead when it is earlier: the sheet of an event written before the window. */
  from?: string
) {
  const window = iso(now.getTime() - ARRIVAL_APPOINTMENT_DAYS * DAY);
  const since = from && from < window ? from : window;
  const lines = readRepliesSince(iso(Date.parse(since) - 2 * DAY), where);
  // The sheet sees the same current reading as the watcher, with older replies only filling missing meetings.
  return arrivalAppointmentsOf([
    ...lines.filter((l) => l.at >= window),
    ...(since < window
      ? lines.filter((l) => l.at >= since && l.at < window)
      : []),
  ]);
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
  z.object({ agreed: z.literal(false) }).strict(),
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
  link && URL.canParse(link) && urlsOf(lines).includes(link) ? link : null;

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
  read: { firstDay: string; lines: string[] }
): z.infer<typeof Stored> {
  const said = Said.safeParse(answer);
  if (!said.success) {
    return { agreed: false, refused: "not the reply's shape" };
  }
  const a = said.data;
  if (!a.agreed) {
    return a;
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
