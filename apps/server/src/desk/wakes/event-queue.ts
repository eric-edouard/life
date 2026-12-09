import {
  type AssignmentRow,
  filtersOf,
  isOwnAssignmentOf,
} from "../../desk-store/desk-read";
import { isOnOrAfter } from "../../events/event-channels";
import { type Matchable, matcherOf } from "../../events/event-match";
import type { People } from "../../memory/who";
import {
  type EventFilter,
  eventFilterOf,
  type WaitFilter,
} from "../../records/registered-agent";
import type { Desk } from "../store/desk-writes";

// Which assignment of each agent an event wakes (`routeOf`), for the desk's polls (`desk-polls.ts`); the one insert is
// `queue` (`desk-writes.ts`).

/** Who his people are, read when a poll first needs them: once per poll (`readPeopleOnce`). */
export type ReadPeople = () => Promise<People>;

/** Each matter assignment's wake filters beyond its wait (`readMatterWakeFilters`), by assignment id. */
export type MatterWakeFilters = ReadonlyMap<string, EventFilter[]>;

/**
 * What the desk's polls hear for assignment `s` (#2060, the one wake loop): its wait, plus what its leased matter waits
 * for beyond it (`extra`). Two filters hearing one event wake it once (`routeOf`, `queue`).
 */
export const wakeFiltersOf = (
  s: Pick<AssignmentRow, "id" | "wait_events">,
  extra: MatterWakeFilters = new Map()
): WaitFilter[] => [...filtersOf(s), ...(extra.get(s.id) ?? [])];

/** An assignment an event may wake, as `routeOf` ranks it: its agent, whether it is the agent's own (`isOwnAssignmentOf`), when it was opened. */
export interface Holder {
  agent: string;
  isOwn: boolean;
  openedAt: string;
}

/** Each of `assignments` as `routeOf` ranks it, by its id. */
export const holdersOf = (db: Desk["db"], assignments: AssignmentRow[]) =>
  new Map<string, Holder>(
    assignments.map((s) => [
      s.id,
      {
        agent: s.agent_id,
        isOwn: isOwnAssignmentOf(db, s),
        openedAt: s.opened_at,
      },
    ])
  );

/** A wake's rank: a matter's wait before the agent's own. */
const rankOf = (h: Holder | undefined) => (h?.isOwn ? 1 : 0);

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
 * Each open assignment's wakes by `events`: those its wait or its matter wants (`wakeFiltersOf`, `matcherOf`), from after it was opened (by the event's
 * instant, else by its day against the local day it was opened), each filter read through `filterOf` (a call's,
 * `callFilterOf`): nothing before is new to it; one assignment per agent
 * (`routeOf`). One already queued for the agent is refused by `queue`.
 */
export function agentWakesOf<T>(
  db: Desk["db"],
  assignments: AssignmentRow[],
  people: People,
  events: {
    at?: string;
    day?: string;
    eventId: string;
    matchable: Matchable;
    payload: T;
  }[],
  filterOf: (f: EventFilter) => EventFilter | null = (f) => f,
  extra: MatterWakeFilters = new Map()
) {
  const wakes = assignments.flatMap((s) => {
    const matchers = wakeFiltersOf(s, extra).flatMap((w) => {
      const f = filterOf(eventFilterOf(w));
      return (f && matcherOf(f, people)) ?? [];
    });
    return events.flatMap((e) =>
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
