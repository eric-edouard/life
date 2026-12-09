import { clock, HOUR } from "../../core/clock";
import { log } from "../../core/log";
import { isOwnLife } from "../../core/platform";
import { lastEndOnSession } from "../../desk-store/agent-reads";
import {
  type AgentRow,
  type AssignmentRow,
  agentOf,
  anchorsOf,
  assignmentOf,
  CONTINUED_ON_MAC,
  type EventRow,
  lastTurns,
  modelOf,
  openAssignments,
  openTurn,
  type SelectedEvent,
  SPENDING_STOP,
} from "../../desk-store/desk-read";
import { monthBudgetOf } from "../../host/spending";
import { readIsDirect } from "../../memory/matters/matter-direct";
import { isWokenOnlyByHisWords } from "../../records/registered-agent";
import { runAgentTurn } from "../agent-turns/run-agent-turn";
import {
  recordSpendTurn,
  sessionAgentFor,
} from "../agent-turns/settle-agent-turn";
import { readPacket } from "../assignments/agent-packet";
import { resumedRecordOf } from "../assignments/packet-records";
import { spendingStopNow } from "../decisions/spending-stop";
import { movedLinesOf } from "../moves/agent-moves";
import { takeBackIfLeft } from "../moves/continue-on-mac";
import { PrePromptCancelled } from "../runtimes/contract";
import { blockOf, runnableAgentOf } from "../runtimes/runtime-fallback";
import type { Desk } from "../store/desk-writes";
import {
  codingFolderOf,
  isSessionElsewhere,
  matterCodingRepoOf,
} from "../t3/coding-worktree";
import { unreadLinesOf } from "./desk-polls";
import {
  assignmentWakeOf,
  eventLineOf,
  readIsHeld,
  STARTS_PER_TICK,
} from "./wake-rule";

// The due wakes (the desk spec, section 6): which turns the wake rule (`assignmentWakeOf`) says are due now, and what
// each one starts: a fresh session's packet, or the message that wakes a resumed one.

/** The sessions a due wake found open outside the desk, by agent and session, logged once each until a wake finds them free. ponytail: per process, so a desk restart logs a hold once more. */
const openSessions = new Set<string>();

/** A deadline wake of an agent's own assignment: since when to sweep (`since`: when its last turn ended); none for another cause or a first turn. A matter's wake carries its record instead (`resumedRecordOf`). */
const sinceLineOf = (since?: string) =>
  since
    ? [
        `Your last turn ended at ${since}: sweep what happened since then on your subject (\`read_memory_changes\` with \`since\`, \`read_matters\`, \`read_chats\`).`,
      ]
    : [];

/** The message that wakes a session: why, what it is woken on (its matter's record, or `sinceLineOf` and handoff notes on a switched own wake), the channels it waits on that cannot be read (`unreadLinesOf`), and each queued event's facts (who, where, when, the id to read). */
const wakeMessageOf = (
  cause: string,
  events: readonly Pick<EventRow, "name" | "payload">[],
  on: string[],
  unread: string[]
) =>
  [
    `Woken by the desk: ${cause}.`,
    ...on,
    ...unread,
    ...events.map(eventLineOf),
  ].join("\n");

/**
 * When assignment `s` of agent `a` is next due (`assignmentWakeOf`), or null unless `a` is active and holds `s`, `s` is
 * open and `a` runs no desk turn (its session takes one at a time). The tick's choice (`wakeDue`) and the turn's write
 * (`wake`) both read it.
 */
function dueOf(
  db: Desk["db"],
  agent: string,
  assignment: string,
  isHeld = readIsHeld(),
  isDirect = readIsDirect()
) {
  const a = agentOf(db, agent);
  const s = assignmentOf(db, assignment);
  if (
    !(a?.status === "active" && s?.closed_at === null && s.agent_id === a.id) ||
    isWokenOnlyByHisWords(a.role) ||
    openTurn(db, a.id)
  ) {
    return null;
  }
  const d = assignmentWakeOf(db, s, isHeld, isDirect);
  return d && { ...d, a };
}

/**
 * What his own run of `a`'s session on his Mac spent, once it let go (`readSpentSince`: pi in Terminal, on Life's key):
 * a spend-only turn of what its file holds after the session's last row, a desk turn's or an earlier spend's, so nothing
 * counts twice. ponytail: an opening and its end both while the helper was down are never seen, so never counted.
 */
function recordSpentOnMac(desk: Desk, a: AgentRow) {
  const read = desk.runtimes[a.runtime]?.readSpentSince;
  if (!(a.session && read)) {
    return;
  }
  const since = lastEndOnSession(desk.db, a.id, a.session) ?? "";
  recordSpendTurn(desk.db, a, CONTINUED_ON_MAC, read(a.session, since));
}

/**
 * Starts a turn of `a` on its assignment `s`, or leaves a session running a turn of his alone (false: the wake comes
 * after it). Claim, frozen event selection/revalidation, dispatch, fresh-session recording, and settlement all go
 * through `runAgentTurn`.
 */
async function wake(desk: Desk, a: AgentRow, s: AssignmentRow) {
  const { db } = desk;
  const runtime = desk.runtimes[a.runtime];
  // null: the runtime can't say; the send then tells.
  const state =
    a.session && runtime
      ? await runtime.state(a.session).catch(() => null)
      : "gone";
  if (state === "running") {
    // A due wake on a session open outside the desk (his app, a terminal) waits until it lets go: said once per opening.
    const key = `${a.id} ${a.session}`;
    if (!openSessions.has(key)) {
      openSessions.add(key);
      log("desk.session_open", { agent: a.id, runtime: a.runtime });
    }
    await takeBackIfLeft(a);
    return false;
  }
  if (openSessions.delete(`${a.id} ${a.session}`)) {
    recordSpentOnMac(desk, a);
  }
  // Read again right before claiming: since the tick listed it, the agent may have finished, set a later wait or been
  // woken (a runtime's start can take 30 s); its session takes one turn at a time.
  const found = dueOf(db, a.id, s.id);
  if (!found || found.at > clock().getTime()) {
    return false;
  }
  // Its spending stop read here, not at the tick: a cap or month's amount changed while a runtime was asked counts.
  const stop =
    found.rank > 0
      ? await spendingStopNow(db, s, monthBudgetOf()?.monthly)
      : null;
  if (stop === "waits") {
    return false;
  }
  const cause = stop ? SPENDING_STOP : found.cause;
  const due = { ...found, cause };
  const result = await runAgentTurn(desk, {
    agent: due.a,
    assignmentId: s.id,
    // His answer landing while the stop was read outranks this wake: the next tick wakes on it.
    canClaim: () => {
      const again = dueOf(db, a.id, s.id);
      return Boolean(
        again && again.at <= clock().getTime() && again.rank === found.rank
      );
    },
    cause: due.cause,
    dispatch: async ({ events, signal, turn }) =>
      await dispatchWake(
        desk,
        {
          a: due.a,
          cause: due.cause,
          events,
          move: due.move,
          s,
          said: due.cause === SPENDING_STOP ? stop?.line : undefined,
          signal,
          turn,
        },
        state
      ),
    logWhat: "wake",
    move: due.move,
    selectedEvents: due.selectedEvents,
  });
  return result.kind === "started" || result.kind === "settled";
}

/** Dispatches a wake turn in its runtime using the frozen, revalidated `events`. */
async function dispatchWake(
  desk: Desk,
  {
    a,
    cause,
    events,
    move,
    s,
    said,
    signal,
    turn,
  }: {
    a: AgentRow;
    cause: string;
    events: SelectedEvent[];
    move: string | null;
    s: AssignmentRow;
    /** A line the desk says on this wake (the spending stop's). */
    said?: string;
    signal: AbortSignal;
    turn: number;
  },
  state: "running" | "idle" | "gone" | null
) {
  if (signal.aborted) {
    throw new PrePromptCancelled("cancelled");
  }
  const { db } = desk;
  const runtime = desk.runtimes[a.runtime];
  if (!runtime) {
    throw new Error(`no runtime ${a.runtime}`);
  }
  const isOwn = !s.matter_id && anchorsOf(db, s.id).length === 0;
  const since =
    isOwn && cause === "deadline"
      ? (lastTurns(db, s.id).find(
          // A turn cut by a restart swept nothing: the sweep starts at the turn before it.
          (t) => t.id < turn && t.ended_at && t.outcome !== "cut"
        )?.ended_at ?? undefined)
      : undefined;
  const { session } = a;
  const repoPath = await matterCodingRepoOf(s.matter_id);
  const workFolder = codingFolderOf(a, undefined, {
    matterId: s.matter_id,
    repoPath,
  });
  const isElsewhere =
    session !== null && isSessionElsewhere(runtime, session, workFolder);
  if (isElsewhere) {
    log("desk.turn", { agent: a.id, turn, what: "fresh.session_elsewhere" });
  }
  const isFresh = !session || state === "gone" || isElsewhere;
  const moved = [
    ...(await movedLinesOf(desk, move, s, a)),
    ...(said ? [said] : []),
  ];
  const record = isFresh
    ? null
    : await resumedRecordOf(desk, a, s, turn, { isOwn, move, session });
  if (signal.aborted) {
    throw new PrePromptCancelled("cancelled");
  }
  const agent = sessionAgentFor(db, a, {
    assignmentId: s.id,
    cause,
    folder: workFolder,
    session: isFresh ? null : session,
  });
  if (isFresh) {
    const packet = [
      await readPacket(desk, s, isOwnLife(), turn, events),
      ...moved,
      ...sinceLineOf(since),
      ...unreadLinesOf(db, s),
    ].join("\n\n");
    if (signal.aborted) {
      throw new PrePromptCancelled("cancelled");
    }
    const started = await runtime.start(agent, packet);
    return {
      isFresh: true,
      kind: "launched" as const,
      run: started,
      session: { link: started.link, ref: started.ref },
    };
  }
  const msg = wakeMessageOf(
    cause,
    events,
    [...sinceLineOf(since), ...(record ? [record] : []), ...moved],
    unreadLinesOf(db, s)
  );
  return {
    kind: "launched" as const,
    run: await runtime.send(agent, session, msg),
  };
}

/** How much later a wake that is not his answer comes once the month's amount is passed. */
const SLOW_BY = HOUR;

/**
 * Starts the turns due now: his answers and new assignments' first turns first, then the oldest deadline, until 3 have
 * started this tick (an agent whose session runs a turn, of the desk's or his, or whose runtime is blocked, takes no
 * place; one with no session yet takes pi first, `runnableAgentOf`). Each is read again as its turn is written.
 */
export async function wakeDue(desk: Desk) {
  const t = clock().getTime();
  const month = monthBudgetOf();
  // Past the month's amount, background work slows: his answers still wake at once (recording and answering never stop).
  const slowBy = month?.isPassed ? SLOW_BY : 0;
  const isHeld = readIsHeld();
  const isDirect = readIsDirect();
  const due = openAssignments(desk.db)
    .flatMap((s) => {
      const d = dueOf(desk.db, s.agent_id, s.id, isHeld, isDirect);
      return d && d.at + (d.rank > 0 ? slowBy : 0) <= t ? [d] : [];
    })
    .toSorted((x, y) => x.rank - y.rank || x.at - y.at);
  // Each runtime asked once a tick, and only when a turn of it is due: a blocked one starts nothing, so no try is spent.
  const blocks = new Map<string, Promise<string | undefined>>();
  const blockOnce = (runtime: string) => {
    const b = blocks.get(runtime) ?? blockOf(desk, runtime);
    blocks.set(runtime, b);
    return b;
  };
  let started = 0;
  for (const d of due) {
    if (started === STARTS_PER_TICK) {
      break;
    }
    // biome-ignore lint/performance/noAwaitInLoops: whether one started decides whether the next may
    const a = await runnableAgentOf(desk, d.a, blockOnce);
    // A runtime paused on its failing provider waits too (`Runtime.paused`): only here, never for his own asks.
    if (
      !(
        (await blockOnce(a.runtime)) ||
        desk.runtimes[a.runtime]?.paused?.(modelOf(a).model)
      )
    ) {
      started += (await wake(desk, a, d.s)) ? 1 : 0;
    }
  }
}
