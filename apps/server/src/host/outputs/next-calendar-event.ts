import { clock, DAY, iso } from "../../core/clock";
import { settings } from "../../core/settings";
import type { CalendarEvent } from "../../sources/calendar/google-calendar-events";
import { readCalendarEvents } from "../../sources/calendar/google-calendar-events";

// The next event of the calendar Life is given (`appointmentsCalendar`), for his Home Screen widget. Read live, kept nowhere.

/** An event as the widget shows it: its times are instants, `location` what the event says, a link included. */
interface NextCalendarEvent {
  endsAt: string;
  location: string | null;
  startsAt: string;
  title: string;
}

const isDeclined = (event: CalendarEvent) =>
  event.attendees?.find((a) => a.self === true)?.responseStatus === "declined";

/** The first event of the next 24 hours that has yet to start; all-day ones and those he declined are left out. */
export async function readNextCalendarEvent(): Promise<NextCalendarEvent | null> {
  const given = settings().appointmentsCalendar;
  if (!given) {
    return null;
  }
  const now = clock().getTime();
  const events = await readCalendarEvents(
    given.calendar,
    given.account,
    iso(now),
    iso(now + DAY)
  );
  let next: (NextCalendarEvent & { start: number }) | undefined;
  for (const event of events) {
    const { dateTime: startsAt } = event.start ?? {};
    const { dateTime: endsAt } = event.end ?? {};
    const title = event.summary?.trim() ?? "";
    if (
      startsAt === undefined ||
      endsAt === undefined ||
      title === "" ||
      isDeclined(event)
    ) {
      continue;
    }
    const start = Date.parse(startsAt);
    const location = event.location?.trim() ?? "";
    if (start > now && (next === undefined || start < next.start)) {
      next = {
        endsAt: iso(Date.parse(endsAt)),
        location: location === "" ? null : location,
        start,
        startsAt: iso(start),
        title,
      };
    }
  }
  if (!next) {
    return null;
  }
  const { start: _, ...shown } = next;
  return shown;
}
