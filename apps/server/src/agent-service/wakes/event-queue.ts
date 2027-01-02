import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { filtersOf } from "../../agent-service-reads/agent-service-read";
import { isOwnAssignmentOf } from "../../agent-service-reads/assignment-reads";
import { initiativeSince } from "../../core/settings";
import { isOnOrAfter } from "../../events/event-channels";
import type { Matchable } from "../../events/event-match";
import { matcherOf } from "../../events/event-match";
import type { People } from "../../memory/people/read-people";
import { localDate } from "../../memory/time/zone-store";
import type { EventFilter } from "../../records/registered-agent";
import { eventFilterOf } from "../../records/registered-agent";
import type { AgentService } from "../store/agent-service-writes";

// Which assignment of each agent an event wakes (`routeOf`), for the agent service's polls (`agent-service-polls.ts`); the one insert is
// `queue` (`agent-service-writes.ts`).

/** Who his people are, read when a poll first needs them: once per poll (`readPeopleOnce`). */
export type ReadPeople = () => Promise<People>;

/** An assignment an event may wake, as `routeOf` ranks it: its agent (a reminder's is its own hearer: two of his on one event both wake), whether it is the agent's own (`isOwnAssignmentOf`), when it was opened. */
export interface Holder {
  agent: string;
  isOwn: boolean;
  openedAt: string;
}

/** Each of `assignments` as `routeOf` ranks it, by its id. */
export const holdersOf = (
  db: AgentService["db"],
  assignments: AssignmentRow[]
) =>
  new Map<string, Holder>(
    assignments.map((s) => [
      s.id,
      {
        agent: s.reminder_id === null ? s.agent_id : s.id,
        isOwn: isOwnAssignmentOf(db, s),
        openedAt: s.opened_at,
      },
    ])
  );

/** A wake's rank: a matter's wait before the agent's own. */
const rankOf = (h: Holder | undefined) => (h?.isOwn === true ? 1 : 0);

/**
 * Of `wakes`, one per event and agent, in their order (pure): a matter's wait beats the agent's own listening; a tie
 * left goes to the assignment opened first. Two agents an event wakes are both woken (his ruling: overlapping
 * listening is fine).
 */
export function routeOf<T extends { assignment: string; eventId: string }>(
  wakes: T[],
  holders: Map<string, Holder>
): T[] {
  const of = (w: T) => holders.get(w.assignment);
  const picked = new Set<T>();
  const seen = new Set<string>();
  for (const w of wakes.toSorted(
    (x, y) =>
      rankOf(of(x)) - rankOf(of(y)) ||
      (of(x)?.openedAt ?? "").localeCompare(of(y)?.openedAt ?? "")
  )) {
    const key = JSON.stringify([w.eventId, of(w)?.agent ?? w.assignment]);
    if (!seen.has(key)) {
      seen.add(key);
      picked.add(w);
    }
  }
  return wakes.filter((w) => picked.has(w));
}

/**
 * Each open assignment's wakes by `events`: those its wait wants (`filtersOf`, `matcherOf`; its matter's watch
 * wakes it only as a facts-only `matter.woke`, `pollMatterWakes`), from after it was opened (by the event's
 * instant, else by its day against the local day it was opened), each filter read through `filterOf` (a call's,
 * `callFilterOf`): nothing before is new to it; one assignment per agent
 * (`routeOf`). One already queued for the agent is refused by `queue`.
 */
export function agentWakesOf<T>(
  db: AgentService["db"],
  assignments: AssignmentRow[],
  people: People,
  events: {
    at?: string;
    day?: string;
    eventId: string;
    matchable: Matchable;
    payload: T;
  }[],
  filterOf: (f: EventFilter) => EventFilter | null = (f) => f
) {
  const start = initiativeSince();
  const wakes = assignments.flatMap((s) => {
    const matchers = filtersOf(s).flatMap((w) => {
      const f = filterOf(eventFilterOf(w));
      return (f && matcherOf(f, people)) ?? [];
    });
    return events.flatMap((e) =>
      (start === undefined ||
        s.reminder_id !== null ||
        (typeof e.at === "string" && e.at !== ""
          ? Date.parse(e.at) >= Date.parse(start)
          : (e.day ?? "") > localDate(start))) &&
      isOnOrAfter(e, s.opened_at) &&
      matchers.some((isMatch) => isMatch(e.matchable))
        ? [
            {
              assignment: s.id,
              eventId: e.eventId,
              payload: e.payload,
            },
          ]
        : []
    );
  });
  return routeOf(wakes, holdersOf(db, assignments));
}
