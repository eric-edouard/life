import { z } from "zod";
import { clock, DAY, iso, MIN } from "../core/clock";
import {
  type AssignmentRow,
  assignmentOfCard,
  type EventRow,
  filtersOf,
  openTurn,
  type TurnRow,
} from "../host/desk-read";
import {
  ASK_SPOKEN,
  DECISION_ANSWERED,
  DECISION_EVENTS,
  DECISION_REVISION_ASKED,
  DRAFT_CONTESTED,
  DRAFT_KEPT,
  MATTER_HANDED_BACK,
  REPLY_REACTED,
  T3_THREAD_CHANGED,
} from "../host/events";
import { decisionsNow } from "../memory/decisions";
import { AgentWait } from "../records/registered-agent";
import { MAIN_QUESTION } from "./agent-questions";
import type { Desk } from "./desk-store";

// The wait contract's rules (docs: the desk spec, section 6), pure: rows and the time in, a decision out. The clock
// (`desk-clock.ts`) and the agent's actions (`agent-actions.ts`) apply them.

/** An agent wait ends 5 minutes to 7 days ahead. */
const WAIT_FROM = 5 * MIN;
const WAIT_TO = 7 * DAY;
/** The default wait, when a turn ends with neither `set_wait` nor `finish`. */
const DEFAULT_WAIT = DAY;
/** An event other than his answer wakes an agent once this has passed since its last turn. */
const EVENT_GAP = 10 * MIN;
/**
 * An event wakes an agent once its queue has been quiet this long (at most `EVENT_GAP` after the first), so a burst of
 * messages, or his own reply in the chat, is in before the agent drafts.
 */
export const EVENTS_SETTLE = 5 * MIN;
/** A failed turn is tried again after each of these, then the default wait stands. */
export const RETRIES = [5 * MIN, 10 * MIN, 20 * MIN];
/** An event is handed to this many turns that began and did not consume it (once, then again 3 times at most), then dropped. */
export const MAX_HANDED = RETRIES.length + 1;
/** At most this many turns start in one tick, his answers first, then the oldest deadline. */
export const STARTS_PER_TICK = 3;

const at = (t: string) => new Date(t).getTime();

/** A wait an agent asks for, or why it is refused (its shape, or `until` outside 5 minutes to 7 days from `now`). */
export function waitOf(input: unknown, now: number) {
  const parsed = AgentWait.safeParse(input);
  if (!parsed.success) {
    return { error: z.prettifyError(parsed.error) };
  }
  const ahead = at(parsed.data.until) - now;
  return ahead < WAIT_FROM || ahead > WAIT_TO
    ? { error: "until must be 5 minutes to 7 days ahead" }
    : { wait: parsed.data };
}

/** A queued event as an agent reads it: its name and its facts. */
export const eventLineOf = (e: Pick<EventRow, "name" | "payload">) =>
  `${e.name} ${e.payload}`;

/** An assignment's default wait: its old filters, 24 hours, flagged. */
export const defaultWaitOf = (
  s: Pick<AssignmentRow, "wait_events">,
  now: number
): AgentWait => ({
  events: filtersOf(s),
  reason: "default wait: the last turn ended with neither set_wait nor finish",
  until: iso(now + DEFAULT_WAIT),
});

/** How many of an assignment's desk turns failed in a row, last first: a failed turn and the retries after it (a new cause starts a new run). */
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

/** How long a launched run may take to begin (its model's first answer) before the desk stops it: a hung door or CLI. */
export const BEGIN_WITHIN_MS = 5 * MIN;

/** Whether desk turn `t` has gone `BEGIN_WITHIN_MS` since it was launched without beginning (its model never answered). */
export const isBeginLate = (t: TurnRow, now: number) =>
  !(t.begun_at || t.ended_at) && now - at(t.started_at) > BEGIN_WITHIN_MS;

const AT_ONCE = [
  ...DECISION_EVENTS,
  DRAFT_CONTESTED,
  DRAFT_KEPT,
  ASK_SPOKEN,
  MAIN_QUESTION,
  MATTER_HANDED_BACK,
  REPLY_REACTED,
  T3_THREAD_CHANGED,
];

/** His words to an agent: told (`tell_agent`), asked (the main session's question) or reacted to (its late reply). */
export const HIS_WORDS = [ASK_SPOKEN, MAIN_QUESTION, REPLY_REACTED];

/** What still wakes an agent on a matter he holds: his own words or answer, never an arrival, a lapse or its deadline. */
const HIS_OWN = [DECISION_ANSWERED, DECISION_REVISION_ASKED, ...HIS_WORDS];

/**
 * Whether assignment `s` holds his words (`HIS_WORDS`) its worker has not ended a turn on: an event neither consumed
 * nor dropped (handed to its open turn or not), or work the main session handed it since its last ended turn began. A tick's
 * close waits for them (`closeAssignment`): his words are never closed away unread. His answer to a card is not
 * waited for: a close is what it may ask. With `turn`, the open turn's own refusal (`refuseWhileHisWordsUnread`): only
 * words never handed to a turn, or handed on since `turn` began, count, so a turn woken by his words may still finish.
 */
export const isHoldingHisWords = (
  db: Desk["db"],
  s: { id: string },
  turn?: { started_at: string }
) =>
  !!db
    .query(
      `select 1 from event where assignment_id = ?1 and name in (${HIS_WORDS.map((_, i) => `?${i + 3}`).join(", ")}) and consumed_at is null and dropped_at is null and (?2 is null or handed = 0)
       union all select 1 from handed_work where assignment_id = ?1 and handed_at > coalesce(?2, (select max(started_at) from turn where assignment_id = ?1 and ended_at is not null), '')`
    )
    .get(s.id, turn?.started_at ?? null, ...HIS_WORDS);

/** The events that may wake an agent on a matter: all, or on one he holds (`ownerHoldsSince`) his own alone (`HIS_OWN`); the rest stay queued until his hand-back. Pure. */
export const wakingEventsOf = <E extends Pick<EventRow, "name">>(
  events: E[],
  isOwnerHolding: boolean
): E[] =>
  isOwnerHolding ? events.filter((e) => HIS_OWN.includes(e.name)) : events;

/**
 * When an assignment's next turn is due and why, from its own turns and events, or null while its turn runs: a failed
 * turn's retry; else the soonest of his answer (at once, or, its retries spent, the last retry's gap after the last
 * failure), another event (5 minutes after the newest, at most 10 after the first, and 10 after its last turn) and its
 * deadline. Whether its agent's session runs another turn is the clock's to check.
 */
export function nextWakeOf(
  s: Pick<AssignmentRow, "opened_at" | "wait_until">,
  turns: TurnRow[],
  events: EventRow[]
) {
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
  const answer = events.find((e) => AT_ONCE.includes(e.name));
  if (answer) {
    // Its retries spent (turns that never began drop nothing), his answer is tried again at the last retry's gap, never at once.
    const spent =
      last?.ended_at && failures > RETRIES.length
        ? at(last.ended_at) + (RETRIES.at(-1) ?? 0)
        : 0;
    return {
      at: Math.max(at(answer.received_at), spent),
      cause: answer.name === MAIN_QUESTION ? MAIN_QUESTION : "answer",
    };
  }
  const deadline = { at: at(s.wait_until ?? s.opened_at), cause: "deadline" };
  const [first] = events;
  if (!first) {
    return deadline;
  }
  const newest = Math.max(...events.map((e) => at(e.received_at)));
  const event = {
    at: Math.max(
      Math.min(newest + EVENTS_SETTLE, at(first.received_at) + EVENT_GAP),
      last?.ended_at ? at(last.ended_at) + EVENT_GAP : 0
    ),
    cause: "event",
  };
  return event.at < deadline.at ? event : deadline;
}

/**
 * Refuses an act of a desk turn on assignment `s` while his words wait unread (`isHoldingHisWords` since the turn
 * began: told, asked or reacted to), or his hand edit of one of its cards came since the turn began (`edit:hand`): the
 * worker reads his latest words and text before it proposes or finishes. His words steered into the turn
 * (`steered_word`) refuse the acts of its next step. His own session on the Mac (no desk turn) is
 * never refused. Its next turn reads them.
 */
export function refuseWhileHisWordsUnread({ db }: Desk, s: AssignmentRow) {
  const turn = openTurn(db, s.agent_id);
  if (turn?.assignment_id !== s.id) {
    return;
  }
  const unread =
    isHoldingHisWords(db, s, turn) ||
    decisionsNow().some(
      (d) =>
        d.changed?.includes("edit:hand") &&
        (d.delivered?.at ?? d.at) > turn.started_at &&
        assignmentOfCard(db, d) === s.id
    );
  if (unread) {
    throw new Error(
      "Not done: he said more since this turn began. End this turn with `set_wait`: his words wake your next one at once."
    );
  }
  // His words steered into this turn: refused once, which applies them, and so is every act of that same model step (its
  // parallel calls); the next step's passes. Words steered in meanwhile wait for the step after.
  const steps = turnStepsIn(db).get(turn.id) ?? {};
  const nowMs = clock().getTime();
  const step = steps.step?.();
  const { refusal } = steps;
  const isSameStep =
    refusal !== undefined &&
    (refusal.step !== undefined && step !== undefined
      ? refusal.step === step
      : nowMs - refusal.at < ONE_STEP_MS);
  if (
    isSameStep ||
    db.run("delete from steered_word where turn_id = ?", [turn.id]).changes > 0
  ) {
    if (!isSameStep) {
      turnStepsIn(db).set(turn.id, { ...steps, refusal: { at: nowMs, step } });
    }
    throw new Error(
      "Not done: he spoke while you worked. Read what came in and take it up before you finish or ask."
    );
  }
}

/**
 * How long the acts after a steered-word refusal count as the same step when its runtime names no step (`Run.step`:
 * Codex, or a turn this process doesn't watch): a model's next step comes only after the refusal's tool result has gone
 * back to it, a model call away.
 */
const ONE_STEP_MS = 2000;

/** Each open turn's run's step (`Run.step`) and its last steered-word refusal, in this process (a restart cuts the turn anyway). */
interface TurnSteps {
  refusal?: { at: number; step?: string };
  step?: () => string | undefined;
}
const turnStepsByDb = new WeakMap<Desk["db"], Map<number, TurnSteps>>();
function turnStepsIn(db: Desk["db"]) {
  const steps = turnStepsByDb.get(db) ?? new Map<number, TurnSteps>();
  turnStepsByDb.set(db, steps);
  return steps;
}

/** Follows the steps of turn `turn`'s run (`watchTurnRun`): a reminder's run keeps the turn's last refusal. */
export const watchTurnSteps = (
  db: Desk["db"],
  turn: number,
  step: (() => string | undefined) | undefined
) => turnStepsIn(db).set(turn, { ...turnStepsIn(db).get(turn), step });

/** Forgets turn `turn`'s steps when it closes. */
export const forgetTurnSteps = (db: Desk["db"], turn: number) =>
  turnStepsIn(db).delete(turn);
