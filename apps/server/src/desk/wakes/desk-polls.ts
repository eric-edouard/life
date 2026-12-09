import { clock, iso } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  type AssignmentRow,
  assignmentOfDecision,
  filtersOf,
  openAssignments,
  readCursor,
} from "../../desk-store/desk-read";
import {
  callFilterOf,
  callMatchableOf,
  canHearCalls,
  endedCallEventIdOf,
  heardCallsOf,
  readEndedCalls,
} from "../../events/ended-calls";
import { EVENT_CHANNELS, isOnOrAfter } from "../../events/event-channels";
import { matcherOf } from "../../events/event-match";
import {
  CALL_ENDED,
  MESSAGE_RECEIVED,
  messageMatchableOf,
  readMessageEvents,
} from "../../events/events";
import { MAX_PAGE } from "../../memory/changes";
import { eventIdsOf } from "../../memory/decisions/agent-question-lines";
import { agentQuestionsNow } from "../../memory/decisions/agent-questions";
import { decisionsHearingOf } from "../../memory/draft-contest";
import { readIsDirect } from "../../memory/matters/matter-direct";
import { readOpenMattersIndexed } from "../../memory/matters/matter-index";
import { deletionsNow } from "../../memory/memory-files";
import { type People, readPeople } from "../../memory/who";
import { WATCH } from "../../sources/voice-server/voice-store";
import { type Desk, queue, saveCursor } from "../store/desk-writes";
import { leasedAssignmentOf } from "./arrival-route";
import {
  agentWakesOf,
  holdersOf,
  type MatterWakeFilters,
  type ReadPeople,
  routeOf,
  wakeFiltersOf,
} from "./event-queue";

// The desk's polls (the desk spec, section 7): what its agents wait for, read into their queues (`queue`): the
// messages, the calls that ended and the event channels a wait names. The tick (`desk-tick.ts`) runs them in order.

/** `readPeople`, read at most once however often it is asked. */
export function readPeopleOnce(): ReadPeople {
  let read: Promise<People> | undefined;
  return () => {
    read ??= readPeople();
    return read;
  };
}

/**
 * What each of `assignments` holding its matter's live lease (`leasedAssignmentOf`) hears beyond its wait: the matter's
 * watch triggers, incoming by default (as the watcher reads them, `openWatchesOf`), and, a matter he handles directly
 * (`readIsDirect`), each of its people; none while he holds it. So the watcher's wake on a leased matter is the desk's
 * own (`routeMatterWakes` drops it). Read once a poll.
 */
export function readMatterWakeFilters(
  db: Desk["db"],
  assignments: readonly AssignmentRow[]
): MatterWakeFilters {
  const leased = assignments.filter(
    (s) => s.matter_id && leasedAssignmentOf(db, s.matter_id)?.id === s.id
  );
  if (leased.length === 0) {
    return new Map();
  }
  const matters = new Map(
    readOpenMattersIndexed(deletionsNow()).map((m) => [m.id, m])
  );
  const isDirect = readIsDirect(clock());
  return new Map(
    leased.flatMap((s) => {
      const m = matters.get(s.matter_id ?? "");
      if (m?.lifecycle !== "open" || m.control === "owner") {
        return [];
      }
      const filters = [
        ...(m.watch?.triggers ?? []),
        ...(isDirect(m.id) ? m.people.map((person) => ({ person })) : []),
      ].map((f) => ({ from_me: false, ...f }));
      return filters.length > 0 ? [[s.id, filters] as const] : [];
    })
  );
}

/** Sent draft ids (`eventIdsOf`, including multi-part `moreEventIds`) keyed by each open assignment that already hears `decision.answered` for that card, so its own draft send never double-wakes it. */
function sentByAssignmentOf(
  db: Desk["db"],
  assignments: { id: string; opened_at: string }[]
) {
  const sent = new Set<string>();
  const openIds = new Set(assignments.map((a) => a.id));
  const oldestOpenedAt = assignments.reduce(
    (min, a) => (a.opened_at < min ? a.opened_at : min),
    assignments[0]?.opened_at ?? ""
  );
  const all = agentQuestionsNow();
  for (const d of all) {
    // A half-sent draft's line keeps the ids of the parts that went too.
    if (!d.send?.eventId || d.send.at < oldestOpenedAt) {
      continue;
    }
    const ids = eventIdsOf(d.send);
    for (const c of decisionsHearingOf(d, all)) {
      const assignment = assignmentOfDecision(db, c);
      if (assignment && openIds.has(assignment)) {
        for (const id of ids) {
          sent.add(`${assignment}\0${id}`);
        }
      }
    }
  }
  return sent;
}

/**
 * Reads the new messages once and queues each for one open assignment of each agent waiting for it (`wakeFiltersOf`)
 * (`message.received`, `routeOf`), in the transaction that saves the cursor: delivered at least once, never twice. With
 * none open, nothing is read, and the next read starts at that time. Whether it has caught up (no message left unread):
 * only then does `pollMatterWakes` route matter wakes.
 */
export async function pollMessages(desk: Desk, readPeopleNow: ReadPeople) {
  const { db, sources } = desk;
  const assignments = openAssignments(db);
  if (assignments.length === 0) {
    saveCursor(db, MESSAGE_RECEIVED, null);
    return true;
  }
  const people = await readPeopleNow();
  const extra = readMatterWakeFilters(db, assignments);
  const matchers = assignments.flatMap((a) =>
    wakeFiltersOf(a, extra).flatMap((f) => {
      const isMatch = matcherOf(f, people);
      return isMatch ? [{ id: a.id, isMatch, since: a.opened_at }] : [];
    })
  );
  const read = await readMessageEvents(
    readCursor(db, MESSAGE_RECEIVED),
    MAX_PAGE,
    people,
    (m, e) => {
      const ids = new Set(
        matchers
          .filter(
            (x) =>
              isOnOrAfter(m, x.since) &&
              x.isMatch(messageMatchableOf(m, e, people))
          )
          .map((x) => x.id)
      );
      return ids.size ? { fromMe: e.fromMe, ids, m, sendId: e.sendId } : null;
    },
    sources
  );
  const ownSent = read.items.some((x) => x.fromMe)
    ? sentByAssignmentOf(db, assignments)
    : new Set<string>();
  const sendIdByMessage = new Map(
    read.items.flatMap((x) => (x.sendId ? [[x.m.id, x.sendId]] : []))
  );
  // ponytail: Apple Mail (`mail.ts`) has no Gmail API id (`sendId`), so a card sent via Gmail read back through Mail alone is not deduped by id.
  const isOwnSend = (assignment: string, mId: string) => {
    const sendId = sendIdByMessage.get(mId);
    return (
      ownSent.has(`${assignment}\0${mId}`) ||
      (sendId !== undefined && ownSent.has(`${assignment}\0${sendId}`))
    );
  };
  const wakes = routeOf(
    read.items
      .flatMap(({ ids, m }) =>
        [...ids].map((assignment) => ({
          assignment,
          eventId: m.id,
          payload: m as unknown,
        }))
      )
      .filter((w) => !isOwnSend(w.assignment, w.eventId)),
    holdersOf(db, assignments)
  );
  db.transaction(() => {
    queue(db, MESSAGE_RECEIVED, wakes);
    saveCursor(db, MESSAGE_RECEIVED, read.cursor);
  })();
  return !read.hasMore;
}

/**
 * Queues `call.ended` for each open assignment whose wait wants a call that ended in the last seven days
 * (`readEndedCalls`), once the voice server holds the call's words (`recordingsOf`): the chat, the span, who was on it and where
 * its turns are, never a word. A call with no turn inside queues nothing until the store has moved past it, then goes
 * out with no recordings (the pendant was off), and again if a recording of it lands before its end is seven days old; the queue keeps it once per agent and call (`queue`), so no cursor is kept. `at` is the time the polls look back from, passed
 * so a replay can set the evening.
 */
export async function pollCalls(
  desk: Desk,
  readPeopleNow: ReadPeople,
  at = clock().getTime(),
  watchDir = WATCH
) {
  const { db } = desk;
  const assignments = openAssignments(db);
  if (assignments.length === 0 || !canHearCalls(watchDir)) {
    return;
  }
  const people = await readPeopleNow();
  // A call already handed with its words is never handed again unrecorded (its recording withdrawn for a re-send).
  const isHandedTo = db.query<{ n: number }, [string, string]>(
    "select 1 as n from event e join assignment s on s.id = e.assignment_id where e.event_id = ?1 and s.agent_id = (select agent_id from assignment where id = ?2)"
  );
  const wakes = agentWakesOf(
    db,
    assignments,
    people,
    readEndedCalls(people, desk.sources, at, watchDir).map((call) => ({
      at: call.until,
      eventId: `${call.id}.ended`,
      matchable: callMatchableOf(call),
      payload: call,
    })),
    callFilterOf,
    readMatterWakeFilters(db, assignments)
  ).filter((w) => !isHandedTo.get(w.eventId, w.assignment));
  try {
    const heard = new Map(
      (
        await heardCallsOf(
          [...new Map(wakes.map((w) => [w.payload.id, w.payload])).values()],
          watchDir
        )
      ).map((c) => [c.id, c])
    );
    db.transaction(() =>
      queue(
        db,
        CALL_ENDED,
        wakes.flatMap(({ assignment, payload }) => {
          const call = heard.get(payload.id);
          return call
            ? [{ assignment, eventId: endedCallEventIdOf(call), payload: call }]
            : [];
        })
      )
    )();
  } catch (error) {
    log("desk.runtime", { ...errorOf(error), ok: false, what: "calls" });
  }
}

/** Each event channel's last read, and since when it has failed and why, in this process (never stored). */
const channelReads = new WeakMap<
  Desk["db"],
  Map<string, { at: number; failedSince?: string; why?: string }>
>();
function channelReadsIn(db: Desk["db"]) {
  const reads = channelReads.get(db) ?? new Map();
  channelReads.set(db, reads);
  return reads;
}

/**
 * Reads each event channel some open assignment's wait names, when its beat is due, and queues its events for every
 * assignment whose wait wants one (`agentWakesOf`: once per assignment and event, the queue the dedupe). A channel no wait names is never
 * read; one that is off (its `block`) is not read, and one that is off or fails queues nothing, stalls nothing, and is said
 * in the next wakes (`unreadLinesOf`).
 */
export async function pollChannels(desk: Desk, readPeopleNow: ReadPeople) {
  const { db } = desk;
  const assignments = openAssignments(db);
  const extra = readMatterWakeFilters(db, assignments);
  const filters = assignments.flatMap((s) => wakeFiltersOf(s, extra));
  const reads = channelReadsIn(db);
  const t = clock().getTime();
  for (const c of desk.channels ?? EVENT_CHANNELS) {
    const last = reads.get(c.name);
    const naming = filters.filter((f) => f.channels?.includes(c.name));
    if (naming.length === 0) {
      continue;
    }
    if (last && t - last.at < c.beat) {
      continue;
    }
    const failed = (why: string) =>
      reads.set(c.name, {
        at: t,
        failedSince: last?.failedSince ?? iso(t),
        why,
      });
    const blocked = c.block();
    if (blocked) {
      failed(blocked);
      continue;
    }
    // biome-ignore lint/performance/noAwaitInLoops: one channel at a time, each read bounded by its own timeout
    const people = await readPeopleNow();
    try {
      const events = await c.read(t, naming, people);
      reads.set(c.name, { at: t });
      const wakes = agentWakesOf(
        db,
        assignments,
        people,
        events,
        undefined,
        extra
      );
      queue(db, c.event, wakes);
    } catch (error) {
      const why = errorOf(error);
      failed(why.error);
      log("desk.runtime", { ...why, ok: false, what: c.name });
    }
  }
}

/** The lines a wake of assignment `s` carries for each channel its wait names that cannot be read now: since when, and why. */
export const unreadLinesOf = (
  db: Desk["db"],
  s: Pick<AssignmentRow, "wait_events">
) => {
  const reads = channelReadsIn(db);
  return [...new Set(filtersOf(s).flatMap((f) => f.channels ?? []))].flatMap(
    (name) => {
      const r = reads.get(name);
      return r?.failedSince
        ? [`${name} could not be read since ${r.failedSince}: ${r.why}`]
        : [];
    }
  );
};
