import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";

import { setSettings, settings } from "../../core/settings";
import * as sourceCalendar from "../../sources/calendar/google-calendar-events";
import { CONNECTOR_TOOLS } from "../http/mcp";
import { readCalendar } from "./read-calendar";

const was = settings().appointmentsCalendar;
let listed: sourceCalendar.CalendarEvent[] = [];
let listing: ReturnType<
  typeof spyOn<typeof sourceCalendar, "readCalendarEvents">
>;

beforeEach(() => {
  setSystemTime(new Date("2031-03-10T09:00:00Z"));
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

test("read-calendar-events: earliest first by instant, an all-day one, people's answers and one the owner declined", async () => {
  listed = [
    {
      attendees: [
        { responseStatus: "declined", self: true },
        { displayName: "Ana Example", responseStatus: "accepted" },
        { email: "room@example.com", resource: true },
      ],
      description: "Bring the plans",
      end: { dateTime: "2031-03-11T15:00:00Z" },
      id: "b",
      location: "12 Example Street",
      start: { dateTime: "2031-03-11T14:00:00Z" },
      summary: "Site visit",
    },
    {
      // 13:30 UTC, though its text sorts after 14:00.
      end: { dateTime: "2031-03-11T21:30:00+07:00" },
      id: "a",
      start: { dateTime: "2031-03-11T20:30:00+07:00" },
      summary: "Call",
    },
    {
      end: { date: "2031-03-11" },
      id: "c",
      start: { date: "2031-03-10" },
      summary: "Holiday",
    },
  ];
  expect((await readCalendar({})).events).toEqual([
    {
      allDay: true,
      endsAt: "2031-03-11",
      startsAt: "2031-03-10",
      title: "Holiday",
    },
    {
      endsAt: "2031-03-11T21:30:00+07:00",
      startsAt: "2031-03-11T20:30:00+07:00",
      title: "Call",
    },
    {
      declined: true,
      endsAt: "2031-03-11T15:00:00Z",
      notes: "Bring the plans",
      people: [{ answer: "accepted", name: "Ana Example" }],
      startsAt: "2031-03-11T14:00:00Z",
      title: "Site visit",
      where: "12 Example Street",
    },
  ]);
});

test("read-calendar-days: both days whole, a week by default, and a range backwards or too long is refused unread", async () => {
  expect(await readCalendar({})).toMatchObject({
    from: "2031-03-10",
    to: "2031-03-17",
  });
  await readCalendar({ from: "2031-02-01", to: "2031-02-01" });
  const asked = listing.mock.calls.at(-1) ?? [];
  const from = asked[2] ?? "";
  const to = asked[3] ?? "";
  expect(Date.parse(to) - Date.parse(from)).toBe(24 * 3_600_000);
  listing.mockClear();
  await expect(
    readCalendar({ from: "2031-02-02", to: "2031-02-01" })
  ).rejects.toThrow("`to` is `from` or later");
  await expect(
    readCalendar({ from: "2031-01-01", to: "2031-12-31" })
  ).rejects.toThrow("92 days at most");
  expect(listing).not.toHaveBeenCalled();
});

test("read-calendar-failure-is-no-empty-day: a failed read throws", async () => {
  listing.mockRejectedValue(new Error("gog calendar events: offline"));
  await expect(readCalendar({})).rejects.toThrow("offline");
});

test("read-calendar-where: agents' reads alone, and only while Life is given a calendar", () => {
  const has = (mode: "connector" | "reads") =>
    CONNECTOR_TOOLS.some(
      (t) =>
        t.name === "read_calendar" &&
        t.surfaces.includes(mode) &&
        t.isOffered?.() !== false
    );
  expect([has("reads"), has("connector")]).toEqual([true, false]);
  setSettings({ appointmentsCalendar: null });
  expect(has("reads")).toBe(false);
});
