import { afterEach, expect, spyOn, test } from "bun:test";
import { setSettings, settings } from "../../core/settings";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as google from "../outputs/google-calendar";
import {
  addEventByHisWord,
  removeEventByHisWord,
} from "./owner-request-event-calendar";

const before = settings();
afterEach(() => setSettings(before));
const card = {
  id: "dec_000000000001",
  needs: [
    {
      end: "2026-12-01T12:00:00+07:00",
      kind: "event",
      place: "Blue Reef",
      reminders: [60, 1440],
      start: "2026-12-01T08:00:00+07:00",
      title: "Dive course",
    },
  ],
} as unknown as Omit<SubmittedRequestForOwner, "state">;

test("the card's event is written once as Life's own card event: busy, popup reminders only, no guests, never the appointments' mark", async () => {
  setSettings({
    ...before,
    appointmentsCalendar: { account: "me@example.com", calendar: "primary" },
  });
  const create = spyOn(google, "googleCalendar").mockReturnValue({
    create: () => Promise.resolve("gcal-1"),
  } as never);
  expect(await addEventByHisWord(card)).toEqual({
    account: "me@example.com",
    calendar: "primary",
    eventId: "gcal-1",
  });
  expect(create).toHaveBeenCalledWith("primary", "me@example.com");
  create.mockRestore();
  const made = spyOn(google, "googleCalendar");
  made.mockReturnValue({
    create: (f: unknown, props: unknown) => {
      expect(f).toMatchObject({
        busy: true,
        reminders: ["popup:60m", "popup:1440m"],
        summary: "Dive course",
      });
      expect(props).toEqual({ lifeDecision: card.id, lifeOutput: "decision" });
      return Promise.resolve("gcal-2");
    },
  } as never);
  expect((await addEventByHisWord(card)).eventId).toBe("gcal-2");
  made.mockRestore();
});

test("with the calendar off in his settings, nothing is written and the error says so", async () => {
  setSettings({ ...before, appointmentsCalendar: undefined });
  await expect(addEventByHisWord(card)).rejects.toThrow("calendar is off");
});

const { removeOwned } = google.googleCalendar("", "");
/** A calendar holding `held` (id to private properties), spied on: which calendar it was opened as, what it removed. */
function calendarHolding(held: Record<string, Record<string, string>>) {
  const removed: string[] = [];
  const opened = spyOn(google, "googleCalendar").mockReturnValue({
    read: (id: string) =>
      Promise.resolve(
        held[id] ? { extendedProperties: { private: held[id] }, id } : null
      ),
    remove: (id: string) => {
      removed.push(id);
      return Promise.resolve();
    },
    removeOwned,
  } as never);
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
    refused.map((r) => r.status === "rejected" && r.reason.message)
  ).toEqual(new Array(3).fill("the calendar event is not the one Life wrote"));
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
    refused.map((r) => r.status === "rejected" && r.reason.message)
  ).toEqual(
    new Array(3).fill("Not done: Life doesn't know which calendar holds it.")
  );
  expect(opened).not.toHaveBeenCalled();
  opened.mockRestore();
});
