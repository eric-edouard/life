import { clock } from "../../core/clock";
import { log } from "../../core/log";
import {
  type AssignmentRow,
  anchorsOf,
  filtersOf,
} from "../../desk-store/desk-read";
import { isOnOrAfter } from "../../events/event-channels";
import { type Matchable, matcherOf } from "../../events/event-match";
import type { People } from "../../memory/who";
import {
  type EventFilter,
  eventFilterOf,
} from "../../records/registered-agent";
import type { Desk } from "../store/desk-writes";

// Queueing an agent's events (the desk's polls, `desk-polls.ts`): the one insert, and which assignment of each agent an
// event wakes (`routeOf`).

/** Who his people are, read when a poll first needs them: once per poll (`readPeopleOnce`). */
export type ReadPeople = () => Promise<People>;

/**
 * Queues `wakes` (one event each) as `name`, each only once per agent: an event already queued for any assignment of
 * the wake's agent, consumed, dropped or closed, is never queued for another (a poll read again after a restart, or
 * after the assignment it went to closed, wakes no sibling). The one boundary every poll queues through.
 */
export function queue(
  db: Desk["db"],
  name: string,
  wakes: { assignment: string; eventId: string; payload: unknown }[]
) {
  for (const w of wakes) {
    const { changes } = db.run(
      "insert or ignore into event (assignment_id, event_id, name, payload, received_at) select ?1, ?2, ?3, ?4, ?5 where exists (select 1 from assignment where id = ?1 and closed_at is null) and not exists (select 1 from event e join assignment s on s.id = e.assignment_id where e.event_id = ?2 and s.agent_id = (select agent_id from assignment where id = ?1))",
      [
        w.assignment,
        w.eventId,
        name,
        JSON.stringify(w.payload),
        clock().toISOString(),
      ]
    );
    if (changes > 0) {
      log("desk.queued", {
        assignment: w.assignment,
        event: name,
        eventId: w.eventId,
      });
    }
  }
}

/** Why an event wakes an assignment: its wait matches, or (for legacy ranking tests) by person or meaning. */
export type WakeWhy =
  | { why: "wait" }
  | { why: "person" }
  | { similarity: number; why: "meaning" };

/** An assignment an event may wake, as `routeOf` ranks it: its agent, whether it is the agent's own (no anchors), when it was opened. */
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
        isOwn: anchorsOf(db, s.id).length === 0,
        openedAt: s.opened_at,
      },
    ])
  );

/** A wake's rank: a matter's wait, the agent's own wait, then the net by a person, then by meaning. */
const rankOf = (w: WakeWhy, h: Holder | undefined) => {
  if (w.why === "wait") {
    return h?.isOwn ? 1 : 0;
  }
  return w.why === "person" ? 2 : 3;
};
const similarityOf = (w: WakeWhy) => (w.why === "meaning" ? w.similarity : 0);

/**
 * Of `wakes`, one per event and agent, in their order (pure): a wait beats the wide net; among waits a matter's beats the
 * agent's own listening; among nets a person beats meaning, then the closer meaning; a tie left goes to the assignment
 * opened first. Two agents an event wakes are both woken (his ruling: overlapping listening is fine).
 */
export function routeOf<
  T extends { assignment: string; by: WakeWhy; eventId: string },
>(wakes: T[], holders: Map<string, Holder>): T[] {
  const of = (w: T) => holders.get(w.assignment);
  const picked = new Set<T>();
  const seen = new Set<string>();
  for (const w of wakes.toSorted(
    (x, y) =>
      rankOf(x.by, of(x)) - rankOf(y.by, of(y)) ||
      similarityOf(y.by) - similarityOf(x.by) ||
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
 * Each open assignment's wakes by `events`: those its wait wants (`matcherOf`), from after it was opened (by the event's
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
  filterOf: (f: EventFilter) => EventFilter | null = (f) => f
) {
  const wakes = assignments.flatMap((s) => {
    const matchers = filtersOf(s).flatMap((w) => {
      const f = filterOf(eventFilterOf(w));
      return (f && matcherOf(f, people)) ?? [];
    });
    return events.flatMap((e) =>
      isOnOrAfter(e, s.opened_at) &&
      matchers.some((isMatch) => isMatch(e.matchable))
        ? [
            {
              assignment: s.id,
              by: { why: "wait" } as WakeWhy,
              eventId: e.eventId,
              payload: e.payload,
            },
          ]
        : []
    );
  });
  return routeOf(wakes, holdersOf(db, assignments)).map(({ by, ...w }) => w);
}
