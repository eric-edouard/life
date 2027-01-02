import { gogCall } from "../../core/gog";
import { exec, execOk } from "../../core/proc";
import { redact } from "../../core/redact";
import { publishedMeetingOf } from "../../memory/appointments/calendar-events";
import type { Draft } from "../../memory/appointments/calendar-events";
import {
  GONE,
  readCalendarEvent,
  readCalendarEvents,
} from "../../sources/calendar/google-calendar-events";

// One Google calendar through `gog` (as `account`), for Life's own events in it: the Past calendar
// (`past-calendar.ts`), the appointments (`appointments-calendar.ts`) and an agent's event on his yes (`owner-request-event-calendar.ts`). Life finds its events by their private
// properties (the voice naming reads the others, `readCalendarEvents`).

/** One of Life's events: its id, whether it is all-day, and its private properties. */
interface HeldEvent {
  allDay: boolean;
  id: string;
  props: Record<string, string>;
  published?: ReturnType<typeof publishedMeetingOf>;
}

/** What Life writes on an event: a draft's when and title, and what each output adds. */
type EventFields = Pick<Draft, "allDay" | "from" | "summary" | "to"> & {
  /** Busy, else shown as free. */
  busy: boolean;
  description: string;
  location: string | null;
  /** Its own reminders (`method:duration`) in place of the calendar's defaults; `[]` is none at all. */
  reminders?: string[];
};

/**
 * `gog` takes values as `--flag=value`: a model-written title starting with "-" must not read as a flag. An update
 * sends an empty location to clear it; a create leaves it out.
 */
const flagsOf = (
  f: EventFields,
  props: Record<string, string>,
  isUpdate: boolean
) => [
  `--summary=${redact(f.summary)}`,
  `--from=${f.from}`,
  `--to=${f.to}`,
  ...(f.allDay ? ["--all-day"] : []),
  `--description=${f.description}`,
  ...(f.location !== null && f.location !== ""
    ? [`--location=${redact(f.location)}`]
    : isUpdate
      ? ["--location="]
      : []),
  `--transparency=${f.busy ? "busy" : "free"}`,
  ...(f.reminders?.length === 0
    ? ["--no-reminders"]
    : (f.reminders ?? []).map((r) => `--reminder=${r}`)),
  ...Object.entries(props).map(([k, v]) => `--private-prop=${k}=${v}`),
];

/** gog's arguments to set event `id`'s private properties and nothing else, telling no guest. */
export const retagArgsOf = (
  calendar: string,
  id: string,
  props: Record<string, string>
) => [
  "update",
  calendar,
  id,
  ...Object.entries(props).map(([k, v]) => `--private-prop=${k}=${v}`),
  "--send-updates=none",
];

/** gog's arguments to delete event `id`, telling no guest (Life's calendar writes send nothing). */
export const deleteArgsOf = (calendar: string, id: string) => [
  "delete",
  calendar,
  id,
  "--force",
  "--send-updates=none",
];

/** gog's arguments to rewrite event `id`'s fields and private properties, telling no guest. */
export const updateArgsOf = (
  calendar: string,
  id: string,
  f: EventFields,
  props: Record<string, string>
) => [
  "update",
  calendar,
  id,
  ...flagsOf(f, props, true),
  "--send-updates=none",
];

export function googleCalendar(calendar: string, account: string) {
  const run = (rest: string[]) => execOk(...gogCall("calendar", account, rest));
  return {
    async create(
      f: EventFields,
      props: Record<string, string>,
      readResult?: (event: unknown) => void
    ) {
      const out = await run([
        "create",
        calendar,
        ...flagsOf(f, props, false),
        "--send-updates=none",
      ]);
      const parsed: unknown = JSON.parse(out);
      const event =
        typeof parsed === "object" && parsed !== null && "event" in parsed
          ? parsed.event
          : undefined;
      const id =
        typeof event === "object" &&
        event !== null &&
        "id" in event &&
        typeof event.id === "string"
          ? event.id
          : undefined;
      if (id === undefined || !id.trim())
        throw new Error(
          "Google did not confirm the event. Check your calendar before adding it again."
        );
      readResult?.(event);
      return id;
    },
    /** Life's events from `from` to `to` (RFC3339): every one with private properties, or only those matching `filter` (`key=value`). */
    async list(from: string, to: string, filter?: string) {
      const events = await readCalendarEvents(
        calendar,
        account,
        from,
        to,
        filter
      );
      return events.flatMap((e): HeldEvent[] => {
        const props = e.extendedProperties?.private;
        return props
          ? [
              {
                allDay: e.start?.date !== undefined,
                id: e.id,
                props,
                published:
                  e.start?.dateTime !== undefined && e.start.dateTime !== ""
                    ? publishedMeetingOf(e)
                    : undefined,
              },
            ]
          : [];
      });
    },
    read: (id: string) => readCalendarEvent(calendar, account, id),
    /** Deletes event `id`; one Google says is gone already counts as deleted. */
    async remove(id: string) {
      const r = await exec(
        ...gogCall("calendar", account, deleteArgsOf(calendar, id))
      );
      if (r.code !== 0 && !GONE.test(r.stderr)) {
        throw new Error(`gog calendar delete: ${r.stderr.trim().slice(-400)}`);
      }
    },
    /**
     * Removes event `id` only when its private properties hold every one of `expected`, and returns it as read; one
     * already gone counts as removed (`null`); any other is refused, nothing removed.
     */
    async removeOwned(id: string, expected: Record<string, string>) {
      const event = await this.read(id);
      if (event === null) {
        return null;
      }
      const props = event?.extendedProperties?.private ?? {};
      if (
        !(event && Object.entries(expected).every(([k, v]) => props[k] === v))
      ) {
        throw new Error("the calendar event is not the one Life wrote");
      }
      await this.remove(id);
      return event;
    },
    /** Sets event `id`'s private properties `props`, nothing else of it; gog cannot remove one, so a key that goes is set to "". */
    async retag(id: string, props: Record<string, string>) {
      await run(retagArgsOf(calendar, id, props));
    },
    async update(id: string, f: EventFields, props: Record<string, string>) {
      await run(updateArgsOf(calendar, id, f, props));
    },
  };
}
export type GoogleCalendar = ReturnType<typeof googleCalendar>;
