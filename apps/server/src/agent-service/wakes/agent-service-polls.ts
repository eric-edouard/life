import { isEventHandedToAssignment } from "../../agent-service-reads/agent-reads";
import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  filtersOf,
  openAssignments,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import { requestAssignmentsOf } from "../../agent-service-reads/owner-request-assignment-reads";
import { clock, iso } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  callFilterOf,
  callMatchableOf,
  canHearCalls,
  endedCallEventIdOf,
  readEndedCalls,
  readSettledCallsWithRecordings,
} from "../../events/ended-calls";
import { EVENT_CHANNELS, isOnOrAfter } from "../../events/event-channels";
import { matcherOf } from "../../events/event-match";
import {
  CALL_ENDED,
  MESSAGE_RECEIVED,
  messageMatchableOf,
  readMessageEvents,
} from "../../events/events";
import { ownerRequestsHearingOf } from "../../memory/owner-requests/draft-contest";
import { eventIdsOf } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import { MAX_PAGE } from "../../memory/store/page-cursor";
import { WATCH } from "../../sources/voice-server/voice-store";
import type { AgentService } from "../store/agent-service-writes";
import { queue, saveCursor } from "../store/agent-service-writes";
import type { ReadPeople } from "./event-queue";
import { agentWakesOf, holdersOf, routeOf } from "./event-queue";

// The agent service's polls (the agent service spec, section 7): what its agents wait for, read into their queues (`queue`): the
// messages, the calls that ended and the event channels a wait names. The tick (`agent-service-cycle.ts`) runs them in order.

/** `readPeople`, read at most once however often it is asked. */
export function readPeopleOnce(): ReadPeople {
  let read: Promise<People> | undefined;
  return () => {
    read ??= readPeople();
    return read;
  };
}

/** Sent draft ids (`eventIdsOf`, including multi-part `moreEventIds`) keyed by each open assignment that already hears `decision.answered` for that card, so its own draft send never double-wakes it. */
function sentByAssignmentOf(
  db: AgentService["db"],
  assignments: { id: string; opened_at: string }[],
  all: ReturnType<typeof agentQuestionsNow>
) {
  const sent = new Set<string>();
  const openIds = new Set(assignments.map((a) => a.id));
  const oldestOpenedAt = Math.min(
    ...assignments.map((a) => Date.parse(a.opened_at))
  );
  const sentCards = all.filter(
    (d) =>
      Boolean(d.send?.eventId) && Date.parse(d.send?.at ?? "") >= oldestOpenedAt
  );
  if (sentCards.length === 0) {
    return sent;
  }
  const hearings = sentCards.map((d) => ({
    hearing: ownerRequestsHearingOf(d, all),
    // biome-ignore lint/style/noNonNullAssertion: filtered by Boolean(d.send?.eventId) above
    ids: eventIdsOf(d.send!),
  }));
  const owners = requestAssignmentsOf(
    db,
    hearings.flatMap((h) => h.hearing)
  );
  for (const { hearing, ids } of hearings) {
    for (const c of hearing) {
      const assignment = owners.get(c.id);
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
 * Reads the new messages once and queues each for one open assignment of each agent whose wait hears it (`filtersOf`:
 * its wait's filters only; a leased matter's watch reaches its worker as a facts-only `matter.woke`, `pollMatterWakes`)
 * (`message.received`, `routeOf`), in the transaction that saves the cursor: delivered at least once, never twice. With
 * none open, nothing is read, and the next read starts at that time. Whether it has caught up (no message left unread):
 * only then does `pollMatterWakes` route matter wakes.
 */
export async function pollMessages(
  agentService: AgentService,
  readPeopleNow: ReadPeople
) {
  const { db, sources } = agentService;
  const assignments = openAssignments(db);
  if (assignments.length === 0) {
    saveCursor(db, MESSAGE_RECEIVED, null);
    return true;
  }
  const people = await readPeopleNow();
  const matchers = assignments.flatMap((a) =>
    filtersOf(a).flatMap((f) => {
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
    ? sentByAssignmentOf(db, assignments, agentQuestionsNow())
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
  agentService: AgentService,
  readPeopleNow: ReadPeople,
  at = clock().getTime(),
  watchDir = WATCH
) {
  const { db } = agentService;
  const assignments = openAssignments(db);
  if (assignments.length === 0 || !canHearCalls(watchDir)) {
    return;
  }
  const people = await readPeopleNow();
  // A call already handed with its words is never handed again unrecorded (its recording withdrawn for a re-send).
  const wakes = agentWakesOf(
    db,
    assignments,
    people,
    readEndedCalls(people, agentService.sources, at, watchDir).map((call) => ({
      at: call.until,
      eventId: `${call.id}.ended`,
      matchable: callMatchableOf(call),
      payload: call,
    })),
    callFilterOf
  ).filter((w) => !isEventHandedToAssignment(db, w.eventId, w.assignment));
  try {
    const heard = new Map(
      (
        await readSettledCallsWithRecordings(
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
  AgentService["db"],
  Map<string, { at: number; failedSince?: string; why?: string }>
>();
function channelReadsIn(db: AgentService["db"]) {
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
export async function pollChannels(
  agentService: AgentService,
  readPeopleNow: ReadPeople
) {
  const { db } = agentService;
  const assignments = openAssignments(db);
  const filters = assignments.flatMap((s) => filtersOf(s));
  const reads = channelReadsIn(db);
  const t = clock().getTime();
  for (const c of agentService.channels ?? EVENT_CHANNELS) {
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
      const wakes = agentWakesOf(db, assignments, people, events);
      queue(db, c.event, wakes);
    } catch (error) {
      const why = errorOf(error);
      failed(why.error);
      log("desk.runtime", { ...why, ok: false, what: c.name });
    }
  }
}

/** The lines a wake of assignment `s` carries for each channel its wait hears (`filtersOf`) that cannot be read now: since when, and why. */
export const unreadLinesOf = (
  db: AgentService["db"],
  s: Pick<AssignmentRow, "id" | "matter_id" | "wait_events">
) => {
  const reads = channelReadsIn(db);
  const filters = filtersOf(s);
  return [...new Set(filters.flatMap((f) => f.channels ?? []))].flatMap(
    (name) => {
      const r = reads.get(name);
      return r?.failedSince
        ? [
            `${name} could not be read since ${r.failedSince}:\n${asDataOf("read_error", r.why)}`,
          ]
        : [];
    }
  );
};
