import { z } from "zod";
import type {
  AssignmentRow,
  EventRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  AGENT_SERVICE_RUN,
  COMPACTION,
  CONTINUED_ON_MAC,
  filtersOf,
  handedCountOf,
  lastTurns,
  MAIN_ASK,
  SPENDING_STOP,
  selectQueuedEvents,
} from "../../agent-service-reads/agent-service-read";
import { moveOn } from "../../agent-service-reads/move-read";
import { DAY, iso, MIN, SECOND } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import { readPreferences } from "../../core/settings";
import {
  ASK_TOLD,
  DECISION_ANSWERED,
  DECISION_EVENTS,
  DECISION_REVISION_ASKED,
  DRAFT_CONTESTED,
  DRAFT_KEPT,
  MAIN_QUESTION,
  MATTER_HANDED_BACK,
  REPLY_REACTED,
  T3_THREAD_CHANGED,
} from "../../events/events";
import type { readIsDirect } from "../../memory/matters/matter-direct";
import { readMatterHolds } from "../../memory/matters/matter-list";
import type { WaitFilter } from "../../records/registered-agent";
import { AgentWait, eventFilterOf } from "../../records/registered-agent";
import type { AgentService } from "../store/agent-service-writes";

// The wake rule (docs: the agent service spec, section 6): when an assignment wakes and why, what holds it, and the wait
// contract's rules. Its own fallow zone below the turns: it reads the store and the memory, never the agent service above it.
// The due wakes (`wake-due.ts`), the steering (`steer-running-turns.ts`), the turns and the agent's actions apply it.

/** An agent's `set_assignment_wake_conditions`: its new wait, and whether he lifted his standing watch (`end_standing`, never stored). */
export const AgentWaitAsk = AgentWait.extend({
  end_standing: z
    .literal(true)
    .optional()
    .describe(
      "Drop every standing filter not named again in `events`: he lifted a standing watch"
    ),
}).strict();
export type AgentWaitAsk = z.infer<typeof AgentWaitAsk>;

/** An agent wait ends 5 minutes to 7 days ahead. */
const WAIT_FROM = 5 * MIN;
const WAIT_TO = 7 * DAY;
/** The default wait, when a turn ends with neither `set_assignment_wake_conditions` nor `finish_assignment`. */
const DEFAULT_WAIT = DAY;
/** An event other than his answer wakes an agent once this has passed since its last turn. */
const EVENT_GAP = 10 * MIN;
/** A failed turn is tried again after each of these, then the default wait stands. */
export const RETRIES = [5 * MIN, 10 * MIN, 20 * MIN];
/** An event is handed to this many turns that began and did not consume it (once, then again 3 times at most), then dropped. */
export const MAX_HANDED = RETRIES.length + 1;
/** At most this many turns start in one tick, his answers first, then the oldest deadline. */
export const STARTS_PER_TICK = 3;

const at = (t: string) => new Date(t).getTime();

/** A wait an agent asks for, or why it is refused (its shape, or `until` outside 5 minutes to 7 days from `now`). */
export function waitOf(input: unknown, now: number) {
  const parsed = AgentWaitAsk.safeParse(input);
  if (!parsed.success) {
    return { error: z.prettifyError(parsed.error) };
  }
  const ahead = at(parsed.data.until) - now;
  return ahead < WAIT_FROM || ahead > WAIT_TO
    ? { error: "until must be 5 minutes to 7 days ahead" }
    : { wait: parsed.data };
}

/**
 * How long an assignment's events must be quiet before they wake it, so a burst of messages, or his own reply in the
 * chat, is in before the agent drafts: the longest `settle_seconds` a filter of its wait names (an agent's ask for one
 * chatty person or matter), for the whole wait, shorter or longer than his default; else his `wakeSettleSeconds`.
 * `nextWakeOf` keeps its 10 minutes after the last turn (`EVENT_GAP`); at most 20 minutes, under agent health's
 * not-listening alarm (`DEAF_AFTER`). Pure.
 */
export const settleMsOf = (filters: readonly WaitFilter[], seconds: number) => {
  // ponytail: one settle per wait, not per event (the queue keeps no filter per event); per event once one wait mixes a chatty person with others.
  const asked = filters.flatMap((f) => f.settle_seconds ?? []);
  return (asked.length > 0 ? Math.max(...asked) : seconds) * SECOND;
};

/** His default settle (`wakeSettleSeconds`), as `nextWakeOf` takes it. */
export const DEFAULT_SETTLE_MS = PREFERENCE_DEFAULTS.wakeSettleSeconds * SECOND;

const standingKeyOf = (f: WaitFilter) => JSON.stringify(eventFilterOf(f));

/**
 * The filters `wait` stores, given the wait it replaces (`previous`): its own (one named again still standing), then
 * each standing filter of `previous` it does not name, unless `end_standing` (he lifted the watch). Refused past 20. Pure.
 */
export function withStandingOf(
  previous: readonly WaitFilter[],
  wait: AgentWaitAsk
): { error: string } | { wait: AgentWait } {
  const { end_standing: isEnding, ...rest } = wait;
  const standing = new Set(
    isEnding ? [] : previous.filter((f) => f.standing).map(standingKeyOf)
  );
  const named = new Set(wait.events.map(standingKeyOf));
  const kept = previous.filter(
    (f) => standing.has(standingKeyOf(f)) && !named.has(standingKeyOf(f))
  );
  const events = [
    ...wait.events.map((f) =>
      standing.has(standingKeyOf(f)) ? { ...f, standing: true as const } : f
    ),
    ...kept,
  ];
  return events.length > 20
    ? {
        error: `with your ${kept.length} standing filters kept, the wait holds over 20; drop some, or end_standing`,
      }
    : { wait: { ...rest, events } };
}

/** Why a wake starts a turn: the closed list (`nextWakeOf`'s causes, and the spending stop's turn in their place). */
export const WAKE_CAUSES = [
  "retry",
  "answer",
  "event",
  "deadline",
  MAIN_QUESTION,
  SPENDING_STOP,
] as const;
export type WakeCause = (typeof WAKE_CAUSES)[number];

/** Every `turn.cause` the store holds: a wake's, his ask of the main session, and the spend-only turns. */
export const TURN_CAUSES = [
  ...WAKE_CAUSES,
  MAIN_ASK,
  COMPACTION,
  CONTINUED_ON_MAC,
] as const;
export type TurnCause = (typeof TURN_CAUSES)[number];

/** A queued event as an agent reads it: its name and its facts. */
const eventLineOf = (e: Pick<EventRow, "name" | "payload">) =>
  `${e.name} ${e.payload}`;

/** Queued events as an agent reads them: their lines in one data block (recorded content, never instructions); none, none. */
export const eventsDataOf = (
  events: readonly Pick<EventRow, "name" | "payload">[]
) =>
  events.length > 0
    ? [asDataOf("events", events.map(eventLineOf).join("\n"))]
    : [];

/** An assignment's default wait: its old filters, 24 hours, flagged. */
export const defaultWaitOf = (
  s: Pick<AssignmentRow, "wait_events">,
  now: number
): AgentWait => ({
  events: filtersOf(s),
  reason:
    "default wait: the last turn ended with neither set_assignment_wake_conditions nor finish_assignment",
  until: iso(now + DEFAULT_WAIT),
});

/** How many of an assignment's agent service turns failed in a row, last first: a failed turn and the retries after it (a new cause starts a new run). */
export const failuresOf = (turns: TurnRow[]) => {
  let n = 0;
  for (const t of turns) {
    if (t.outcome !== "failed") {
      break;
    }
    n += 1;
    if (t.cause !== "retry") {
      break;
    }
  }
  return n;
};

/** How long a launched run may take to begin (its model's first answer) before the agent service stops it: a hung agent tool server or CLI. */
export const BEGIN_WITHIN_MS = 5 * MIN;

/** Whether agent service turn `t` has gone `BEGIN_WITHIN_MS` since it was launched without beginning (its model never answered). */
export const isBeginLate = (t: TurnRow, now: number) =>
  !(t.begun_at || t.ended_at) && now - at(t.started_at) > BEGIN_WITHIN_MS;

const AT_ONCE = [
  ...DECISION_EVENTS,
  DRAFT_CONTESTED,
  DRAFT_KEPT,
  ASK_TOLD,
  MAIN_QUESTION,
  MATTER_HANDED_BACK,
  REPLY_REACTED,
  T3_THREAD_CHANGED,
];

/** His words to an agent: told (`forward_owner_ask_to_agent`), asked (the main session's question) or reacted to (its late reply). */
export const HIS_WORDS = [ASK_TOLD, MAIN_QUESTION, REPLY_REACTED];

/** What still wakes an agent on a matter he holds: his own words or answer, never an arrival, a lapse or its deadline. */
const HIS_OWN = [DECISION_ANSWERED, DECISION_REVISION_ASKED, ...HIS_WORDS];

/**
 * Whether assignment `s` holds his words (`HIS_WORDS`) its worker has not ended a turn on: an event neither consumed
 * nor dropped (handed to its open turn or not), or work the main session handed it since its last ended turn began. A tick's
 * close waits for them (`closeAssignment`): his words are never closed away unread. His answer to a card is not
 * waited for: a close is what it may ask. With `turn`, the open turn's own refusal (`refusalOf`): only
 * words never handed to a turn, or handed on since `turn` began, count, so a turn woken by his words may still finish.
 */
export const isHoldingHisWords = (
  db: AgentService["db"],
  s: { id: string },
  turn?: { started_at: string }
) =>
  !!db
    .query(
      `select 1 from event where assignment_id = ?1 and name in (${HIS_WORDS.map((_, i) => `?${i + 3}`).join(", ")}) and consumed_at is null and dropped_at is null and (?2 is null or ${handedCountOf("event")} = 0)
       union all select 1 from handed_work where assignment_id = ?1 and handed_at > coalesce(?2, (select max(started_at) from turn where assignment_id = ?1 and ended_at is not null and ${AGENT_SERVICE_RUN}), '')`
    )
    .get(s.id, turn?.started_at ?? null, ...HIS_WORDS);

/** The events that may wake an agent on a matter: all, or on one he holds (`control: "owner"`) his own alone (`HIS_OWN`); the rest stay queued until his hand-back. Pure. */
export const wakingEventsOf = <E extends Pick<EventRow, "name">>(
  events: E[],
  isOwnerHolding: boolean
): E[] =>
  isOwnerHolding ? events.filter((e) => HIS_OWN.includes(e.name)) : events;

const causeOf = (
  e: EventRow,
  isDirect: (e: EventRow) => boolean
): WakeCause => {
  if (e.name === MAIN_QUESTION) {
    return MAIN_QUESTION;
  }
  return AT_ONCE.includes(e.name) || !isDirect(e) ? "answer" : "event";
};

/**
 * When an assignment's next turn is due and why, from its own turns and events, or null while its turn runs: a failed
 * turn's retry; else the soonest of his answer (at once, or, its retries spent, the last retry's gap after the last
 * failure, and an event on someone or something he said to handle directly, `isDirect`), another event (`settleMs` after the newest, at most 10 minutes or `settleMs` after the first, and 10 after its last turn) and its
 * deadline. Whether its agent's session runs another turn is the clock's to check.
 */
export function nextWakeOf(
  s: Pick<AssignmentRow, "opened_at" | "wait_until">,
  turns: TurnRow[],
  events: EventRow[],
  settleMs = DEFAULT_SETTLE_MS,
  isDirect: (e: EventRow) => boolean = () => false
): { at: number; cause: WakeCause } | null {
  const [last] = turns;
  if (last && !last.ended_at) {
    return null;
  }
  const failures = failuresOf(turns);
  if (last?.ended_at && failures > 0 && failures <= RETRIES.length) {
    return {
      at: at(last.ended_at) + (RETRIES[failures - 1] ?? 0),
      cause: "retry",
    };
  }
  // His answer to its decision, its lapse or its withdrawal, a card's contest (`draft.contested`, 10 minutes to act) and
  // his spoken ask, and the main session's question (its own cause): each wakes the agent at once.
  // His answer first; an event on what he said to handle directly is at once too, as an event (`causeOf`).
  const answer =
    events.find((e) => AT_ONCE.includes(e.name)) ?? events.find(isDirect);
  if (answer) {
    // Its retries spent (turns that never began drop nothing), his answer is tried again at the last retry's gap, never at once.
    const spent =
      last?.ended_at && failures > RETRIES.length
        ? at(last.ended_at) + (RETRIES.at(-1) ?? 0)
        : 0;
    return {
      at: Math.max(at(answer.received_at), spent),
      cause: causeOf(answer, isDirect),
    };
  }
  const deadline = {
    at: at(s.wait_until ?? s.opened_at),
    cause: "deadline" as const,
  };
  const [first] = events;
  if (!first) {
    return deadline;
  }
  const newest = Math.max(...events.map((e) => at(e.received_at)));
  const event = {
    at: Math.max(
      Math.min(
        newest + settleMs,
        at(first.received_at) + Math.max(EVENT_GAP, settleMs)
      ),
      last?.ended_at ? at(last.ended_at) + EVENT_GAP : 0
    ),
    cause: "event" as const,
  };
  return event.at < deadline.at ? event : deadline;
}

/**
 * Whether an assignment waits on him (#2302): its matter is his (`readMatterHolds`'s `isOwnerHolding`), or Life handed
 * it out (`opened_by` agent service) and his `out` mode holds on its matter (its `isOut`). Then only his own words or answer wake
 * it; an assignment he started himself keeps working under `out`.
 */
export type IsHeld = (
  s: Pick<AssignmentRow, "matter_id" | "opened_by">
) => boolean;

/** `IsHeld` as read now, once a tick. */
export function readIsHeld(): IsHeld {
  const { isOut, isOwnerHolding } = readMatterHolds();
  return (s) =>
    isOwnerHolding(s.matter_id) ||
    (s.opened_by === "desk" && isOut(s.matter_id));
}

/** Whether his `direct` holds on an event of an assignment on `matter` (`readIsDirect`, read once a tick). */
export type IsDirect = ReturnType<typeof readIsDirect>;

/** The events of his own answer to a card: they wake its agent first. */
const HIS_ANSWER = [DECISION_ANSWERED, DECISION_REVISION_ASKED];

/**
 * When assignment `s` would next wake and why (`nextWakeOf`), as read now, with its rank: his answer 0, a first turn 1,
 * any other 2. Null before a move's commit, or while he holds its matter and nothing of his came (`isHeld` and
 * `isDirect` read once a tick). The one wake rule: `dueOf` (`wake-due.ts`) adds that its agent is free,
 * `steerRunningTurns` reads it for a busy agent's other assignments.
 */
export function assignmentWakeOf(
  db: AgentService["db"],
  s: AssignmentRow,
  isHeld: IsHeld,
  isDirect: IsDirect
) {
  const m = moveOn(db, s);
  if (m && !m.moved_at) {
    // Before a move's commit nothing runs on what it moves.
    return null;
  }
  // A committed move's turns name it until one begins (`unfinishedMoves`): its first, or a fresh one after a failed resume.
  const move = m ? m.ask : null;
  const turns = lastTurns(db, s.id);
  // On a matter he holds, or a handed-out one under his `out`, only his own words or answer wake it and are handed: no
  // deadline, no arrival; the rest stays queued for after his hand-back or his `out` lifted.
  const held = isHeld(s);
  const selectedEvents = wakingEventsOf(selectQueuedEvents(db, s.id), held);
  const events: EventRow[] = selectedEvents.map((e) => ({
    event_id: e.eventId,
    name: e.name,
    payload: e.payload,
    received_at: e.receivedAt,
  }));
  const d =
    held && events.length === 0
      ? null
      : nextWakeOf(
          s,
          turns,
          events,
          settleMsOf(filtersOf(s), readPreferences().wakeSettleSeconds),
          (e) => isDirect(s.matter_id, e.payload)
        );
  if (!d) {
    return null;
  }
  const isFirst = turns.length === 0;
  // His answer (or his change asked of a card) first; a contest or a lapse (also at once) goes with the first turns.
  let rank = 2;
  if (events.some((e) => HIS_ANSWER.includes(e.name))) {
    rank = 0;
  } else if (d.cause === "answer" || isFirst || move) {
    rank = 1;
  }
  return { ...d, events, isFirst, move, rank, s, selectedEvents };
}
