import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";

import { z } from "zod";

import { setSettings, settings } from "../../core/settings";
import * as sourceCalendar from "../../sources/calendar/google-calendar-events";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { readNextCalendarEvent } from "./next-calendar-event";

type CalendarEvent = sourceCalendar.CalendarEvent;

const ToolReply = z
  .object({
    json: z.object({
      result: z.object({
        content: z.array(z.object({ text: z.string() })),
        isError: z.boolean().optional(),
      }),
    }),
  })
  .transform((reply) => reply.json);
const NOW = new Date("2031-03-10T09:00:00Z");
const was = settings().appointmentsCalendar;
let listed: CalendarEvent[] = [];
let listing: ReturnType<
  typeof spyOn<typeof sourceCalendar, "readCalendarEvents">
>;

const event = (
  start: string,
  end: string,
  over: Partial<CalendarEvent> = {}
): CalendarEvent => ({
  end: { dateTime: end },
  id: start,
  start: { dateTime: start },
  summary: "Piano lesson",
  ...over,
});

beforeEach(() => {
  setSystemTime(NOW);
  setSettings({
    appointmentsCalendar: { account: "a@example.com", calendar: "cal" },
  });
  listed = [];
  listing = spyOn(sourceCalendar, "readCalendarEvents").mockImplementation(() =>
    Promise.resolve(listed)
  );
});
afterEach(() => {
  setSystemTime();
  listing.mockRestore();
  setSettings({ appointmentsCalendar: was });
});

test("the next event is the first to start, compared as instants whatever offset each is written in", async () => {
  listed = [
    event("2031-03-10T14:00:00Z", "2031-03-10T15:00:00Z", { summary: "Later" }),
    // 13:30 UTC, though its text sorts after 14:00.
    event("2031-03-10T20:30:00+07:00", "2031-03-10T21:30:00+07:00", {
      location: " 12 Example Street ",
    }),
  ];
  expect(await readNextCalendarEvent()).toEqual({
    endsAt: "2031-03-10T14:30:00.000Z",
    location: "12 Example Street",
    startsAt: "2031-03-10T13:30:00.000Z",
    title: "Piano lesson",
  });
  expect(listing.mock.calls[0]).toEqual([
    "cal",
    "a@example.com",
    "2031-03-10T09:00:00.000Z",
    "2031-03-11T09:00:00.000Z",
  ]);
});

test("a meeting under way or starting now, an all-day event and a declined one are not the next event", async () => {
  listed = [
    event("2031-03-10T08:30:00Z", "2031-03-10T10:00:00Z"),
    event("2031-03-10T09:00:00Z", "2031-03-10T10:00:00Z"),
    event("", "", {
      end: { date: "2031-03-11" },
      start: { date: "2031-03-10" },
    }),
    event("2031-03-10T10:00:00Z", "2031-03-10T11:00:00Z", {
      attendees: [
        { responseStatus: "accepted" },
        { responseStatus: "declined", self: true },
      ],
    }),
  ];
  expect(await readNextCalendarEvent()).toBeNull();
  listed.push(
    event("2031-03-10T12:00:00Z", "2031-03-10T13:00:00Z", {
      attendees: [
        { responseStatus: "declined" },
        { responseStatus: "accepted", self: true },
      ],
    })
  );
  expect((await readNextCalendarEvent())?.startsAt).toBe(
    "2031-03-10T12:00:00.000Z"
  );
});

test("no calendar connected: no event, and Google is not asked", async () => {
  setSettings({ appointmentsCalendar: null });
  expect(await readNextCalendarEvent()).toBeNull();
  expect(listing).not.toHaveBeenCalled();
});

test("read_next_calendar_event answers his own token alone, and a failed read is an error, never no event", async () => {
  listed = [
    event("2031-03-10T14:20:00Z", "2031-03-10T16:00:00Z", {
      location: "12 Example Street",
    }),
  ];
  const call = async (over = {}) => {
    const reply = await rpc(await token(over), "tools/call", {
      arguments: {},
      name: "read_next_calendar_event",
    });
    return ToolReply.parse(reply).result;
  };
  expect((await call()).isError).toBe(true);
  expectWire(
    "read_next_calendar_event",
    (await call({ agent: undefined })).content[0]?.text ?? ""
  );
  listed = [];
  expectWire(
    "read_next_calendar_event_none",
    (await call({ agent: undefined })).content[0]?.text ?? ""
  );
  listing.mockRejectedValue(new Error("gog calendar events: offline"));
  expect((await call({ agent: undefined })).isError).toBe(true);
});
