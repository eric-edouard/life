import { clock, HOUR } from "../core/clock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { DESK_AGENT } from "../core/names";
import { isOwnLife } from "../core/platform";
import { sweepAskFiles } from "../host/ask-files";
import {
  type AgentRow,
  type AssignmentRow,
  agentOf,
  anchorsOf,
  assignmentOf,
  assignmentOfDecision,
  type EventRow,
  filtersOf,
  lastTurns,
  modelOf,
  openAssignments,
  openTurn,
  readCursor,
  SPENDING_STOP,
} from "../host/desk-read";
import {
  callMatchableOf,
  canHearCalls,
  endedCallEventIdOf,
  heardCallsOf,
  readEndedCalls,
} from "../host/ended-calls";
import { isOnOrAfter } from "../host/event-channels";
import { matcherOf } from "../host/event-match";
import {
  CALL_ENDED,
  DECISION_ANSWERED,
  DECISION_EVENTS,
  DECISION_REVISION_ASKED,
  DRAFT_CONTESTED,
  DRAFT_KEPT,
  decisionAnswerEventIdOf,
  MESSAGE_RECEIVED,
  messageMatchableOf,
  pollDecisions,
  readMessageEvents,
} from "../host/events";
import { monthBudgetOf } from "../host/spending";
import { MAX_PAGE } from "../memory/changes";
import {
  answerRevisionOf,
  eventIdsOf,
} from "../memory/decisions/agent-question-lines";
import { agentQuestionsNow } from "../memory/decisions/agent-questions";
import { CONTEST_WAIT, decisionsHearingOf } from "../memory/draft-contest";
import { readIsOwnerHolding } from "../memory/matters/matter-folds";
import { type People, readPeople } from "../memory/who";
import { isWokenOnlyByHisWords } from "../records/registered-agent";
import { WATCH } from "../sources/voice-server";
import type { SelectedEvent } from "./agent-turns/active-turns";
import {
  deleteStaleDecisionAnswers,
  endLostTurns,
  endUnbegunTurns,
  stopWithdrawn,
} from "./agent-turns/recover-agent-turns";
import { runAgentTurn } from "./agent-turns/run-agent-turn";
import { sessionAgentFor } from "./agent-turns/settle-agent-turn";
import { caretakerBriefOf } from "./caretaker/caretaker-brief";
import {
  receiveComplaints,
  receivePausedImports,
} from "./caretaker/complaint-intake";
import { takeBackIfLeft, takeBackMainIfLeft } from "./continue-on-mac";
import { readPacket } from "./door/agent-actions";
import { applyAgentChanges } from "./door/agent-changes";
import {
  advanceMoves,
  movedLinesOf,
  writeRuntimeBlocks,
} from "./door/agent-moves";
import { eventLineOf, STARTS_PER_TICK } from "./door/agent-wait";
import { compactMainSession } from "./main-session/main-session";
import { readMainBrief } from "./main-session/main-session-prompt";
import { receiveSpokenAsks } from "./main-session/spoken-ask-intake";
import { blankDeletedThreadEntries } from "./main-session/thread-deletions";
import { openOneOffProjects } from "./one-off-projects";
import { standUp } from "./role-agents";
import { blockOf, runnableAgentOf } from "./runtime-fallback";
import { PrePromptCancelled } from "./runtimes/contract";
import { type Desk, saveCursor } from "./store/desk-store";
import { resumedRecordOf } from "./store/packet-records";
import { codingFolderOf, isSessionElsewhere } from "./t3/coding-worktree";
import { pollT3Threads } from "./t3/t3-thread";
import { pollArrivals } from "./wakes/arrival-route";
import {
  agentWakesOf,
  handedConversationsOf,
  holdersOf,
  pollChannels,
  queue,
  type ReadPeople,
  routeOf,
  unreadLinesOf,
  type WakeWhy,
} from "./wakes/event-queue";
import { gateDecisions } from "./wakes/gate";
import { pollHandBacks } from "./wakes/hand-back";
import {
  endAgentsWithoutDecision,
  handOutNext,
  openIntentions,
} from "./wakes/hand-out-tick";
import {
  endAgentsOnOverMatters,
  foldAssignments,
  MATTER_RELATED,
  netsOf,
  pollRecordings,
  relatedMessages,
} from "./wakes/matter-net";
import { type SpendingStop, spendingStopNow } from "./wakes/spending-stop";
import {
  assignmentWakeOf,
  steerRunningTurns,
} from "./wakes/steer-running-turns";

// The desk's clock (the desk spec, sections 6 and 7): one tick polls his answers and the messages its agents wait for
// into their queues, then starts the turns that are due; each turn ends when its run does (`Run.ended`). Everything is
// read from the store each time, so a sleep or a restart loses nothing.

/** The sessions a due wake found open outside the desk, by agent and session, logged once each until a wake finds them free. ponytail: per process, so a desk restart logs a hold once more. */
const openSessions = new Set<string>();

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
 * Reads the new messages once and queues each for one open assignment of each agent it concerns (`routeOf`): one waiting
 * for it (`message.received`), else one on a matter it relates to (`relatedMessages`, `matter.related`), in the
 * transaction that saves the cursor (its name, `message.received`): delivered at least once, never twice. With none
 * open, nothing is read, and the next read starts at that time. Whether it has caught up (no message left unread):
 * only then may a confirmed arrival fall back to another agent (`pollArrivals`).
 */
export async function pollMessages(desk: Desk, readPeopleNow: ReadPeople) {
  const { db, sources } = desk;
  const assignments = openAssignments(db);
  if (assignments.length === 0) {
    saveCursor(db, MESSAGE_RECEIVED, null);
    return true;
  }
  const people = await readPeopleNow();
  const nets = await netsOf(desk, people);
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
      return ids.size || nets.length
        ? { fromMe: e.fromMe, ids, m, sendId: e.sendId, text: e.text }
        : null;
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
    [
      ...read.items.flatMap(({ ids, m }) =>
        [...ids].map((assignment) => ({
          assignment,
          by: { why: "wait" } as WakeWhy,
          eventId: m.id,
          name: MESSAGE_RECEIVED,
          payload: m as unknown,
        }))
      ),
      ...(await relatedMessages(desk, nets, read.items)).map((w) => ({
        ...w,
        name: MATTER_RELATED,
      })),
    ].filter((w) => !isOwnSend(w.assignment, w.eventId)),
    holdersOf(db, assignments)
  );
  db.transaction(() => {
    for (const name of [MESSAGE_RECEIVED, MATTER_RELATED]) {
      queue(
        db,
        name,
        wakes.filter((w) => w.name === name)
      );
    }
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
    }))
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
          // A recorded call whose every conversation the agent was already handed through its last turn in the call
          // (`matter.related`) is not handed again.
          const asWords = handedConversationsOf(db, assignment, MATTER_RELATED);
          return call &&
            !(
              call.recordings.length > 0 &&
              call.recordings.every(
                (r) =>
                  (asWords.get(r.conversation) ?? 0) >= Date.parse(r.lastAt)
              )
            )
            ? [{ assignment, eventId: endedCallEventIdOf(call), payload: call }]
            : [];
        })
      )
    )();
  } catch (error) {
    log("desk.runtime", { ...errorOf(error), ok: false, what: "calls" });
  }
}

/**
 * Queues his answers to the agents' decisions, their lapses and their withdrawals (for them), for the open assignment
 * that owns each (`assignmentOfDecision`) and the one whose card it merged (`merges`), whatever its agent's status (a
 * stopped holder, or one a move is leaving, reads it at its next wake), in the transaction that saves each cursor: read
 * through `pollDecisions`, as the desk (every registered agent asks as it). Then each card's contest, facts only:
 * `draft.contested` to the holder of the card a card waits on, `draft.kept` to the waiting card's own (once each,
 * `queue`).
 */
export function pollAnswers({ db }: Desk) {
  const reads = DECISION_EVENTS.map((name) => ({
    name,
    read: pollDecisions(name, readCursor(db, name), DESK_AGENT),
  }));
  // Read after the polls, so every decision they return is known.
  const all = agentQuestionsNow();
  const cards = new Map(all.map((d) => [d.id, d]));
  const wakesOf = (
    ids: (string | undefined)[],
    eventId: string,
    payload: unknown
  ) =>
    ids.flatMap((id) => {
      const card = id ? cards.get(id) : undefined;
      const assignment = card && assignmentOfDecision(db, card);
      return assignment && assignmentOf(db, assignment)?.closed_at === null
        ? [{ assignment, eventId, payload }]
        : [];
    });
  for (const { name, read } of reads) {
    db.transaction(() => {
      if (name === DECISION_ANSWERED) {
        // Supersede any stale unconsumed earlier-revision answer rows when a card was undone and re-answered.
        for (const e of read.events) {
          const card = cards.get(e.data.id);
          if (card && answerRevisionOf(card) > 0) {
            deleteStaleDecisionAnswers(
              db,
              card.id,
              decisionAnswerEventIdOf(card)
            );
          }
        }
      }
      queue(
        db,
        name,
        read.events.flatMap((e) => {
          const card = cards.get(e.data.id);
          const deliveryId =
            name === DECISION_ANSWERED && card
              ? decisionAnswerEventIdOf(card)
              : e.eventId;
          // His change of a card is for its own agent alone (`pollDecisions`).
          const [, ...merged] =
            card && name !== DECISION_REVISION_ASKED
              ? decisionsHearingOf(card, all)
              : [];
          return [
            ...wakesOf([e.data.id], deliveryId, e.data),
            // The merged card's agent hears his answer, never the holder's words or its `onSilence`.
            ...wakesOf(
              merged.map((m) => m.id),
              deliveryId,
              { ...e.data, onSilence: null, question: undefined }
            ),
          ];
        })
      );
      saveCursor(db, name, read.cursor);
    })();
  }
  const waiting = [...cards.values()].filter((d) => d.state === "waiting");
  // A keep is heard even when its card settled before this poll.
  const kept = [...cards.values()].filter((d) => d.kept);
  db.transaction(() => {
    queue(
      db,
      DRAFT_CONTESTED,
      waiting.flatMap((d) =>
        d.kept
          ? []
          : wakesOf([d.contests], `${d.id}.${DRAFT_CONTESTED}`, {
              asker: d.agent ?? d.asker,
              channel: d.draft?.channel,
              chat: d.draft?.chat,
              held: d.contests,
              id: d.id,
              until: new Date(Date.parse(d.at) + CONTEST_WAIT).toISOString(),
            })
      )
    );
    queue(
      db,
      DRAFT_KEPT,
      kept.flatMap((d) =>
        wakesOf([d.id], `${d.id}.${DRAFT_KEPT}`, { held: d.contests, id: d.id })
      )
    );
  })();
}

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
  isOwnerHolding = readIsOwnerHolding()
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
  const d = assignmentWakeOf(db, s, isOwnerHolding);
  return d && { ...d, a };
}

/**
 * Starts a turn of `a` on its assignment `s`, or leaves a session running a turn of his alone (false: the wake comes
 * after it). Claim, frozen event selection/revalidation, dispatch, fresh-session recording, and settlement all go
 * through `runAgentTurn`.
 */
async function wake(
  desk: Desk,
  a: AgentRow,
  s: AssignmentRow,
  stop?: SpendingStop
) {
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
  openSessions.delete(`${a.id} ${a.session}`);
  // Read again right before claiming: since the tick listed it, the agent may have finished, set a later wait or been
  // woken (a runtime's start can take 30 s); its session takes one turn at a time.
  const found = dueOf(db, a.id, s.id);
  if (!found || found.at > clock().getTime()) {
    return false;
  }
  const cause = stop && found.rank > 0 ? SPENDING_STOP : found.cause;
  const due = { ...found, cause };
  const result = await runAgentTurn(desk, {
    agent: due.a,
    assignmentId: s.id,
    canClaim: () => {
      const again = dueOf(db, a.id, s.id);
      return Boolean(again && again.at <= clock().getTime());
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
  const isOwn = anchorsOf(db, s.id).length === 0;
  const since =
    isOwn && cause === "deadline"
      ? (lastTurns(db, s.id).find(
          // A turn cut by a restart swept nothing: the sweep starts at the turn before it.
          (t) => t.id < turn && t.ended_at && t.outcome !== "cut"
        )?.ended_at ?? undefined)
      : undefined;
  const { session } = a;
  const isElsewhere =
    session !== null && isSessionElsewhere(runtime, session, codingFolderOf(a));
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
  const isOwnerHolding = readIsOwnerHolding();
  const due = openAssignments(desk.db)
    .flatMap((s) => {
      const d = dueOf(desk.db, s.agent_id, s.id, isOwnerHolding);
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
    const stop =
      d.rank > 0 ? await spendingStopNow(desk.db, d.s, month?.monthly) : null;
    if (
      stop !== "waits" &&
      !(
        (await blockOnce(a.runtime)) ||
        desk.runtimes[a.runtime]?.paused?.(modelOf(a).model)
      )
    ) {
      started += (await wake(desk, a, d.s, stop ?? undefined)) ? 1 : 0;
    }
  }
}

/**
 * One tick of the clock: his word about his agents, each move one step on (`advanceMoves`), his complaints for the caretaker and his spoken asks for the main session (before the hand-out may take the last place), his intentions (`openIntentions`), when the poll is due the one-off projects still waiting for their agent (`openOneOffProjects`, before the turns due: a crash's catch-up), the hand-out (at most one start, a look every 10 minutes), his answers, the turns that never began, what came for the running turns (`steerRunningTurns`), then the turns due (a new
 * agent's first turn never waits behind the polls), then, when their poll is due, what each runtime's block is, the messages, the calls that ended, the recordings, the
 * assignments whose matter is over for them, the fold (each matter to the agent that takes it), the hand-outs with no card in time and the turns lost to a restart (what they queue is woken next tick). The calls come after the messages, so a chat's messages and its call that ended are one burst; the event channels a wait names after the calls (`pollChannels`).
 */
export async function tick(desk: Desk, isPollDue = true) {
  await applyAgentChanges(desk);
  await advanceMoves(desk);
  standUp(desk, "main", readMainBrief());
  standUp(desk, "caretaker", caretakerBriefOf());
  // Ask Life may come at any moment: the main session is taken back from his Mac whenever he left it, no wake needed.
  await takeBackMainIfLeft(desk);
  // A big, quiet main session shrinks while he is away; nothing waits on it.
  compactMainSession(desk);
  await receiveComplaints(desk);
  await receivePausedImports(desk);
  const people = readPeopleOnce();
  // A failure here never holds his answers or the turns due.
  await receiveSpokenAsks(desk).catch((error: unknown) =>
    log("desk.asks", { ...errorOf(error), ok: false })
  );
  await openIntentions(desk);
  if (isPollDue) {
    await openOneOffProjects(desk).catch((error: unknown) =>
      log("desk.one_off_project", { ...errorOf(error), ok: false })
    );
  }
  await handOutNext(desk);
  blankDeletedThreadEntries(desk.db);
  if (isPollDue) {
    sweepAskFiles(desk.db);
  }
  // His Undo (or Undo + rapid re-answer) stops any unbegun turn on the superseded answer before new answers queue.
  await stopWithdrawn(desk);
  pollAnswers(desk);
  pollHandBacks(desk);
  await endUnbegunTurns(desk);
  // What came for a running worker turn reaches it now, not at its next wake.
  await steerRunningTurns(desk);
  await wakeDue(desk);
  await gateDecisions(desk).catch((error: unknown) =>
    log("desk.gate", { ...errorOf(error), ok: false })
  );
  if (isPollDue) {
    await writeRuntimeBlocks(desk);
    // A message a wait wants gets its `message.received` before any arrival falls back to another agent.
    if (await pollMessages(desk, people)) {
      await pollArrivals(desk, people);
    }
    await pollCalls(desk, people);
    await pollChannels(desk, people);
    await pollRecordings(desk, people);
    // Each `t3` call is bounded (`t3-seat.ts`); a failure never holds the tick.
    await pollT3Threads(desk).catch((error: unknown) =>
      log("desk.t3", { ...errorOf(error), ok: false })
    );
    await endAgentsOnOverMatters(desk, people);
    await foldAssignments(desk, people);
    await endAgentsWithoutDecision(desk);
    await endLostTurns(desk);
    // What the polls brought for a running turn reaches it this tick.
    await steerRunningTurns(desk);
  }
}
