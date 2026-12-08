import { z } from "zod";
import { PUSH_ID } from "../../core/push";
import { openAppointment, readsOnce } from "../../memory/find-refs";
import { openById } from "../../memory/open-by-id";
import { deepLinkOf } from "../../memory/refs";
import { AppointmentId } from "../../records/appointment";
import { isoDateTime } from "../../records/fields";
import {
  readPublishedMeeting,
  removeAppointment,
  restoreAppointment,
} from "../appointments-calendar";
import { readPeopleAndOrganizations } from "../matter-rows";
import { hisOnly, type LifeServer, tool, toolPageOf } from "./mcp-tool";

/** `fetch`'s arguments: an id, and a recording's page or cut. */
export const FetchArgs = z.object({
  at: isoDateTime
    .optional()
    .describe("A recording cut from this instant (a call's `at`)"),
  fromTurn: z.int().min(0).optional(),
  id: z
    .string()
    .describe(
      "Conversation id, unit id or turn ref from another tool, or a read part ref from Next reads"
    ),
  limit: z.int().min(1).max(500).optional(),
  until: isoDateTime
    .optional()
    .describe("A recording cut before this instant (a call's `until`)"),
});

/** Opens any `fetch` ref with per-request appointment calendar bounds, `server`'s tool pages among the ask pages (`toolPageOf`). */
export const openFetched = (
  { at, fromTurn, id, limit, until }: z.infer<typeof FetchArgs>,
  server: LifeServer
) =>
  openById(
    id,
    fromTurn,
    limit,
    readPeopleAndOrganizations,
    readsOnce(readPublishedMeeting),
    { at, until },
    (page) => toolPageOf(server, page)
  );

/** Registers the appointments Life added to his calendar: `read_appointments` (the event sheet) and his Remove or Undo. */
export function appointmentTools(server: LifeServer) {
  tool(server, {
    access: "read",
    input: z.object({
      appointment: AppointmentId.optional(),
      pushId: z.string().regex(PUSH_ID).optional(),
    }),
    name: "read_appointments",
    run: async (q) => {
      if ((q.appointment === undefined) === (q.pushId === undefined)) {
        throw new Error("Give `appointment` or `pushId`, one of the two.");
      }
      const found = await openAppointment(q, readsOnce(readPublishedMeeting));
      if (!found) {
        throw new Error("No such appointment.");
      }
      const deepLink = deepLinkOf(found.appointment);
      return deepLink ? { ...found, deepLink } : found;
    },
    says: "One appointment Life keeps in his calendar (an event it added, marked `(Life)`), by its push's `pushId` (16 hex) or its id (`apt_…`), JSON: `appointment`, `pushId`, `title`, `startsAt` and `endsAt` (instants, or days when `allDay`; the end exclusive), `where`, `link` (a meeting link copied from the messages), `from` (the message it was read from: `chat`, `message` ref, `sender` (a party), `at`, `text`; null when Life can't open it), `matterId`, `addedAt` (its first event), `removedAt` (when he removed it; null while it is in his calendar).",
  });
  tool(server, {
    access: "reversible",
    input: z.object({
      action: z.enum(["remove", "restore"]),
      appointment: AppointmentId,
    }),
    name: "change_appointment",
    run: hisOnly(({ action, appointment }) =>
      action === "remove"
        ? removeAppointment(appointment)
        : restoreAppointment(appointment)
    ),
    says: "His Remove or Undo of an appointment Life added to his calendar, only on his own tap or words: `remove` deletes its event (already gone counts) and Life never writes it again; `restore` lifts that and writes it again. `result`: `removed`, `restored`, or `failed` with its `reason` (then nothing changed).",
  });
}
