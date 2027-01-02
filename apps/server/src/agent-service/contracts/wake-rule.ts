import type { Database } from "bun:sqlite";

import { z } from "zod";

import type {
  AssignmentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  AGENT_SERVICE_RUN,
  COMPACTION,
  filtersOf,
} from "../../agent-service-reads/agent-service-read";
import { moveOn } from "../../agent-service-reads/move-read";
import {
  nextRingOf,
  StoredWaitSchedule,
  WaitSchedule,
  WaitScheduleZone,
  zonedAt,
} from "../../agent-service-reads/reminder-schedule";
import type { IsHeld } from "../../agent-service-reads/requested-work";
import {
  hasCurrentWait,
  isClosedSubject,
  isPendingOwnerStart,
  requestedWakeOf,
  wakingEventsOf,
} from "../../agent-service-reads/requested-work";
import type { EventRow } from "../../agent-service-reads/turn-event-reads";
import {
  handedCountOf,
  HOST_UPDATED_CAUSE,
  lastTurns,
  MAIN_ASK,
  SPENDING_STOP,
} from "../../agent-service-reads/turn-event-reads";
import {
  HIS_WORDS,
  isHisCardAnswer,
  MATTER_WOKE_EVENT,
  wakePolicyOf,
} from "../../agent-service-reads/wake-policy";
import { DAY, iso, MIN, SECOND } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import { initiativeSince, ownerWorkSince } from "../../core/settings";
import { MAIN_QUESTION } from "../../events/events";
import type { readIsDirect } from "../../memory/matters/matter-direct";
import { zoneNow } from "../../memory/time/zone-store";
import type { WaitFilter } from "../../records/registered-agent";
import { AgentWait, eventFilterOf } from "../../records/registered-agent";

// The wake rule (docs: the agent service spec, section 6): when an assignment wakes and why, what holds it, and the wait
// contract's rules. Its own fallow zone below the turns: it reads the store and the memory, never the agent service above it.
// The due wakes (`wake-due.ts`), the steering (`steer-running-turns.ts`), the turns and the agent's actions apply it.

const optWaitText = (max: number) =>
  z.string().trim().min(1).max(max).optional();

/** An agent's `set_assignment_wake_conditions`: its new wait, optional independent Matter wait key/anchors/fallback reason, optional recurring wall-time `schedule`, and whether he lifted his standing watch (`end_standing`, never stored). */
export const AgentWaitAsk = AgentWait.extend({
  afterRef: optWaitText(400).describe(
    "The last message or event already read: only newer ones count toward this wait"
  ),
  cancel: z
    .literal(true)
    .optional()
    .describe(
      "End this wait (`waitId` or `stepId`; none: the default one), keeping the others"
    ),
  effectiveAt: z.iso
    .datetime()
    .optional()
    .describe("Count events from this time instead of from now (ISO)"),
  end_schedule: z
    .literal(true)
    .optional()
    .describe("Stop this assignment's recurring wall-time schedule"),
  end_standing: z
    .literal(true)
    .optional()
    .describe(
      "Drop every standing filter not named again in `events`: {{owner}} lifted a standing watch"
    ),
  expectedRevision: z
    .int()
    .min(1)
    .optional()
    .describe(
      "Refuse the change if the Matter's watch changed since you read this revision"
    ),
  fallbackReason: optWaitText(200).describe(
    "Why `until` wakes you if nothing matches first, shown on the Matter"
  ),
  results: z
    .array(z.string().min(1).max(200))
    .max(10)
    .optional()
    .describe(
      "Assignments whose result you wait for, of work that reports to you"
    ),
  schedule: WaitSchedule.optional().describe(
    "Recurring wall-time schedule (e.g. `{ at: '2026-12-26T07:00', every: { n: 1, unit: 'day' } }`) that computes `until` automatically and carries across turns until `end_schedule: true`"
  ),
  stepId: optWaitText(120).describe(
    "The Matter step (`mev_…`) this wait is for: its own wait beside the Matter's others"
  ),
  until: z.iso
    .datetime()
    .optional()
    .describe(
      "Wake deadline (ISO, up to 365 days ahead); omit when `schedule` is set or already active, or on `cancel: true`"
    ),
  waitId: optWaitText(120).describe(
    "Your name for one of several independent waits: setting or cancelling it leaves the others (default: `stepId`, else the Matter's one wait)"
  ),
  zone: WaitScheduleZone.optional().describe(
    "IANA time zone for `schedule` (omit to follow the owner's current zone)"
  ),
}).strict();
export type AgentWaitAsk = z.infer<typeof AgentWaitAsk>;
export type ResolvedAgentWaitAsk = Omit<AgentWaitAsk, "until"> & {
  until: string;
};
export type ScheduleAction = "clear" | "keep" | { set: StoredWaitSchedule };

/** An agent wait ends any time up to 365 days ahead (the owner's decision of 19 Dec 2026: no floor). */
export const WAIT_TO = 365 * DAY;
/** The default wait, when a turn ends with neither `set_assignment_wake_conditions` nor `finish_assignment`. */
const DEFAULT_WAIT = DAY;
/** An event other than his answer wakes an agent once this has passed since its last turn, and a burst of events waits this long at most. */
const EVENT_GAP_MS = 10 * MIN;
/** A failed turn is tried again after each of these, then the default wait stands. */
export const RETRIES = [5 * MIN, 10 * MIN, 20 * MIN];
/** An event is handed to this many turns that began and did not consume it (once, then again 3 times at most), then dropped. */
export const MAX_HANDED = RETRIES.length + 1;
/** At most this many turns start in one tick, his answers first, then the oldest deadline. */
export const STARTS_PER_TICK = 3;

const at = (t: string) => new Date(t).getTime();

/** A wait an agent asks for (resolving any recurring wall-time `schedule` into a concrete `until`), or why it is refused. */
export function waitOf(
  input: unknown,
  now: number,
  storedSchedule?: StoredWaitSchedule
):
  | { error: string }
  | { scheduleAction: ScheduleAction; wait: ResolvedAgentWaitAsk } {
  const parsed = AgentWaitAsk.safeParse(input);
  if (!parsed.success) {
    return { error: z.prettifyError(parsed.error) };
  }
  const d = parsed.data;
  if (d.cancel) {
    const isDefault = d.waitId === undefined && d.stepId === undefined;
    return {
      scheduleAction: isDefault ? "clear" : "keep",
      wait: { ...d, until: d.until ?? iso(now + DEFAULT_WAIT) },
    };
  }
  if (d.until !== undefined && d.schedule !== undefined) {
    return { error: "pass `until` or `schedule`, not both" };
  }
  if (d.zone !== undefined && d.schedule === undefined) {
    return { error: "`zone` goes with `schedule`" };
  }
  const isSecondary = d.waitId !== undefined || d.stepId !== undefined;
  if (isSecondary && (d.schedule !== undefined || d.end_schedule === true)) {
    return {
      error:
        "`schedule` and `end_schedule` apply to the assignment's primary wait only",
    };
  }
  if (d.end_schedule && d.until === undefined) {
    return {
      error: "give `until` when ending a schedule (`end_schedule: true`)",
    };
  }
  const effectiveSchedule: StoredWaitSchedule | undefined = isSecondary
    ? undefined
    : d.schedule !== undefined
      ? {
          schedule: d.schedule,
          ...(d.zone !== undefined ? { zone: d.zone } : {}),
        }
      : d.end_schedule || d.until !== undefined
        ? undefined
        : storedSchedule;
  let until = d.until;
  if (effectiveSchedule !== undefined) {
    const resolvedZone =
      effectiveSchedule.zone ??
      zoneNow() ??
      Intl.DateTimeFormat().resolvedOptions().timeZone;
    const next = nextRingOf(
      effectiveSchedule.schedule,
      resolvedZone,
      zonedAt(new Date(now), resolvedZone)
    );
    if (next === undefined) {
      return { error: "schedule has no future occurrence" };
    }
    until = next.toInstant().toString();
  }
  if (until === undefined) {
    return { error: "give `until` or `schedule`" };
  }
  const ahead = at(until) - now;
  if (!(ahead > 0) || ahead > WAIT_TO) {
    return { error: "until must be in the future, at most 365 days ahead" };
  }
  const scheduleAction: ScheduleAction =
    d.schedule !== undefined && effectiveSchedule !== undefined
      ? { set: effectiveSchedule }
      : d.end_schedule
        ? "clear"
        : "keep";
  return { scheduleAction, wait: { ...d, until } };
}

/**
 * How long an assignment's events must be quiet before they wake it, so a burst of messages, or his own reply in the
 * chat, is in before the agent drafts: the longest `settle_seconds` a filter of its wait names (an agent's ask for one
 * chatty person or matter), for the whole wait, shorter or longer than the default; else `DEFAULT_SETTLE_MS`.
 * `nextWakeOf` adds its gap after the last turn (`turnGapOf`); at most 20 minutes, under agent health's
 * not-listening alarm (`DEAF_AFTER`). Pure.
 */
export const settleMsOf = (filters: readonly WaitFilter[]) => {
  // ponytail: one settle per wait, not per event (the queue keeps no filter per event); per event once one wait mixes a chatty person with others.
  const asked = filters.flatMap((f) => f.settle_seconds ?? []);
  return asked.length > 0 ? Math.max(...asked) * SECOND : DEFAULT_SETTLE_MS;
};

/** How long new events must be quiet before they wake an agent, unless its wait's filter asks another (`settle_seconds`). */
export const DEFAULT_SETTLE_MS = 60 * SECOND;

const standingKeyOf = (f: WaitFilter) => JSON.stringify(eventFilterOf(f));

/**
 * The filters `wait` stores, given the wait it replaces (`previous`): its own (one named again still standing), then
 * each standing filter of `previous` it does not name, unless `end_standing` (he lifted the watch). Refused past 20. Pure.
 */
export function withStandingOf(
  previous: readonly WaitFilter[],
  wait: ResolvedAgentWaitAsk
): { error: string } | { wait: AgentWait } {
  const {
    afterRef: _a,
    cancel: _c,
    effectiveAt: _ea,
    end_schedule: _es,
    end_standing: isEnding,
    expectedRevision: _er,
    fallbackReason: _fr,
    results: _r,
    schedule: _sc,
    stepId: _si,
    waitId: _wi,
    zone: _z,
    ...rest
  } = wait;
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

/** Every `turn.cause` the store holds: a wake's, his ask of the main session, post-update summaries, and the spend-only turns. */
export const TURN_CAUSES = [
  ...WAKE_CAUSES,
  MAIN_ASK,
  HOST_UPDATED_CAUSE,
  COMPACTION,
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
  (t.begun_at ?? "") === "" &&
  (t.ended_at ?? "") === "" &&
  now - at(t.started_at) > BEGIN_WITHIN_MS;

/**
 * Whether assignment `s` holds his words (`HIS_WORDS`) its worker has not ended a turn on: an event neither consumed
 * nor dropped (handed to its open turn or not), or work the main session handed it since its last ended turn began. A tick's
 * close waits for them (`closeAssignment`): his words are never closed away unread. His answer to a card is not
 * waited for: a close is what it may ask. With `turn`, the open turn's own refusal (`refusalOf`): only
 * words never handed to a turn, or handed on since `turn` began, count, so a turn woken by his words may still finish.
 */
export const isHoldingHisWords = (
  db: Database,
  s: AssignmentRow,
  turn?: { started_at: string }
) => {
  const since = ownerWorkSince();
  // Only words visible to this worker can hold its turn open. Rows held for a later period stay intact.
  const visible =
    since === undefined
      ? ""
      : JSON.stringify(requestedWakeOf(db, s).events.map((e) => e.rowid));
  return (
    db
      .query(
        `select 1 from event where assignment_id = ?1 and name in (${HIS_WORDS.map((_, i) => `?${i + 5}`).join(", ")}) and consumed_at is null and dropped_at is null
       and (?3 = '' or rowid in (select value from json_each(nullif(?3, '')))) and (?2 is null or ${handedCountOf("event")} = 0)
       union all select 1 from handed_work where assignment_id = ?1 and (?4 = '' or julianday(handed_at) >= julianday(?4)) and handed_at > coalesce(?2, (select max(started_at) from turn where assignment_id = ?1 and ended_at is not null and ${AGENT_SERVICE_RUN}), '')`
      )
      .get(
        s.id,
        turn?.started_at ?? null,
        visible,
        since ?? "",
        ...HIS_WORDS
      ) !== null
  );
};

const isMatterDeadlineEvent = (e: EventRow): boolean => {
  if (e.name !== MATTER_WOKE_EVENT) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(e.payload);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      "why" in parsed &&
      parsed.why === "until"
    );
  } catch {
    return false;
  }
};

const earliestDeadlineOf = (
  waitUntil: string | null,
  deadlineEvent: EventRow | undefined,
  activation?: string
): { at: number; cause: "deadline" } | null => {
  const sqlAt =
    waitUntil === null ||
    (activation !== undefined && at(waitUntil) < at(activation))
      ? undefined
      : at(waitUntil);
  const eventAt =
    deadlineEvent === undefined ? undefined : at(deadlineEvent.received_at);
  if (sqlAt === undefined && eventAt === undefined) {
    return null;
  }
  if (sqlAt === undefined) {
    return { at: eventAt ?? 0, cause: "deadline" };
  }
  if (eventAt === undefined) {
    return { at: sqlAt, cause: "deadline" };
  }
  return { at: Math.min(sqlAt, eventAt), cause: "deadline" };
};

/**
 * When an assignment's next turn is due and why, from its own turns and events, or null while its turn runs: a failed
 * turn's retry; else the soonest of his answer (at once, or, its retries spent, the last retry's gap after the last
 * failure), another event (`settleMs` after the newest, at most `EVENT_GAP_MS` or `settleMs` after the first, and
 * `turnGap` after its last turn unless an event matches `isDirect`) and its
 * deadline; its retries spent, none of these before the last retry's gap after the last failure. Whether its agent's
 * session runs another turn is the clock's to check.
 */
export function nextWakeOf(
  s: Pick<AssignmentRow, "opened_at" | "wait_until">,
  turns: TurnRow[],
  events: EventRow[],
  settleMs = DEFAULT_SETTLE_MS,
  isDirect: (e: EventRow) => boolean = () => false,
  activation?: string,
  turnGap = EVENT_GAP_MS
): { at: number; cause: WakeCause } | null {
  const [last] = turns;
  if (last && (last.ended_at ?? "") === "") {
    return null;
  }
  const failures = failuresOf(turns);
  if (
    typeof last?.ended_at === "string" &&
    last.ended_at !== "" &&
    failures > 0 &&
    failures <= RETRIES.length
  ) {
    return {
      at: at(last.ended_at) + (RETRIES[failures - 1] ?? 0),
      cause: "retry",
    };
  }
  // His answer to its request, its lapse or its withdrawal, a card's contest (`draft.contested`, 10 minutes to act) and
  // his spoken ask, and the main session's question (its own cause): each wakes the agent at once.
  // Its retries spent (turns that never began drop nothing, so his answer or a matter's deadline event stays queued),
  // nothing wakes it before the last retry's gap after the last failure, never at once.
  const spent =
    typeof last?.ended_at === "string" &&
    last.ended_at !== "" &&
    failures > RETRIES.length
      ? at(last.ended_at) + (RETRIES.at(-1) ?? 0)
      : 0;
  const floored = (w: { at: number; cause: WakeCause } | null) =>
    w === null ? null : { ...w, at: Math.max(w.at, spent) };
  const answer = events.find((e) => wakePolicyOf(e.name).isAtOnce);
  if (answer) {
    return {
      at: Math.max(at(answer.received_at), spent),
      cause: wakePolicyOf(answer.name).cause,
    };
  }
  const deadlineEvent = events.find(isMatterDeadlineEvent);
  const deadline = earliestDeadlineOf(s.wait_until, deadlineEvent, activation);
  const rest =
    deadlineEvent === undefined
      ? events
      : events.filter((e) => e !== deadlineEvent);
  const [first] = rest;
  if (first === undefined) {
    return floored(deadline);
  }
  const hasDirect = rest.some(isDirect);
  const newest = Math.max(...rest.map((e) => at(e.received_at)));
  const event = {
    at: Math.max(
      Math.min(
        newest + settleMs,
        at(first.received_at) + Math.max(EVENT_GAP_MS, settleMs)
      ),
      !hasDirect && typeof last?.ended_at === "string" && last.ended_at !== ""
        ? at(last.ended_at) + turnGap
        : 0
    ),
    cause: "event" as const,
  };
  return floored(
    deadline === null || event.at < deadline.at ? event : deadline
  );
}

/**
 * How long after its last turn `last` an event may wake `s`: `EVENT_GAP_MS`, except after a turn woken at once (`isAtOnce`, cause
 * `answer`) or by its deadline while its explicit wait is current (`hasCurrentWait`): then the first event wakes it once
 * settled, one extra event turn at most per such turn.
 * An event after an event's turn, or its retry, always waits the gap, whatever its settle (SECURITY.md, "Agents").
 */
const turnGapOf = (
  db: Database,
  s: AssignmentRow,
  last: TurnRow | undefined
): number =>
  (last?.cause === "answer" || last?.cause === "deadline") &&
  s.wait_is_default === 0 &&
  hasCurrentWait(db, s)
    ? 0
    : EVENT_GAP_MS;

/** Whether his `direct` holds on an event of an assignment on `matter` (`readIsDirect`, read once a tick). */
export type IsDirect = ReturnType<typeof readIsDirect>;

const wakeRank = (
  events: EventRow[],
  cause: WakeCause,
  isFirst: boolean,
  move: string | null
): 0 | 1 | 2 => {
  // His own answer to a card wakes its agent first.
  if (events.some(isHisCardAnswer)) {
    return 0;
  }
  return cause === "answer" || isFirst || move !== null ? 1 : 2;
};

// An explicit Start is stored as a deadline due at registration. Keep it until a turn begins.
const deadlineBoundaryOf = (
  db: Database,
  s: AssignmentRow,
  activation?: string
): string | undefined => {
  if (s.reminder_id !== null) {
    return undefined;
  }
  const since = ownerWorkSince();
  if (
    activation !== undefined &&
    since !== undefined &&
    s.wait_until !== null &&
    at(s.wait_until) < at(activation) &&
    isPendingOwnerStart(db, s, at(since))
  ) {
    return undefined;
  }
  return activation;
};

/**
 * When assignment `s` would next wake and why (`nextWakeOf`), as read now, with its rank: his answer 0, a first turn 1,
 * any other 2. Null before a move's commit, or while he holds its matter and nothing of his came (`isHeld` and
 * `isDirect` read once a tick). The one wake rule: `dueOf` (`wake-due.ts`) adds that its agent is free,
 * `steerRunningTurns` reads it for a busy agent's other assignments.
 */
export function assignmentWakeOf(
  db: Database,
  s: AssignmentRow,
  isHeld: IsHeld,
  isDirect: IsDirect
) {
  const m = moveOn(db, s);
  if (m && (m.moved_at ?? "") === "") {
    // Before a move's commit nothing runs on what it moves.
    return null;
  }
  // A committed move's turns name it until one begins (`unfinishedMoves`): its first, or a fresh one after a failed resume.
  const move = m ? m.ask : null;
  const since = ownerWorkSince();
  // Only an unfinished, committed matter handover is a new request. An agent's
  // runtime switch also marks work due, but never grants it a turn.
  const isHandedOver =
    m?.assignment_id === s.id &&
    m.to_agent === s.agent_id &&
    since !== undefined &&
    Date.parse(m.asked_at) >= Date.parse(since);
  const activation = initiativeSince();
  const start = activation ?? since;
  const turns = lastTurns(db, s.id).filter(
    (t) => start === undefined || Date.parse(t.started_at) >= Date.parse(start)
  );
  // On a matter he holds, or an automatic one under his `out`, only his own words or answer wake it and are handed: no
  // deadline, no arrival; the rest stays queued for after his hand-back or his `out` lifted.
  const held = isHeld(s);
  const requested = requestedWakeOf(db, s);
  const selectedEvents = wakingEventsOf(requested.events, held);
  const events: EventRow[] = selectedEvents.map((e) => ({
    event_id: e.eventId,
    name: e.name,
    payload: e.payload,
    received_at: e.receivedAt,
  }));
  const d =
    (held || !(requested.allowClock || isHandedOver)) && events.length === 0
      ? null
      : nextWakeOf(
          s,
          turns,
          events,
          settleMsOf(filtersOf(s)),
          (e) => isDirect(s.matter_id, e.payload),
          isHandedOver ? undefined : deadlineBoundaryOf(db, s, activation),
          turnGapOf(db, s, turns[0])
        );
  if (!d || isClosedSubject(s)) {
    return null;
  }
  const isFirst = turns.length === 0;
  const rank = wakeRank(events, d.cause, isFirst, move);
  return { ...d, events, isFirst, move, rank, s, selectedEvents };
}
