import { afterEach, expect, spyOn, test } from "bun:test";

import { setSettings, settings } from "../../core/settings";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { OWNER_REQUESTS_VERSION } from "../../memory/owner-requests/submitted-request-events";
import * as google from "../outputs/google-calendar";
import {
  addEventByHisWord,
  removeEventByHisWord,
} from "./owner-request-event-calendar";

const before = settings();
afterEach(() => setSettings(before));
const card: Omit<SubmittedRequestForOwner, "state"> = {
  asker: "planner",
  at: "2026-11-20T00:00:00.000Z",
  context: "Kit confirmed the course.",
  deadline: "2026-11-30T00:00:00.000Z",
  id: "dec_000000000001",
  kind: "asked",
  links: [],
  needs: [
    {
      end: "2026-12-01T12:00:00+07:00",
      kind: "event",
      place: "Blue Reef",
      reminders: [0, 60, 1440],
      start: "2026-12-01T08:00:00+07:00",
      title: "Dive course",
    },
  ],
  onSilence: null,
  options: [
    { adds: true, id: "add", label: "Add" },
    { id: "no", label: "No" },
  ],
  question: "Add to calendar?",
  schemaVersion: OWNER_REQUESTS_VERSION,
  title: "Dive course",
};

test("the card's event is written once as Life's own card event: busy, popup reminders only, no guests, never the appointments' mark", async () => {
  setSettings({
    ...before,
    appointmentsCalendar: { account: "me@example.com", calendar: "primary" },
  });
  const baseCalendar = google.googleCalendar("", "");
  const create = spyOn(google, "googleCalendar").mockReturnValue({
    ...baseCalendar,
    create: () => Promise.resolve("gcal-1"),
  });
  expect(
    await addEventByHisWord(card, {
      account: "me@example.com",
      calendar: "primary",
    })
  ).toEqual({
    account: "me@example.com",
    calendar: "primary",
    eventId: "gcal-1",
    popupsConfirmed: false,
  });
  expect(create).toHaveBeenCalledWith("primary", "me@example.com");
  create.mockRestore();
  const made = spyOn(google, "googleCalendar");
  made.mockReturnValue({
    ...baseCalendar,
    create: (f, props, read) => {
      expect(f).toMatchObject({
        busy: true,
        reminders: ["popup:0m", "popup:60m", "popup:1440m"],
        summary: "Dive course",
      });
      expect(props).toEqual({ lifeDecision: card.id, lifeOutput: "decision" });
      read?.({
        start: { dateTime: "2026-12-01T01:00:00Z" },
        end: { dateTime: "2026-12-01T05:00:00Z" },
        reminders: {
          useDefault: false,
          overrides: [60, 1440, 0].map((minutes) => ({
            method: "popup",
            minutes,
          })),
        },
      });
      return Promise.resolve("gcal-2");
    },
  });
  expect(
    await addEventByHisWord(card, {
      account: "me@example.com",
      calendar: "primary",
    })
  ).toMatchObject({
    eventId: "gcal-2",
    popupsConfirmed: true,
  });
  made.mockRestore();
});

test("with the calendar off in his settings, nothing is written and the error says so", async () => {
  setSettings({ ...before, appointmentsCalendar: undefined });
  await expect(
    addEventByHisWord(card, { account: "", calendar: "primary" })
  ).rejects.toThrow("calendar is off");
});

/** A calendar holding `held` (id to private properties), spied on: which calendar it was opened as, what it removed. */
function calendarHolding(held: Record<string, Record<string, string>>) {
  const removed: string[] = [];
  const base = google.googleCalendar("", "");
  const opened = spyOn(google, "googleCalendar").mockReturnValue({
    ...base,
    read: (id: string) =>
      Promise.resolve(
        held[id] ? { extendedProperties: { private: held[id] }, id } : null
      ),
    remove: (id: string) => {
      removed.push(id);
      return Promise.resolve();
    },
  });
  return { opened, removed };
}
const added = {
  account: "me@example.com",
  calendar: "work",
  eventId: "gcal-1",
  id: card.id,
};

test("Undo removes the card's event from the calendar named on its added line", async () => {
  const { opened, removed } = calendarHolding({
    "gcal-1": { lifeDecision: card.id, lifeOutput: "decision" },
  });
  expect(await removeEventByHisWord(added)).toBe("gcal-1");
  expect(opened).toHaveBeenCalledWith("work", "me@example.com");
  expect(removed).toEqual(["gcal-1"]);
  opened.mockRestore();
});

test("Undo of an event already gone succeeds, removing nothing", async () => {
  const { opened, removed } = calendarHolding({});
  expect(await removeEventByHisWord(added)).toBe("gcal-1");
  expect(removed).toEqual([]);
  opened.mockRestore();
});

test("Undo refuses an event of another card or not Life's, removing nothing", async () => {
  const { opened, removed } = calendarHolding({
    "gcal-1": { lifeDecision: "dec_000000000002", lifeOutput: "decision" },
    "gcal-2": {
      lifeAppointment: "apt_000000000001",
      lifeOutput: "appointments",
    },
    "gcal-3": {},
  });
  const refused = await Promise.allSettled(
    ["gcal-1", "gcal-2", "gcal-3"].map((eventId) =>
      removeEventByHisWord({ ...added, eventId })
    )
  );
  expect(
    refused.map((r) =>
      r.status === "rejected" && r.reason instanceof Error
        ? r.reason.message
        : undefined
    )
  ).toEqual(
    Array.from(
      { length: 3 },
      () => "the calendar event is not the one Life wrote"
    )
  );
  expect(removed).toEqual([]);
  opened.mockRestore();
});

test("Undo refuses a line missing its calendar, account or event id", async () => {
  const { opened } = calendarHolding({});
  const refused = await Promise.allSettled(
    ["account", "calendar", "eventId"].map((missing) =>
      removeEventByHisWord({ ...added, [missing]: undefined })
    )
  );
  expect(
    refused.map((r) =>
      r.status === "rejected" && r.reason instanceof Error
        ? r.reason.message
        : undefined
    )
  ).toEqual(
    Array.from(
      { length: 3 },
      () => "Not done: Life doesn't know which calendar holds it."
    )
  );
  expect(opened).not.toHaveBeenCalled();
  opened.mockRestore();
});

test("the selected calendar gets a busy popup at start, no invites. A mismatched response preserves Undo", async () => {
  setSettings({
    appointmentsCalendar: { account: "test@example.test", calendar: "work" },
  });
  const exec = spyOn(
    await import("../../core/proc"),
    "execOk"
  ).mockResolvedValue(
    JSON.stringify({
      event: {
        id: "ev",
        start: { dateTime: "2026-12-01T01:00:00Z" },
        end: { dateTime: "2026-12-01T05:00:00Z" },
        reminders: { overrides: [{ method: "popup", minutes: 60 }] },
      },
    })
  );
  try {
    expect(
      await addEventByHisWord(card, {
        account: "test@example.test",
        calendar: "work",
      })
    ).toMatchObject({
      calendar: "work",
      eventId: "ev",
      popupsConfirmed: false,
    });
    const args = exec.mock.calls[0]?.[0] ?? [];
    expect(args.slice(0, 4)).toEqual(["gog", "calendar", "create", "work"]);
    for (const arg of [
      "--reminder=popup:0m",
      "--transparency=busy",
      "--send-updates=none",
      "--account=test@example.test",
    ])
      expect(args).toContain(arg);
    expect(args.join(" ")).not.toMatch(/attendee|reminder=email/);
    exec.mockResolvedValue("{}");
    await expect(
      addEventByHisWord(card, {
        account: "test@example.test",
        calendar: "work",
      })
    ).rejects.toThrow("did not confirm");
  } finally {
    exec.mockRestore();
  }
});
