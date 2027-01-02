import { settings } from "../../core/settings";
import { eventOf } from "../asks/needs";
import type {
  Added,
  SubmittedRequestForOwner,
} from "./submitted-request-events";
import { OWNER_REQUESTS_VERSION } from "./submitted-request-events";

// The calendar write of a request's `adds` option (his word of 21 Nov 2026): the host's writer, its limit and the
// `added` line `answer-submitted-request.ts` stores, once, never retried.

export type EventCalendarTarget = Required<Pick<Added, "account" | "calendar">>;

/** Only event cards have a destination. Null means no calendar can be used. An actual write keeps its recorded destination. */
export function eventTargetOf(
  d: Pick<SubmittedRequestForOwner, "needs" | "added" | "answer">,
  read = settings
): EventCalendarTarget | null | undefined {
  if (!eventOf(d.needs)) return undefined;
  // An answered card must never show a later choice, even during a write or after a crash.
  if (d.added || d.answer) {
    const { account, calendar } = d.added ?? {};
    return account !== undefined && calendar !== undefined
      ? { account, calendar }
      : undefined;
  }
  const target = read().appointmentsCalendar;
  if (!target || !target.account.trim() || !target.calendar.trim()) return null;
  return { account: target.account, calendar: target.calendar };
}

/** Writes the event of the request `d` into his calendar (host: `addEventByHisWord`): the event's id and the calendar it went to; throws when it could not. */
export type AddEventByHisWord = (
  d: Omit<SubmittedRequestForOwner, "state">,
  target: EventCalendarTarget
) => Promise<
  Required<Pick<Added, "account" | "calendar" | "eventId">> &
    Pick<Added, "popupsConfirmed">
>;

/** The most an add may take: one calendar write through `gog`. */
export const ADD_LIMIT_MS = 60_000;

/** The line for an add that never ended (a crash): the calendar may hold the event, so it is never retried. */
export const addNeverEndedOf = (
  d: Pick<SubmittedRequestForOwner, "id">,
  at: string
): Added => ({
  at,
  error:
    "may not have been added: the write started and never ended: look in his calendar before asking again",
  id: d.id,
  kind: "added",
  schemaVersion: OWNER_REQUESTS_VERSION,
});
