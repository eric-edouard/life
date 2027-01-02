import { PUSH_ID } from "@life/push-relay/push";
import { z } from "zod";

import { Refused } from "../../../core/refused";
import { settings } from "../../../core/settings";
import { openAppointment, readsOnce } from "../../../memory/lookups/find-refs";
import { deepLinkOf } from "../../../memory/refs/refs";
import { AppointmentId } from "../../../records/appointment";
import {
  readPublishedMeeting,
  removeAppointment,
  restoreAppointment,
} from "../../outputs/appointments-calendar";
import { readNextCalendarEvent } from "../../outputs/next-calendar-event";
import { CALENDAR_DAYS_MAX, readCalendar } from "../../outputs/read-calendar";
import { connectorTool } from "../mcp-tool";
import { sharedWrite } from "./shared-write";

// The appointments Life added to his calendar: `read_life_calendar_appointment` (the event sheet) and his Remove or Undo.
// And that calendar itself, whoever added an event: an agent's read (`read_calendar`), the widget's (`read_next_calendar_event`).

// His Remove or Undo of one, on his own tap or words.
export const REMOVE_OR_RESTORE_LIFE_APPOINTMENT = sharedWrite({
  access: "reversible",
  connector: { omit: ["said"] },
  agentTool: {
    fields: { said: z.string().min(1).max(8000) },
  },
  allowedAgentRoles: ["main", "worker"],
  input: z.object({
    action: z.enum(["remove", "restore"]),
    appointment: AppointmentId,
    said: z.string().min(1).max(8000).optional(),
  }),
  isHisOnly: true,
  name: "remove_or_restore_life_appointment",
  run: async ({ action, appointment, said }, caller) => {
    caller.hisWords(said);
    const done = await (action === "remove"
      ? removeAppointment(appointment)
      : restoreAppointment(appointment));
    if (done.result !== "failed") {
      caller.acted({
        kind: "done",
        what:
          action === "remove"
            ? "Removed an appointment Life added"
            : "Restored an appointment Life added",
      });
    }
    return done;
  },
  says: "{{owner}}'s Remove or Undo of an appointment Life added to {{owner}}'s calendar, only on {{owner}}'s own tap or words: `remove` deletes its event (already gone counts) and Life never writes it again; `restore` lifts that and writes it again. `result`: `removed`, `restored`, or `failed` with its `reason` (then nothing changed).",
});

export const APPOINTMENT_TOOLS = [
  // An agent's read of the calendar; his apps have the widget's own below.
  connectorTool({
    access: "read",
    input: z.object({
      from: z.iso.date().optional().describe("First day; default today"),
      to: z.iso
        .date()
        .optional()
        .describe(
          `Last day, included; default a week on, at most ${CALENDAR_DAYS_MAX} days`
        ),
    }),
    isLoadedAtStart: ["main"],
    isOffered: () => Boolean(settings().appointmentsCalendar),
    name: "read_calendar",
    paged: "events",
    run: (range) => readCalendar(range),
    says: "{{owner}}'s Google Calendar, read now, past or future: every event from day `from` to day `to`, earliest first, whoever added it: `title`, `startsAt` and `endsAt` (days when `allDay`, the end exclusive), `where`, `notes`, `people` with their answers, `declined` when {{owner}} said no. Appointments made in chats may not be in it yet: `read_day`, `read_matters`.",
    surfaces: ["reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({
      appointment: AppointmentId.optional(),
      pushId: z.string().regex(PUSH_ID).optional(),
    }),
    name: "read_life_calendar_appointment",
    run: async (q) => {
      if ((q.appointment === undefined) === (q.pushId === undefined)) {
        throw new Refused(
          "invalid_arguments",
          "Give `appointment` or `pushId`, one of the two."
        );
      }
      const found = await openAppointment(q, readsOnce(readPublishedMeeting));
      if (!found) {
        throw new Refused("not_done", "No such appointment.");
      }
      const deepLink = deepLinkOf(found.appointment);
      return deepLink !== null && deepLink !== ""
        ? { ...found, deepLink }
        : found;
    },
    says: [
      "One appointment Life added to the owner's calendar (marked `(Life)`), by its push's `pushId` or its `apt_…` id: its title, times, place, link, source message, Matter, and whether {{owner}} removed it (`remove_or_restore_life_appointment`, on {{owner}}'s tap or words).",
      "One appointment Life keeps in {{owner}}'s calendar (an event it added, marked `(Life)`), by its push's `pushId` (16 hex) or its id (`apt_…`), JSON: `appointment`, `pushId`, `title`, `startsAt` and `endsAt` (instants, or days when `allDay`; the end exclusive), `where`, `link` (a meeting link from the messages), `from` (the message it was read from: `chat`, `message` ref, `sender` (a party), `at`, `text`; null when Life can't open it), `matterId`, `addedAt` (its first event), `removedAt` (when {{owner}} removed it; null while it is in {{owner}}'s calendar).",
    ],
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({}),
    isHisOnly: true,
    name: "read_next_calendar_event",
    run: async () => ({ event: await readNextCalendarEvent() }),
    // His phone's own read, no agent's: what it gives is under "next calendar event" in the glossary.
    says: "The next event, for {{owner}}'s phone's widget.",
    surfaces: ["connector"],
  }),
];
