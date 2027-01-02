import { z } from "zod";

import { refuseOutwardInCopy } from "../../core/replay";
import {
  DESCRIPTION_MAX,
  mapLinksOf,
} from "../../memory/appointments/calendar-events";
import { eventOf } from "../../memory/asks/needs";
import type { AddEventByHisWord } from "../../memory/owner-requests/requests-for-owner";
import type { Added } from "../../memory/owner-requests/submitted-request-events";
import { clip } from "../../memory/units/units";
import { googleCalendar } from "../outputs/google-calendar";

// An agent's event on his yes (his word of 21 Nov 2026): a card's `event` need written once into the `appointments`
// setting's calendar, with its popup reminders (never mail, never guests, nothing sent), marked `lifeOutput=decision` so
// neither the appointments' sync nor the Past calendar ever touches it again: an event he deletes stays deleted. His
// Undo of that answer removes it from the calendar it went to, and only it (`removeEventByHisWord`).

// Only the create response can confirm the saved popups. Missing evidence must never lose the id for Undo.
const SavedEvent = z.object({
  start: z.object({ dateTime: z.string() }),
  end: z.object({ dateTime: z.string() }),
  transparency: z.literal("opaque").optional(),
  reminders: z.object({
    useDefault: z.literal(false).optional(),
    overrides: z.array(
      z.object({ method: z.literal("popup"), minutes: z.number() })
    ),
  }),
});

/** Writes the card's event on his answer; returns its Google id and calendar, throws when it could not (recorded as `added`'s error, never retried). */
export const addEventByHisWord: AddEventByHisWord = async (d, s) => {
  const event = eventOf(d.needs);
  if (!s.account.trim() || !s.calendar.trim()) {
    throw new Error("the calendar is off in his settings");
  }
  if (!event) {
    throw new Error("the request holds no event");
  }
  refuseOutwardInCopy("a card's calendar event");
  let popupsConfirmed = false;
  const eventId = await googleCalendar(s.calendar, s.account).create(
    {
      allDay: false,
      busy: true,
      description: clip(
        [
          "Added by Life on your yes to an agent's card.",
          ...(event.place !== undefined && event.place !== ""
            ? mapLinksOf({ name: event.place })
            : []),
        ].join("\n"),
        DESCRIPTION_MAX
      ),
      from: event.start,
      location: event.place ?? null,
      reminders: event.reminders.map((m) => `popup:${m}m`),
      summary: event.title,
      to: event.end,
    },
    // Existing calendar metadata identifies the event across upgrades.
    { lifeDecision: d.id, lifeOutput: "decision" },
    (response) => {
      const saved = SavedEvent.safeParse(response).data;
      if (!saved) return;
      const minutes = saved.reminders.overrides.map((r) => r.minutes);
      popupsConfirmed =
        Date.parse(saved.start.dateTime) === Date.parse(event.start) &&
        Date.parse(saved.end.dateTime) === Date.parse(event.end) &&
        minutes.sort((a, b) => a - b).join(",") ===
          event.reminders.toSorted((a, b) => a - b).join(",");
    }
  );
  return { account: s.account, calendar: s.calendar, eventId, popupsConfirmed };
};

/** Removes the event his answer's `added` line holds from the calendar it went to, whatever his setting says now, only when it is this card's; one already gone counts as removed. */
export async function removeEventByHisWord({
  account,
  calendar,
  eventId,
  id,
}: Pick<Added, "account" | "calendar" | "eventId" | "id">) {
  if (
    account === undefined ||
    account === "" ||
    calendar === undefined ||
    calendar === "" ||
    eventId === undefined ||
    eventId === ""
  ) {
    throw new Error("Not done: Life doesn't know which calendar holds it.");
  }
  refuseOutwardInCopy("removing a card's calendar event");
  await googleCalendar(calendar, account).removeOwned(eventId, {
    lifeDecision: id,
    lifeOutput: "decision",
  });
  return eventId;
}
