import { statSync } from "node:fs";
import { clock, DAY, daysBefore, iso as instantAt, MIN } from "../core/clock";
import { appendJsonl, rowsOf } from "../core/files";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { systemZone } from "../core/platform";
import type { Episode } from "../records/episode";
import { Zone } from "../records/unit";
import { readPhoneZone } from "../sources/voice-server/voice-server-status";
import { daysOf, ZONES } from "./memory-files";

// Where the owner was, as a time zone: memory/zones.jsonl, where he was from each `from` on (`readZoneHere`), and the
// wall clock there. Local days and times come from here, never from the zone of the process reading them, so a day read again
// later (in another country) keeps its units' dates and ids. (Schedules, schedule.ts, follow the Mac's own clock.)

export interface ZoneLine {
  from: number;
  source?: Zone["source"];
  tz: string;
}

let cache = { list: [] as ZoneLine[], mtime: -1 };

/**
 * The records by `from` (a later line at the same `from` replaces an earlier one: the sort is stable), read again
 * when the file changed (the watcher runs for days; a tick may append meanwhile).
 */
export function zones() {
  const mtime = statSync(ZONES, { throwIfNoEntry: false })?.mtimeMs ?? -1;
  if (mtime !== cache.mtime) {
    const list = (mtime === -1 ? [] : rowsOf(ZONES, Zone))
      .map((z) => ({ from: Date.parse(z.from), source: z.source, tz: z.tz }))
      .toSorted((a, b) => a.from - b.from);
    cache = { list, mtime };
  }
  return cache.list;
}

/** The owner's time zone at `iso`: the latest record from before it (the first one before them all). */
export function zoneAt(iso: string) {
  const zone = zoneOf(Date.parse(iso));
  if (!zone) {
    throw new Error("No time zone for this instant");
  }
  return zone;
}

/** The recorded zone for a display instant. A bare day or an uninitialized history carries no zone. */
export function readEventZone(iso?: string | null) {
  if (!iso?.includes("T")) {
    return;
  }
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) {
    return;
  }
  return zoneOf(at);
}

function zoneOf(at: number) {
  const list = zones();
  return (list.findLast((z) => z.from <= at) ?? list[0])?.tz;
}

/**
 * The zone he is in now: the latest move noticed, even one whose `from` is still ahead. `cutAt` keeps the days of what
 * was recorded whole; the present ("today", "in 3 days") follows him at once.
 */
export const zoneNow = () => zones().at(-1)?.tz;

/** His local day now, where he is: for the present only, never to date a recorded line (that is `localDate`). */
export const dayNow = (now = clock()) => wall(now.toISOString(), zoneNow()).day;

const clocks = new Map<string, Intl.DateTimeFormat>();
/** An instant's wall clock in `tz` (by default where he was then): `YYYY-MM-DD` and `HH:MM:SS`. */
export function wall(iso: string, tz = zoneAt(iso)) {
  let format = clocks.get(tz);
  if (!format) {
    format = new Intl.DateTimeFormat("sv-SE", {
      dateStyle: "short",
      timeStyle: "medium",
      timeZone: tz,
    });
    clocks.set(tz, format);
  }
  const [day = "", hms = ""] = format.format(new Date(iso)).split(" ");
  return { day, hms };
}

/** `tz`'s offset from UTC at `iso`, in ms (by default where he was then). */
export function offsetAt(iso: string, tz = zoneAt(iso)) {
  const { day, hms } = wall(iso, tz);
  return (
    Date.parse(`${day}T${hms}Z`) - Math.floor(Date.parse(iso) / 1000) * 1000
  );
}

/** Civil-time conversion. Without a zone, choose the first matching historical instant. */
export function dayStart(date: string, tz?: string, hm = "00:00") {
  if (!tz) {
    const first =
      hm === "00:00"
        ? dayRanges(date, undefined, new Date(Date.parse(date) + 3 * DAY))[0]
            ?.from
        : wallInstants(`${date} ${hm}`)[0];
    if (first) {
      return new Date(first);
    }
  }
  const zone = tz ?? zoneAt(`${date}T${hm}:00Z`);
  return new Date(
    Temporal.PlainDateTime.from(`${date}T${hm}`).toZonedDateTime(zone)
      .epochMilliseconds
  );
}

/** The historical conversion used in persisted identifiers and old WhatsApp import rows. */
export function legacyWallStart(date: string, tz?: string, hm = "00:00") {
  const utc = Date.parse(`${date}T${hm}:00Z`);
  const offset = (at: number) => offsetAt(instantAt(at), tz);
  return new Date(utc - offset(utc - offset(utc)));
}

/**
 * The wall clock of the zone Life had at the instant `at`: a day and a time to the instant they name there
 * WhatsApp imports keep their previous conversion, based on the presumed zone when the copy was created. The
 * source gets that converter from its caller.
 */
export function wallClockAt(at: string) {
  const tz = zoneAt(at);
  return (day: string, hm: string) =>
    legacyWallStart(day, tz, hm).toISOString();
}

/**
 * When a move from `was` to `tz` noticed at `now` takes effect: now when both zones are on the same day, else at the
 * next midnight of the one ahead. The instant where it takes effect can leave up to a day in the old zone's times.
 */
export function cutAt(now: Date, was: string, tz: string) {
  const [a, b] = [wall(now.toISOString(), was), wall(now.toISOString(), tz)];
  if (a.day === b.day) {
    return now;
  }
  const [ahead, day] = a.day > b.day ? [was, a.day] : [tz, b.day];
  return dayStart(daysBefore(day, -1), ahead);
}

/**
 * Where he is now, his decision (27 Oct): the phone's latest zone, whatever its age. The phone is the source of truth (the
 * recordings go through it, and every upload brings a new one), while the Life server may run anywhere. Undefined when
 * the voice server is set up but can't be read (logged): the last zone recorded, the phone's, stands. The Mac's zone only when no
 * phone ever said one (the voice server not set up, or no heartbeat named a zone).
 */
export async function readZoneHere(
  read = { mac: systemZone, phone: readPhoneZone }
) {
  try {
    return (await read.phone()) ?? read.mac();
  } catch (e) {
    log("source.read", {
      ...errorOf(e),
      ok: false,
      source: "voice",
      what: "zone",
    });
  }
}

/**
 * Records `tz`, where he is now (`readZoneHere`), when it is not the last one recorded: launchd's tick calls it, every
 * 30 minutes, holding the lock. What happened before it was noticed keeps its zone.
 */
export async function noteZone(tz: string | undefined, now = clock()) {
  const was = zoneNow();
  if (tz && was && tz !== was) {
    const effective = zoneAt(now.toISOString());
    const from = cutAt(now, effective, tz).getTime();
    // Neutralize an older future cut in place. A past instant never gains a new zone.
    const pending = new Set(
      zones()
        .filter((z) => z.from > now.getTime())
        .map((z) => z.from)
    );
    pending.delete(from);
    await noteZones([
      ...[...pending].map((at) => ({
        from: instantAt(at),
        tz: at < from ? effective : tz,
      })),
      { from: instantAt(from), tz },
    ]);
  }
}

/** The local calendar day of an instant: where he was then, whatever zone the Mac is in now. */
export const localDate = (iso: string) => wall(iso).day;

// Spelled out here, not by Intl: ICU versions differ ("Sep" or "Sept"), and Life says a date the same everywhere.
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** "2026-10-15" -> "15 Oct" and "Thursday". */
export function when(day: string) {
  const d = new Date(`${day}T12:00:00Z`);
  return {
    date: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`,
    weekday: new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      weekday: "long",
    }).format(d),
  };
}

const DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
/** A local day, `YYYY-MM-DD`, not an instant. */
export const isDay = (s: string) => DAY_SHAPE.test(s);
/** A range of days or instants, either end open. */
export interface DayRange {
  from?: string;
  to?: string;
}

/** Days `first` to `last` reach inside `r`. */
export const daysMeet = (r: DayRange, first: string, last = first) =>
  (!r.from || last >= r.from.slice(0, 10)) &&
  (!r.to || first <= r.to.slice(0, 10));
/** An episode that has a day inside `r`. */
export const inDays = (r: DayRange) => (m: Episode) =>
  daysMeet(r, ...daysOf(m));

/**
 * `from`..`to` as ISO instants. A date is a local day: `from` starts it, `to` is inclusive (it ends after that day).
 * `from` may be missing; `to` never passes now.
 */
export interface InstantRange {
  from?: string;
  to: string;
}

export const inRanges = (at: string, ranges: InstantRange[]) =>
  ranges.some(({ from, to }) => (!from || at >= from) && at < to);

function localRanges(
  from: number | undefined,
  to: number | undefined,
  first: number,
  last: number,
  runs?: ZoneLine[],
  splitAtOffsetChange = false
) {
  const ranges: InstantRange[] = [];
  let lastOffset: number | undefined;
  const add = (a: number, b: number, offset?: number) => {
    if (!(a < b)) {
      return;
    }
    const previous = ranges.at(-1);
    const start = Number.isFinite(a) ? instantAt(a) : undefined;
    if (
      previous &&
      previous.to === start &&
      (!splitAtOffsetChange || offset === lastOffset)
    ) {
      previous.to = instantAt(b);
    } else {
      ranges.push({ from: start, to: instantAt(b) });
    }
    lastOffset = offset;
  };
  const localEdge = from ?? to;
  if (localEdge === undefined) {
    add(first, last);
    return ranges;
  }
  // Within a day of a UTC date edge, membership can depend on a zone's offset. Farther away it cannot.
  const lower = Math.max(first, localEdge - DAY);
  const upper = Math.min(last, to === undefined ? last : to + DAY);
  if (from === undefined) {
    add(first, Math.min(lower, last));
  }
  const history = runs ?? zones();
  for (const [index, run] of history.entries()) {
    let at = index === 0 ? lower : Math.max(lower, run.from);
    const until = Math.min(upper, history[index + 1]?.from ?? upper);
    while (at < until) {
      const z = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(
        run.tz
      );
      const edge = Math.min(
        until,
        z.getTimeZoneTransition("next")?.epochMilliseconds ?? until
      );
      const offset = z.offsetNanoseconds / 1_000_000;
      add(
        Math.max(at, (from ?? Number.NEGATIVE_INFINITY) - offset),
        Math.min(edge, (to ?? Number.POSITIVE_INFINITY) - offset),
        offset
      );
      at = edge;
    }
  }
  return ranges;
}

/** UTC intervals whose instants have the requested local dates. Boundaries are half-open and can be disjoint. */
export function dayRanges(from?: string, to?: string, limit = clock()) {
  const fromDay = from && isDay(from) ? Date.parse(from) : undefined;
  const toDay = to && isDay(to) ? Date.parse(daysBefore(to, -1)) : undefined;
  return localRanges(
    fromDay,
    toDay,
    from && fromDay === undefined ? Date.parse(from) : Number.NEGATIVE_INFINITY,
    Math.min(
      to && toDay === undefined ? Date.parse(to) : Number.POSITIVE_INFINITY,
      limit.getTime()
    )
  );
}

/** Every instant that could be the given historical local minute's start. */
export function wallInstants(local: string) {
  const edge = Date.parse(`${local.replace(" ", "T")}:00Z`);
  return localRanges(edge, edge + 1, edge - DAY, edge + DAY).flatMap(
    ({ from }) => (from ? [from] : [])
  );
}

/** The concrete occurrences of a historical local minute, even if the zone changed during it. */
export function wallMinuteRanges(
  local: string
): { from: string; to: string }[] {
  const start = Date.parse(`${local.replace(" ", "T")}:00Z`);
  const end = start + MIN;
  return localRanges(
    start,
    end,
    start - DAY,
    end + DAY,
    undefined,
    true
  ).flatMap(({ from, to }) => (from ? [{ from, to }] : []));
}

/** The outer bounds for consumers that need a coarse interval before checking individual dates. */
export function dayRange(from?: string, to?: string) {
  const ranges = dayRanges(from, to);
  const now = clock().toISOString();
  return {
    from: ranges.length > 0 ? ranges[0]?.from : now,
    to: ranges.at(-1)?.to ?? now,
  };
}

/** A line's local day and time, `YYYY-MM-DD HH:MM`, as the episodes and extract prompts show it. */
export const localTime = (iso: string) => `${localDate(iso)} ${time(iso)}`;

export const time = (iso: string) => wall(iso).hms.slice(0, 5);

/** Local days, both included: what a processing run reads. */
export interface Window {
  from: string;
  to: string;
}

/** Full days of a processing window, including the part of today's local day still ahead. */
export const windowRanges = ({ from, to }: Window, history?: ZoneLine[]) =>
  localRanges(
    Date.parse(from),
    Date.parse(daysBefore(to, -1)),
    Number.NEGATIVE_INFINITY,
    Date.parse(to) + 2 * DAY,
    history
  );

/** The last `days` local days, today included. */
export function lastDays(now: Date, days: number): Window {
  const to = localDate(now.toISOString());
  return { from: daysBefore(to, days - 1), to };
}

/** The one writer of past and present zone runs; callers hold the memory lock. */
export function noteZones(
  runs: { from: string; source?: Zone["source"]; tz: string }[],
  path = ZONES
) {
  appendJsonl(
    path,
    Zone,
    runs.map((r) => ({ ...r, schemaVersion: 1 as const }))
  );
}

/** The calendar months of a window of local days, each bounded by the window's own first and last day. */
export function monthsOf(window: Window) {
  const months: Window[] = [];
  let { from } = window;
  while (from <= window.to) {
    const year = Number(from.slice(0, 4));
    const month = Number(from.slice(5, 7));
    const next = `${year + Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, "0")}-01`;
    const to = [daysBefore(next, 1), window.to].sort()[0] as string;
    months.push({ from, to });
    from = daysBefore(to, -1);
  }
  return months;
}

/** All local days in a window, including empty days. */
export function unitDays(window: { from: string; to: string }) {
  const days: string[] = [];
  for (let day = window.from; day <= window.to; day = daysBefore(day, -1)) {
    days.push(day);
  }
  return days;
}
