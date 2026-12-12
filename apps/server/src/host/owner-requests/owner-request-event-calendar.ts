import { refuseOutwardInCopy } from "../../core/replay";
import { settings } from "../../core/settings";
import {
  DESCRIPTION_MAX,
  mapLinksOf,
} from "../../memory/appointments/calendar-events";
import { eventOf } from "../../memory/asks/needs";
import type { AddEventByHisWord } from "../../memory/owner-requests/owner-request-add";
import type { Added } from "../../memory/owner-requests/submitted-request-events";
import { clip } from "../../memory/units/units";
import { googleCalendar } from "../outputs/google-calendar";

// An agent's event on his yes (his word of 21 Nov 2026): a card's `event` need written once into the `appointments`
// setting's calendar, with its popup reminders (never mail, never guests, nothing sent), marked `lifeOutput=decision` so
// neither the appointments' sync nor the Past calendar ever touches it again: an event he deletes stays deleted. His
// Undo of that answer removes it from the calendar it went to, and only it (`removeEventByHisWord`).

/** Writes the card's event on his answer; returns its Google id and calendar, throws when it could not (recorded as `added`'s error, never retried). */
export const addEventByHisWord: AddEventByHisWord = async (d) => {
  const { appointmentsCalendar: s } = settings();
  const event = eventOf(d.needs);
  if (!s) {
    throw new Error("the calendar is off in his settings");
  }
  if (!event) {
    throw new Error("the decision holds no event");
  }
  refuseOutwardInCopy("a card's calendar event");
  const eventId = await googleCalendar(s.calendar, s.account).create(
    {
      allDay: false,
      busy: true,
      description: clip(
        [
          "Added by Life on your yes to an agent's card.",
          ...(event.place ? mapLinksOf({ name: event.place }) : []),
        ].join("\n"),
        DESCRIPTION_MAX
      ),
      from: event.start,
      location: event.place ?? null,
      reminders: event.reminders.map((m) => `popup:${m}m`),
      summary: event.title,
      to: event.end,
    },
    { lifeDecision: d.id, lifeOutput: "decision" }
  );
  return { account: s.account, calendar: s.calendar, eventId };
};

/** Removes the event his answer's `added` line holds from the calendar it went to, whatever his setting says now, only when it is this card's; one already gone counts as removed. */
export async function removeEventByHisWord({
  account,
  calendar,
  eventId,
  id,
}: Pick<Added, "account" | "calendar" | "eventId" | "id">) {
  if (!(account && calendar && eventId)) {
    throw new Error("Not done: Life doesn't know which calendar holds it.");
  }
  refuseOutwardInCopy("removing a card's calendar event");
  await googleCalendar(calendar, account).removeOwned(eventId, {
    lifeDecision: id,
    lifeOutput: "decision",
  });
  return eventId;
}
