import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { readPreferences } from "../../core/settings";
import {
  type AssignmentRow,
  agentOf,
  type EventRow,
  filtersOf,
  lastTurns,
  openAssignments,
  type TurnRow,
  turnOf,
} from "../../desk-store/desk-read";
import { moveOn } from "../../desk-store/move-read";
import {
  DECISION_ANSWERED,
  DECISION_REVISION_ASKED,
} from "../../events/events";
import { readIsDirect } from "../../memory/matters/matter-direct";
import { readIsOwnerHolding } from "../../memory/matters/matter-folds";
import { readIsOutMatter } from "../../memory/matters/matter-list";
import { isWokenOnlyByHisWords } from "../../records/registered-agent";
import { activeTurnOf, type SelectedEvent } from "../agent-turns/active-turns";
import { selectQueuedEvents } from "../agent-turns/run-agent-turn";
import { handEventsTo } from "../agent-turns/settle-agent-turn";
import {
  eventLineOf,
  nextWakeOf,
  settleMsOf,
  wakingEventsOf,
} from "../door/agent-wait";
import type { Desk } from "../store/desk-writes";

/**
 * Whether an assignment waits on him (#2302): its matter is his (`readIsOwnerHolding`), or Life handed it out
 * (`opened_by` desk) and his `out` mode holds on its matter (`readIsOutMatter`). Then only his own words or answer wake
 * it; an assignment he started himself keeps working under `out`.
 */
type IsHeld = (s: Pick<AssignmentRow, "matter_id" | "opened_by">) => boolean;

/** `IsHeld` as read now, once a tick. */
export function readIsHeld(): IsHeld {
  const isOwnerHolding = readIsOwnerHolding();
  const isOut = readIsOutMatter();
  return (s) =>
    isOwnerHolding(s.matter_id) ||
    (s.opened_by === "desk" && isOut(s.matter_id));
}

/** Whether his `direct` holds on an event of an assignment on `matter` (`readIsDirect`, read once a tick). */
type IsDirect = ReturnType<typeof readIsDirect>;

// A wake for a busy agent steers its running turn; it never queues (his ruling of 4 Dec 2026). What would wake an
// assignment (`assignmentWakeOf`, the one rule the clock's `dueOf` reads too) goes into its agent's running turn.

/**
 * When assignment `s` of agent `a` would next wake and why (`nextWakeOf`), as read now, with its rank: his answer 0, a
 * first turn 1, any other 2. Null before a move's commit, or while he holds its matter and nothing of his came
 * (`isHeld` and `isDirect` read once a tick). The one wake rule: `dueOf` adds that `a` is free, `steerRunningTurns` reads it
 * for a busy agent's other assignments.
 */
export function assignmentWakeOf(
  db: Desk["db"],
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

/** The events of his own answer to a card: they wake its agent first. */
const HIS_ANSWER = [DECISION_ANSWERED, DECISION_REVISION_ASKED];

/**
 * What came for a worker's assignment while its turn ran, given to that turn mid-run (`Runtime.steer`), with Nod's
 * wrapper sentence: the events' facts, as a wake hands them (`eventLineOf`), never their words.
 */
export const steeredEventsOf = (events: readonly SelectedEvent[]) =>
  [
    "This came while you were working. If it changes the work in progress, apply it and continue; else carry on and take it up before you end your turn.",
    ...events.map(eventLineOf),
  ].join("\n");

/** What woke another assignment of a busy agent, told to its running turn: facts, never handed (that one's turn acts on them). */
const siblingLinesOf = (
  wakes: readonly { lines: string[]; s: AssignmentRow }[]
) =>
  [
    "Due meanwhile on your other assignments. Your door acts stay on this assignment; each of those gets its own turn next.",
    ...wakes.flatMap(({ lines, s }) =>
      lines.map(
        (l) =>
          `Assignment ${s.id}${s.matter_id ? ` (matter ${s.matter_id})` : ""}: ${l}`
      )
    ),
  ].join("\n");

/** The events queued for a busy agent's own assignment `own` that would wake it, his spoken asks included; none before a move's commit. */
function ownEventsOf(db: Desk["db"], own: AssignmentRow, isHeld: IsHeld) {
  const move = moveOn(db, own);
  return move && !move.moved_at
    ? []
    : wakingEventsOf(selectQueuedEvents(db, own.id), isHeld(own));
}

/**
 * What is due now on a busy agent's other assignments `others` (`assignmentWakeOf`, never a retry), not yet in
 * `steered`: each one's lines, and the keys of the facts they tell.
 */
function siblingWakesOf(
  db: Desk["db"],
  others: readonly AssignmentRow[],
  isHeld: IsHeld,
  isDirect: IsDirect,
  steered: ReadonlySet<string>
) {
  const now = clock().getTime();
  const facts: string[] = [];
  const fresh = (key: string) => {
    if (steered.has(key)) {
      return false;
    }
    facts.push(key);
    return true;
  };
  const siblings = others.flatMap((s) => {
    const d = assignmentWakeOf(db, s, isHeld, isDirect);
    if (!d || d.cause === "retry" || d.at > now) {
      return [];
    }
    const lines = d.selectedEvents
      .filter((e) => fresh(`${s.id} ${e.rowid}`))
      .map(eventLineOf);
    if (d.isFirst) {
      if (fresh(`${s.id} first`)) {
        lines.push("its first turn is due.");
      }
    } else if (
      d.cause === "deadline" &&
      fresh(`${s.id} deadline ${s.wait_until ?? s.opened_at}`)
    ) {
      lines.push(
        `its wait ended${s.wait_reason ? ` (${s.wait_reason})` : ""}.`
      );
    }
    return lines.length > 0 ? [{ lines, s }] : [];
  });
  return { facts, siblings };
}

/** Whether turn `t` may still take a steer: under way, no act has ended it (`set_wait`, `finish`), no reminder runs. */
const isSteerableTurn = (db: Desk["db"], id: number) => {
  const t = turnOf(db, id);
  return Boolean(
    t?.begun_at &&
      !(t.ended_at || t.outcome || t.reminded_at) &&
      !activeTurnOf(db, id)?.isReminding
  );
};

/**
 * A wake for a busy agent steers its running turn; it never queues (his ruling of 4 Dec 2026). Each running worker
 * turn this process drives (the main session steers its own) gets, in one steer:
 * - the events queued for its own assignment that would wake it and it was not handed (`wakingEventsOf`,
 *   `turn_input`), his spoken asks included; taken, they are handed to that turn (`handEventsTo`), so its settlement
 *   consumes them, and his words among them refuse its next `finish` or card once (`refusalOf`);
 * - what is due now on its agent's other assignments (`assignmentWakeOf`, never a retry), as facts naming each: not
 *   handed, so that assignment's own turn still acts on them, and kept on the turn (`steeredFacts`) so each goes once.
 * Refused, all of it waits for the next wake.
 */
export async function steerRunningTurns(desk: Desk) {
  const { db } = desk;
  const running = db
    .query<Pick<TurnRow, "agent_id" | "assignment_id" | "id">, []>(
      "select id, agent_id, assignment_id from turn where begun_at is not null and ended_at is null"
    )
    .all()
    .filter((t) => activeTurnOf(db, t.id)?.isWatched);
  if (running.length === 0) {
    return;
  }
  const isHeld = readIsHeld();
  const isDirect = readIsDirect();
  const assignments = openAssignments(db);
  const handed = db.prepare<{ n: number }, [number, string]>(
    "select 1 as n from turn_input where turn_id = ? and source = 'event' and ref = ?"
  );
  for (const t of running) {
    // biome-ignore lint/performance/noAwaitInLoops: one turn's steer at a time, each handed in its own transaction
    await steerTurn(desk, t, assignments, isHeld, isDirect, (e) =>
      Boolean(handed.get(t.id, `${e.eventId}@${e.receivedAt}`))
    );
  }
}

/** `steerRunningTurns` for one running turn `t`: what woke its agent's assignments since, in one steer. */
async function steerTurn(
  desk: Desk,
  t: Pick<TurnRow, "agent_id" | "assignment_id" | "id">,
  assignments: readonly AssignmentRow[],
  isHeld: IsHeld,
  isDirect: IsDirect,
  isHandedBefore: (e: SelectedEvent) => boolean
) {
  const { db } = desk;
  const a = agentOf(db, t.agent_id);
  const runtime = a && desk.runtimes[a.runtime];
  const active = activeTurnOf(db, t.id);
  if (
    !(a?.session && a.status === "active" && runtime && active) ||
    isWokenOnlyByHisWords(a.role) ||
    !isSteerableTurn(db, t.id)
  ) {
    return;
  }
  const own = assignments.find(
    (s) => s.id === t.assignment_id && s.agent_id === a.id
  );
  const events = own
    ? ownEventsOf(db, own, isHeld).filter((e) => !isHandedBefore(e))
    : [];
  active.steeredFacts ??= new Set<string>();
  const { facts, siblings } = siblingWakesOf(
    db,
    assignments.filter((s) => s.agent_id === a.id && s.id !== t.assignment_id),
    isHeld,
    isDirect,
    active.steeredFacts
  );
  if (events.length === 0 && siblings.length === 0) {
    return;
  }
  const text = [
    ...(events.length > 0 ? [steeredEventsOf(events)] : []),
    ...(siblings.length > 0 ? [siblingLinesOf(siblings)] : []),
  ].join("\n\n");
  if (!(await runtime.steer(a.session, text).catch(() => false))) {
    return;
  }
  for (const key of facts) {
    active.steeredFacts.add(key);
  }
  // Taken, its own events are this turn's even if it acted meanwhile (`set_wait`, `finish`, a reminder: its run saw
  // them), so its settlement consumes them and no wake hands them again; a turn already ended leaves them queued.
  const isHanded = db.transaction(() => {
    if (turnOf(db, t.id)?.ended_at) {
      return false;
    }
    handEventsTo(db, t.id, events, true);
    return true;
  })();
  if (isHanded) {
    log("desk.turn", {
      events: events.length,
      facts: facts.length,
      phase: "steered",
      turn: t.id,
    });
  }
}
