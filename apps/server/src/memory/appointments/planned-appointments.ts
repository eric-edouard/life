import type { Appointment } from "../../records/appointment";
import { dayStart, zoneNow } from "../time/zone-store";
import type {
  ArrivalAppointment,
  PublishedMeeting,
} from "./arrival-appointments";
import { matchingArrivalsOf, meetingTimeOf } from "./arrival-appointments";

// One draft per meeting, from the night's appointments and the arrival's: what the calendar sync writes and what the
// event sheet shows (`read-appointments.ts`), one rule for both.

/** What the sync writes: one of the night's appointments (with `agreed` when he agreed it in new lines), or one agreed in new lines. */
export type Planned =
  | (Appointment & {
      agreed?: { link: string | null; unit?: string };
      arrival?: ArrivalAppointment;
    })
  | ArrivalAppointment;
export const isArrival = (a: Planned): a is ArrivalAppointment =>
  "messages" in a;
/** Whether an appointment's event ends after `now` (its own instant, in its zone). */
export const isAhead = (
  a: Planned,
  now: Date,
  published?: PublishedMeeting
) => {
  const here = zoneNow();
  const { allDay, to } = meetingTimeOf(a, here, published);
  // A whole day ends at midnight where it is.
  const end = allDay ? dayStart(to, a.zone ?? here) : new Date(to);
  return end.getTime() > now.getTime();
};

/**
 * One draft per meeting: a night's appointment and an arrival of the same id or meeting (`isSameMeeting`) are one, with the night's
 * details, his agreement and its link, under the id that already has event lines (`hasEvent`), else the arrival's;
 * a night's appointment whose event says he agreed it (`agreedOn`) stays agreed; an arrival already over is left out.
 */
export function plannedOf(
  night: readonly Appointment[],
  arrivals: readonly ArrivalAppointment[],
  agreedOn: ReadonlyMap<string, { link: string | null; unit?: string }>,
  hasEvent: (id: string) => boolean,
  now: Date,
  published: ReadonlyMap<string, PublishedMeeting | undefined> = new Map()
): Planned[] {
  const ahead = arrivals.filter((a) => isAhead(a, now, published.get(a.id)));
  // One to one: an arrival joins one night's appointment at most, its own id's first, then one of its start.
  const joined = new Set(night.map((n) => n.id));
  const byId = new Map(ahead.map((a) => [a.id, a]));
  const match = matchingArrivalsOf(byId, published, agreedOn.keys());
  const nights = night.map((n) => {
    const id = byId.has(n.id)
      ? n.id
      : match(n, n.id).find((candidate) => !joined.has(candidate));
    if (typeof id !== "string" || id === "") {
      const agreed = agreedOn.get(n.id);
      return agreed ? { ...n, agreed } : n;
    }
    joined.add(id);
    const a = byId.get(id);
    return {
      ...n,
      agreed: a ? { link: a.link, unit: a.unit } : agreedOn.get(id),
      arrival: a,
      id: hasEvent(n.id) ? n.id : id,
    };
  });
  return [...nights, ...ahead.filter((a) => !joined.has(a.id))];
}
