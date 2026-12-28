import { clock, DAY, daysBefore } from "../../core/clock";
import { notDone, Refused } from "../../core/refused";
import { settings } from "../../core/settings";
import { dayStart, localDate } from "../../memory/time/zone-store";
import { clip } from "../../memory/units/units";
import type { CalendarEvent } from "../../sources/calendar/google-calendar-events";
import { readCalendarEvents } from "../../sources/calendar/google-calendar-events";
import { isDeclined } from "./next-calendar-event";

// The calendar Life is given (`appointmentsCalendar`), as his agents read it (`read_calendar`): read live, kept nowhere.

export const CALENDAR_DAYS_MAX = 92;
const DEFAULT_DAYS = 7;
const NOTES_MAX = 500;

const startOf = (e: CalendarEvent) =>
  e.start?.dateTime === undefined
    ? dayStart(e.start?.date ?? "1970-01-01").getTime()
    : Date.parse(e.start.dateTime);

const shownOf = (e: CalendarEvent) => {
  const notes = e.description ?? "";
  const people = (e.attendees ?? [])
    .filter((a) => a.self !== true && a.resource !== true)
    .map((a) => ({
      answer: a.responseStatus,
      name: a.displayName ?? a.email,
    }));
  return {
    title: e.summary?.trim() ?? "",
    startsAt: e.start?.dateTime ?? e.start?.date,
    endsAt: e.end?.dateTime ?? e.end?.date,
    ...(e.start?.dateTime === undefined ? { allDay: true } : {}),
    ...((e.location ?? "") !== "" ? { where: e.location } : {}),
    ...(notes === "" ? {} : { notes: clip(notes, NOTES_MAX) }),
    ...(people.length > 0 ? { people } : {}),
    ...(isDeclined(e) ? { declined: true } : {}),
  };
};

/** Every event from day `from` to day `to` (both included, his local days), earliest first. A failed read throws. */
export async function readCalendar(range: { from?: string; to?: string }) {
  const given = settings().appointmentsCalendar;
  if (!given) {
    throw notDone("Life is given no calendar.");
  }
  const from = range.from ?? range.to ?? localDate(clock().toISOString());
  const to = range.to ?? daysBefore(from, -DEFAULT_DAYS);
  const days = (Date.parse(to) - Date.parse(from)) / DAY + 1;
  if (days < 1 || days > CALENDAR_DAYS_MAX) {
    throw new Refused(
      "invalid_arguments",
      `\`to\` is \`from\` or later, ${CALENDAR_DAYS_MAX} days at most.`
    );
  }
  const events = await readCalendarEvents(
    given.calendar,
    given.account,
    dayStart(from).toISOString(),
    dayStart(daysBefore(to, -1)).toISOString()
  );
  return {
    from,
    to,
    events: events.toSorted((a, b) => startOf(a) - startOf(b)).map(shownOf),
  };
}
