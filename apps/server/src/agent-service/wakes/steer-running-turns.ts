import type {
  AssignmentRow,
  SelectedEvent,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  openAssignments,
  selectQueuedEvents,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { moveOn } from "../../agent-service-reads/move-read";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { readIsDirect } from "../../memory/matters/matter-direct";
import { isWokenOnlyByHisWords } from "../../records/registered-agent";
import { activeTurnOf } from "../agent-turns/active-turns";
import { handSteeredEventsTo } from "../agent-turns/settle-agent-turn";
import { runtimeFor } from "../runtimes/runtime-fallback";
import type { AgentService } from "../store/agent-service-writes";
import type { IsDirect, IsHeld } from "./wake-rule";
import {
  assignmentWakeOf,
  eventsDataOf,
  readIsHeld,
  wakingEventsOf,
} from "./wake-rule";

// A wake for a busy agent steers its running turn; it never queues (his ruling of 4 Dec 2026). What would wake an
// assignment (`assignmentWakeOf`, the one wake rule) goes into its agent's running turn.

/**
 * What came for a worker's assignment while its turn ran, given to that turn mid-run (`Runtime.steer`), with Nod's
 * wrapper sentence: the events' facts, as a wake hands them (`eventsDataOf`), never their words.
 */
export const steeredEventsOf = (events: readonly SelectedEvent[]) =>
  [
    "This came while you were working. If it changes the work in progress, apply it and continue; else carry on and take it up before you end your turn.",
    ...eventsDataOf(events),
  ].join("\n");

/** What woke another assignment of a busy agent, told to its running turn: facts, never handed (that one's turn acts on them). */
const siblingLinesOf = (
  wakes: readonly { lines: string[]; s: AssignmentRow }[]
) =>
  [
    "Due meanwhile on your other assignments. Your agent tool server acts stay on this assignment; each of those gets its own turn next.",
    ...wakes.flatMap(({ lines, s }) =>
      lines.map(
        (l) =>
          `Assignment ${s.id}${s.matter_id ? ` (matter ${s.matter_id})` : ""}: ${l}`
      )
    ),
  ].join("\n");

/** The events queued for a busy agent's own assignment `own` that would wake it, his spoken asks included; none before a move's commit. */
function ownEventsOf(
  db: AgentService["db"],
  own: AssignmentRow,
  isHeld: IsHeld
) {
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
  db: AgentService["db"],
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
      .flatMap((e) => eventsDataOf([e]));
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

/** Whether turn `t` may still take a steer: under way, no act has ended it (`set_assignment_wake_conditions`, `finish_assignment`), no reminder runs. */
const isSteerableTurn = (db: AgentService["db"], id: number) => {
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
 *   `turn_input`), his spoken asks included; taken, they are handed to that turn (`handSteeredEventsTo`), so its settlement
 *   consumes them, and his words among them refuse its next `finish_assignment` or card once (`refusalOf`);
 * - what is due now on its agent's other assignments (`assignmentWakeOf`, never a retry), as facts naming each: not
 *   handed, so that assignment's own turn still acts on them, and kept on the turn (`steeredFacts`) so each goes once.
 * Refused, all of it waits for the next wake.
 */
export async function steerRunningTurns(agentService: AgentService) {
  const { db } = agentService;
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
    await steerTurn(agentService, t, assignments, isHeld, isDirect, (e) =>
      Boolean(handed.get(t.id, `${e.eventId}@${e.receivedAt}`))
    );
  }
}

/** `steerRunningTurns` for one running turn `t`: what woke its agent's assignments since, in one steer. */
async function steerTurn(
  agentService: AgentService,
  t: Pick<TurnRow, "agent_id" | "assignment_id" | "id">,
  assignments: readonly AssignmentRow[],
  isHeld: IsHeld,
  isDirect: IsDirect,
  isHandedBefore: (e: SelectedEvent) => boolean
) {
  const { db } = agentService;
  const a = agentOf(db, t.agent_id);
  const runtime = a && runtimeFor(agentService, a.runtime);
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
  // Taken, its own events are this turn's even if it acted meanwhile (`set_assignment_wake_conditions`, `finish_assignment`, a reminder: its run saw
  // them), so its settlement consumes them and no wake hands them again; a turn already ended leaves them queued.
  const isHanded = db.transaction(() => {
    if (turnOf(db, t.id)?.ended_at) {
      return false;
    }
    handSteeredEventsTo(db, t.id, events);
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
