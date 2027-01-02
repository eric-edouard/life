import type {
  AssignmentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  openAssignments,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { readAssignmentPower } from "../../agent-service-reads/assignment-power";
import { moveOn } from "../../agent-service-reads/move-read";
import type { IsHeld } from "../../agent-service-reads/requested-work";
import {
  hasSubjectChanged,
  isClosedSubject,
  readIsHeld,
  requestedWakeOf,
  wakingEventsOf,
} from "../../agent-service-reads/requested-work";
import type { SelectedEvent } from "../../agent-service-reads/turn-event-reads";
import { HIS_WORDS, isHisOwn } from "../../agent-service-reads/wake-policy";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { requestedWorkSince } from "../../core/settings";
import { readIsDirect } from "../../memory/matters/matter-direct";
import { activeTurnOf } from "../agent-turns/active-turns";
import { handSteeredEventsTo } from "../agent-turns/settle-agent-turn";
import { forwardedWordsOf } from "../assignments/forwarded-ask";
import { isUnaskedReplyAssignmentOf } from "../assignments/reply-assignment";
import type { IsDirect } from "../contracts/wake-rule";
import { assignmentWakeOf, eventsDataOf } from "../contracts/wake-rule";
import { runtimeFor } from "../runtimes/runtime-for";
import { activeTurnCredentialOf } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";

// A wake for a busy agent steers its running turn; it never queues (his ruling of 4 Dec 2026). What would wake an
// assignment (`assignmentWakeOf`, the one wake rule) goes into its agent's running turn.

/**
 * What came for a worker's assignment while its turn ran, given to that turn mid-run (`Runtime.steer`): when the
 * owner's own words arrived, lead with them and say they win over the work in progress; other events keep Nod's
 * wrapper sentence with their facts (`eventsDataOf`), never their words.
 */
export const steeredEventsOf = (
  events: readonly SelectedEvent[],
  forwardedWords: readonly string[] = []
) => {
  const hisWords = events.filter((e) => HIS_WORDS.includes(e.name));
  const others = events.filter((e) => !HIS_WORDS.includes(e.name));
  const parts: string[] = [];
  if (hisWords.length > 0) {
    parts.push(
      [
        "The owner spoke while you were working. The owner's words win over the work in progress: stop or change what they contradict, and carry on with the rest.",
        ...forwardedWords,
        ...eventsDataOf(hisWords),
      ].join("\n")
    );
  }
  if (others.length > 0) {
    parts.push(
      [
        "This came while you were working. If it changes the work in progress, apply it and continue; else carry on and take it up before you end your turn.",
        ...eventsDataOf(others),
      ].join("\n")
    );
  }
  return parts.join("\n\n");
};

/** What woke another assignment of a busy agent, told to its running turn: facts, never handed (that one's turn acts on them). */
const siblingLinesOf = (
  wakes: readonly { lines: string[]; s: AssignmentRow }[]
) =>
  [
    "Due meanwhile on your other assignments. Your agent tool server acts stay on this assignment; each of those gets its own turn next.",
    ...wakes.flatMap(({ lines, s }) =>
      lines.map(
        (l) =>
          `Assignment ${s.id}${s.matter_id !== null && s.matter_id !== "" ? ` (matter ${s.matter_id})` : ""}: ${l}`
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
  return move && (move.moved_at ?? "") === ""
    ? []
    : wakingEventsOf(requestedWakeOf(db, own).events, isHeld(own));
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
  return (requestedWorkSince() === undefined ? others : []).flatMap((s) => {
    const facts: string[] = [];
    const isFresh = (key: string): boolean => {
      if (steered.has(key)) {
        return false;
      }
      facts.push(key);
      return true;
    };
    const d = assignmentWakeOf(db, s, isHeld, isDirect);
    if (!d || d.cause === "retry" || d.at > now) {
      return [];
    }
    const lines = d.selectedEvents
      .filter((e) => isFresh(`${s.id} ${e.rowid}`))
      .flatMap((e) => eventsDataOf([e]));
    if (d.isFirst) {
      if (isFresh(`${s.id} first`)) {
        lines.push("its first turn is due.");
      }
    } else if (
      d.cause === "deadline" &&
      isFresh(`${s.id} deadline ${s.wait_until ?? s.opened_at}`)
    ) {
      lines.push(
        `its wait ended${s.wait_reason !== null && s.wait_reason !== "" ? ` (${s.wait_reason})` : ""}.`
      );
    }
    return lines.length > 0
      ? [{ events: d.selectedEvents, facts, lines, s }]
      : [];
  });
}

/**
 * `told` without what a full-power turn may not be told: each one's assignment would run at `reads` on its events
 * (`readAssignmentPower`), so it waits for its own read-only turn. A `reads` turn is told everything.
 */
async function leaveOutStrangers<
  T extends { events: readonly SelectedEvent[]; s: AssignmentRow },
>(db: AgentService["db"], turn: number, told: readonly T[]): Promise<T[]> {
  if (activeTurnCredentialOf(db, turn)?.power === "reads") {
    return [...told];
  }
  const powers = await Promise.all(
    told.map(async ({ events, s }) => await readAssignmentPower(db, s, events))
  );
  return told.filter((_, i) => powers[i] === "full");
}

/** Whether turn `t` may still take a steer: under way, no act has ended it (`set_assignment_wake_conditions`, `finish_assignment`), no reminder runs. */
const isSteerableTurn = (db: AgentService["db"], id: number) => {
  const t = turnOf(db, id);
  return (
    t !== null &&
    t.begun_at !== null &&
    t.begun_at !== "" &&
    (requestedWorkSince() === undefined ||
      assignmentOf(db, t.assignment_id)?.matter_id === t.matter_id) &&
    !hasSubjectChanged(db, t) &&
    (t.ended_at ?? "") === "" &&
    (t.outcome ?? "") === "" &&
    (t.reminded_at ?? "") === "" &&
    activeTurnOf(db, id)?.isReminding !== true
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
 * A full-power turn is never told what an unknown sender's message brings (`leaveOutStrangers`).
 * Refused, all of it waits for the next wake.
 */
export async function steerRunningTurns(agentService: AgentService) {
  const { db } = agentService;
  const running = db
    .query<Pick<TurnRow, "agent_id" | "assignment_id" | "id">, []>(
      "select id, agent_id, assignment_id from turn where begun_at is not null and ended_at is null"
    )
    .all()
    .filter((t) => activeTurnOf(db, t.id)?.isWatched === true);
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
  const targetSession = turnOf(db, t.id)?.session ?? a?.session ?? null;
  const runtime = a && runtimeFor(agentService, a.runtime);
  const active = activeTurnOf(db, t.id);
  if (
    !(
      typeof targetSession === "string" &&
      targetSession !== "" &&
      a?.status === "active" &&
      runtime &&
      active
    ) ||
    // A reminder's turn judges what it was handed; what comes meanwhile has its own.
    a.role !== null ||
    !isSteerableTurn(db, t.id)
  ) {
    return;
  }
  const own = assignments.find(
    (s) => s.id === t.assignment_id && s.agent_id === a.id
  );
  // A reply matter he no longer asks drafted (switched off, muted, archived) gets nothing more, as at dispatch.
  if (!own || isClosedSubject(own) || isUnaskedReplyAssignmentOf(own)) {
    return;
  }
  const fresh = ownEventsOf(db, own, isHeld).filter((e) => !isHandedBefore(e));
  const news = await leaveOutStrangers(
    db,
    t.id,
    fresh.filter((e) => !isHisOwn(e)).map((e) => ({ events: [e], s: own }))
  );
  // His own words and answers always go, whoever else wrote on the matter.
  const told = new Set(news.flatMap((x) => x.events));
  const events = fresh.filter((e) => isHisOwn(e) || told.has(e));
  active.steeredFacts ??= new Set<string>();
  const siblings = await leaveOutStrangers(
    db,
    t.id,
    siblingWakesOf(
      db,
      assignments.filter(
        (s) =>
          s.agent_id === a.id &&
          s.id !== t.assignment_id &&
          !isUnaskedReplyAssignmentOf(s)
      ),
      isHeld,
      isDirect,
      active.steeredFacts
    )
  );
  const facts = siblings.flatMap((x) => x.facts);
  if (events.length === 0 && siblings.length === 0) {
    return;
  }
  const text = [
    ...(events.length > 0
      ? [steeredEventsOf(events, forwardedWordsOf(agentService, own, events))]
      : []),
    ...(siblings.length > 0 ? [siblingLinesOf(siblings)] : []),
  ].join("\n\n");
  if (!(await runtime.steer(targetSession, text).catch(() => false))) {
    return;
  }
  for (const key of facts) {
    active.steeredFacts.add(key);
  }
  // Taken, its own events are this turn's even if it acted meanwhile (`set_assignment_wake_conditions`, `finish_assignment`, a reminder: its run saw
  // them), so its settlement consumes them and no wake hands them again; a turn already ended leaves them queued.
  const isHanded = db.transaction(() => {
    if ((turnOf(db, t.id)?.ended_at ?? "") !== "") {
      return false;
    }
    handSteeredEventsTo(db, t.id, events);
    return true;
  })();
  if (isHanded) {
    log("agent-service.turn", {
      events: events.length,
      facts: facts.length,
      phase: "steered",
      turn: t.id,
    });
  }
}
