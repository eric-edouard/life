import { isOnEvent, zonedAt } from "./reminder-schedule";
import type { ReminderSchedule, TimedSchedule } from "./reminder-schedule";

// A repeating reminder's schedule as his phone says it under its title ("Weekdays at {10:00}"): written by code from the stored
// schedule, never by a model. Pure.

const DAY_WORDS = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
} as const;
type Day = keyof typeof DAY_WORDS;
const DAY_ORDER = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
] as const satisfies readonly Day[];
const WEEKDAYS = "mon,tue,wed,thu,fri";
const WEEKEND = "sat,sun";
/** "The first Monday" is stored as Mondays from the 1st to the 7th (`ReminderSchedule`). */
const WEEKS_OF_MONTH = [
  ["first", 1],
  ["second", 8],
  ["third", 15],
  ["fourth", 22],
  ["last", -7],
] as const;
const DAYS_IN_WEEK = 7;
/** Where a wall time's date ends. */
const WALL_DATE = 10;

const listOf = (words: readonly string[]) =>
  new Intl.ListFormat("en-GB").format(words);

/** An hour his phone writes its own way, 12 or 24: "{09:00}". */
const hourOf = (hm: string) => `{${hm}}`;

/** "1 Dec". */
const dayOf = (wall: string) =>
  Temporal.PlainDate.from(wall.slice(0, WALL_DATE)).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
  });

const ordinalOf = (n: number) => {
  const suffix: Record<string, string> = { few: "rd", one: "st", two: "nd" };
  const rule = new Intl.PluralRules("en-GB", { type: "ordinal" }).select(n);
  return `${n}${suffix[rule] ?? "th"}`;
};

const monthDayOf = (d: number) =>
  d > 0 ? ordinalOf(d) : d === -1 ? "last day" : `${ordinalOf(-d)} to last day`;

/** Every `n`th `unit`: "Every day", "Every other week", "Every 20 minutes". */
const everyOf = (n: number, unit: string) =>
  n === 1
    ? `Every ${unit}`
    : n === 2 && unit !== "minute" && unit !== "hour"
      ? `Every other ${unit}`
      : `Every ${n} ${unit}s`;

const daysOf = (days: readonly Day[]) =>
  DAY_ORDER.filter((d) => days.includes(d));

const weekOfMonthOf = (monthDays: readonly number[]) =>
  WEEKS_OF_MONTH.find(
    ([, from]) =>
      monthDays.length === DAYS_IN_WEEK &&
      Array.from({ length: DAYS_IN_WEEK }, (_, i) => from + i).every((d) =>
        monthDays.includes(d)
      )
  )?.[0];

/** Kept to days of the month: "Every month on the 6th". */
function monthDaysRepeatOf(
  { n, unit }: NonNullable<TimedSchedule["every"]>,
  monthDays: readonly number[],
  names: string | undefined
): string {
  // Every day, kept to days of the month, is every month.
  const span =
    n === 1 && unit !== "month" && unit !== "year"
      ? "Every month"
      : everyOf(n, unit);
  const week = weekOfMonthOf(monthDays);
  if (names !== undefined && week !== undefined) {
    return `${span} on the ${week} ${names}`;
  }
  const on = `${span} on the ${listOf(monthDays.map(monthDayOf))}`;
  return names === undefined ? on : `${on}, if a ${names}`;
}

/** Kept to days of the week: "Weekdays", "Every Monday and Thursday". */
function weekDaysRepeatOf(
  { n, unit }: NonNullable<TimedSchedule["every"]>,
  days: readonly Day[],
  names: string
): string {
  if (unit === "minute" || unit === "hour" || (unit === "day" && n > 1)) {
    return `${everyOf(n, unit)}, ${names}`;
  }
  const key = days.join(",");
  if (n === 1 && key === WEEKDAYS) {
    return "Weekdays";
  }
  if (n === 1 && key === WEEKEND) {
    return "Weekends";
  }
  if (unit === "day" || unit === "week") {
    return n === 1 ? `Every ${names}` : `${everyOf(n, unit)} on ${names}`;
  }
  return `${everyOf(n, unit)}, ${names}`;
}

/** The days it rings on: "Every day", "Weekdays", "Every Monday and Thursday", "Every month on the 6th". */
function repeatOf(
  s: TimedSchedule,
  every: NonNullable<TimedSchedule["every"]>,
  first: Temporal.PlainDate
): string {
  const { n, unit } = every;
  const days = s.days && daysOf(s.days);
  const names = days && listOf(days.map((d) => DAY_WORDS[d]));
  if (s.monthDays) {
    return monthDaysRepeatOf(every, s.monthDays, names);
  }
  if (days && names !== undefined) {
    return weekDaysRepeatOf(every, days, names);
  }
  const day = DAY_ORDER[first.dayOfWeek - 1] ?? "mon";
  if (unit === "week") {
    return n === 1
      ? `Every ${DAY_WORDS[day]}`
      : `${everyOf(n, unit)} on ${DAY_WORDS[day]}`;
  }
  if (unit === "month") {
    return `${everyOf(n, unit)} on the ${ordinalOf(first.day)}`;
  }
  if (unit === "year") {
    return `${everyOf(n, unit)} on ${first.toLocaleString("en-GB", { day: "numeric", month: "long" })}`;
  }
  return everyOf(n, unit);
}

/** What a schedule does, in a line: a repetition, a good moment, an event in its own words; undefined for one time that rings: his phone says that time itself. */
export function repeatWordsOf(
  s: ReminderSchedule,
  zone: string | null
): string | undefined {
  if (isOnEvent(s)) {
    return s.words;
  }
  if (s.every === undefined) {
    return s.look === "good_moment"
      ? `At a good moment, from ${dayOf(s.at)}`
      : undefined;
  }
  const isByTheClock = s.every.unit === "minute" || s.every.unit === "hour";
  // A minute or hour schedule may start at an instant; its first day is named nowhere.
  const first = s.at.endsWith("Z")
    ? zonedAt(s.at, "UTC").toPlainDate()
    : Temporal.PlainDate.from(s.at.slice(0, 10));
  const times = isByTheClock
    ? s.between
      ? ` from ${hourOf(s.between.from)} to ${hourOf(s.between.to)}`
      : ""
    : s.look === "good_moment"
      ? ", at a good moment"
      : ` at ${listOf((s.times?.toSorted() ?? [s.at.slice(11, 16)]).map(hourOf))}`;
  const until = s.until === undefined ? "" : `, until ${dayOf(s.until)}`;
  // A time that belongs to a place says so: "Europe/Paris" is "Paris time".
  const place =
    zone === null
      ? ""
      : `, ${zone.split("/").at(-1)?.replaceAll("_", " ") ?? zone} time`;
  return `${repeatOf(s, s.every, first)}${times}${place}${until}`;
}
