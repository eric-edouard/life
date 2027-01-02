import { daysBefore } from "../../core/clock";
import type { Episode } from "../../records/episode";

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
  (typeof r.from !== "string" ||
    r.from === "" ||
    last >= r.from.slice(0, 10)) &&
  (typeof r.to !== "string" || r.to === "" || first <= r.to.slice(0, 10));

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
  ranges.some(
    ({ from, to }) =>
      (typeof from !== "string" || from === "" || at >= from) && at < to
  );

/** Local days, both included: what a processing run reads. */
export interface Window {
  from: string;
  to: string;
}

/** The calendar months of a window of local days, each bounded by the window's own first and last day. */
export function monthsOf(window: Window) {
  const months: Window[] = [];
  let { from } = window;
  while (from <= window.to) {
    const year = Number(from.slice(0, 4));
    const month = Number(from.slice(5, 7));
    const next = `${year + Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, "0")}-01`;
    const monthEnd = daysBefore(next, 1);
    const to = monthEnd < window.to ? monthEnd : window.to;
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

/** Sorted unique days merged into contiguous windows (each gap starts a new window). */
export const contiguousDayWindows = (days: Iterable<string>): Window[] => {
  const windows: Window[] = [];
  for (const day of [...new Set(days)].sort()) {
    const last = windows.at(-1);
    if (last && daysBefore(day, 1) === last.to) {
      last.to = day;
    } else {
      windows.push({ from: day, to: day });
    }
  }
  return windows;
};

/** The first and last day an episode covers: its start (else the day that read it) to its end (else its start). */
const dayPrefix = (s: string) => s.slice(0, 10);

export const daysOf = (m: Episode) =>
  [dayPrefix(m.start ?? m.day), dayPrefix(m.end ?? m.start ?? m.day)] as const;
