import { z } from "zod";

import { isTimeZone } from "../core/time-zone";
import { AppointmentId } from "./appointment";
import { LocalTime } from "./episode";
import { isoDateTime } from "./fields";
import { ObservationId } from "./observation";

/**
 * memory/appointment-events.jsonl, append-only, written by the calendar sync and his Remove and Undo
 * (`host/outputs/appointments-calendar.ts`): `created`, an event Life wrote for an appointment; `removed`, that event deleted by
 * Life (the appointment gone); `refused`, that event deleted by him (in his calendar, or by Remove), so it is never
 * written again; `restored`, his Undo of that, which lifts it. Each line names what the appointment was read from: its
 * facts (the night's), or the messages it was agreed in (the arrival reader's).
 */
export const AppointmentOccurrence = z
  .object({
    allDay: z.boolean().optional(),
    from: z.string().min(1),
    start: LocalTime.optional(),
    to: z.string().min(1),
    zone: z.string().refine(isTimeZone).optional(),
  })
  .strict();

export type AppointmentOccurrence = z.infer<typeof AppointmentOccurrence>;

export const AppointmentEvent = z
  .object({
    appointment: AppointmentId,
    at: isoDateTime,
    /** The calendar it was in (the `appointments` setting's then). */
    calendar: z.string().min(1),
    /** On his Remove of one he had confirmed (its event's `lifeConfirmed`), and its Undo: written again confirmed. */
    confirmed: z.literal(true).optional(),
    /** Its id in that calendar. */
    event: z.string().min(1),
    /** The keys of the messages an appointment agreed in new lines was read from (`eventKey`, or a turn's key). */
    messages: z.array(z.string().min(1)).min(1).optional(),
    observations: z.array(ObservationId).min(1).optional(),
    /** The published occurrence bounds and zone, preserved across Remove and replay. */
    occurrence: AppointmentOccurrence.optional(),
    op: z.enum(["created", "removed", "refused", "restored"]),
    schemaVersion: z.literal(1),
  })
  .strict()
  .refine(
    (e) => (e.messages === undefined) !== (e.observations === undefined),
    {
      message: "its facts or its messages, one of the two",
    }
  );

export type AppointmentEvent = z.infer<typeof AppointmentEvent>;
