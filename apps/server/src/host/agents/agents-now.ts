import type { Database } from "bun:sqlite";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import type { AgentRole } from "../../core/names";
import { isOwnLife } from "../../core/platform";
import { capabilitiesOf } from "../../core/runtimes";
import { isDeskInHisClaudeApp } from "../../core/settings";
import {
  agentRowsOnMatter,
  agentsEndedSince,
  droppedEventsSince,
  failedInARowOf,
  latestTurnOfAgent,
  newestChatEventPayloadsOf,
  stoppedAgents,
  waitingSinceOf,
} from "../../desk-store/agent-reads";
import {
  type AgentRow,
  type AssignmentRow,
  activeAgents,
  agentWaitOf,
  assignmentOf,
  currentAssignmentOf,
  type EventRow,
  filtersOf,
  MAX_ACTIVE,
  modelOf,
  openAssignments,
  queuedEvents,
  readNotes,
  type TurnRow,
} from "../../desk-store/desk-read";
import { leasedAssignmentOf } from "../../desk-store/matter-wake-reads";
import {
  isWaitingSwitch,
  latestMoveOf,
  movePhaseOf,
  runtimeBlocksOf,
  runtimeFallbackOf,
} from "../../desk-store/move-read";
import { quietLineOf } from "../../desk-store/thread-reads";
import {
  CONVERSATION_RECORDED,
  PAYMENT_BOOKED,
  STAY_ARRIVED,
} from "../../events/event-channels";
import {
  ASK_TOLD,
  CALL_ENDED,
  COMPLAINT_RECEIVED,
  DECISION_ANSWERED,
  DECISION_LAPSED,
  DECISION_REVISION_ASKED,
  DECISION_WITHDRAWN,
  DRAFT_CONTESTED,
  DRAFT_KEPT,
  IMPORT_PAUSED,
  MAIN_QUESTION,
  MATTER_HANDED_BACK,
  MESSAGE_RECEIVED,
  REPLY_REACTED,
  T3_THREAD_CHANGED,
} from "../../events/events";
import { deletionsNow } from "../../memory/corrections/corrections";
import {
  readIsDirect,
  watchTriggersOf,
} from "../../memory/matters/matter-direct";
import { isOpenMatter } from "../../memory/matters/matter-events";
import {
  readMergedInto,
  readOpenMattersIndexed,
} from "../../memory/matters/matter-index-reads";
import type {
  AgentStatus,
  EventFilter,
  WaitFilter,
} from "../../records/registered-agent";
import { MATTER_WOKE } from "../matters/matter-waits";
import { agentHealthOf, type Health, type HealthFacts } from "./agent-health";
import { readClaudeAppListing } from "./claude-app-listing";
import {
  OPEN_IN_WORDS,
  type OpenSessionRecord,
  readOpenSessionRecords,
  type SessionOpenIn,
  sessionOpenInOf,
} from "./open-session-records";

// A registered agent as read now (`AgentNow`), from the desk's store: what it works on, where it stands, what it waits
// for, its last turn and what shows amber; for every reader of agents (the connector, the report, the status). Bounded
// as `desk-read.ts`'s reads are.

const LATE_AFTER = 10 * MIN;
const SILENT_AFTER = HOUR;
const at = (t: string) => new Date(t).getTime();

/**
 * What shows amber for an agent, worked out when read, never stored: its default wait, a deadline over 10 minutes late
 * with no turn, a turn silent (no door call) for over an hour, and its dropped events.
 */
export function flagsOf(
  w: Pick<
    NonNullable<ReturnType<typeof agentWaitOf>>,
    "isDefault" | "until"
  > | null,
  open: TurnRow | null,
  dropped: number,
  now: number
) {
  const heard = open
    ? Math.max(
        ...[open.started_at, open.heard_at, open.reminded_at].map((t) =>
          t ? at(t) : 0
        )
      )
    : 0;
  return {
    defaultWait: w?.isDefault === true,
    dropped,
    late: !open && w !== null && now - at(w.until) > LATE_AFTER,
    silent: open !== null && now - heard > SILENT_AFTER,
  };
}

/** The wait as the connector shows it: its deadline and reason, never its filters (a chat id in them stays in the agent's packet). */
const waitOf = (a: AgentRow, s: AssignmentRow) => {
  const w = agentWaitOf(a, s);
  return w && { isDefault: w.isDefault, reason: w.reason, until: w.until };
};

/** Where an agent's runtime switch stands (`switchOf`): under way (`starting`), committed on an idle/owner-woken agent (`waiting`), begun (`done`), or refused/rolled back (`failed`). */
export type AgentSwitchPhase = "done" | "failed" | "starting" | "waiting";

/** An agent's latest runtime switch (`move` with no `assignment_id`), shown while under way or within an hour of settling. */
export interface AgentSwitch {
  ask: string;
  at: string | null;
  phase: AgentSwitchPhase;
  reason?: string;
  to: string;
}

/** A registered agent as read now: what it works on, where it stands, what it waits for, its last turn, its link. */
/** Whether an agent's status, as the agent list shows it, is the store's `active` (`running` or `waiting`). */
export const isActiveAgentStatus = (status: string) =>
  status === "running" || status === "waiting";

export interface AgentNow {
  /** What shows amber: its session open outside the desk, a default wait, a late deadline, a silent turn, a failed last turn, events dropped in the last day. */
  amber: string[];
  /** Its quiet line's words (docs/glossary.md): what it said it does now; null before it gave one. */
  doing: string | null;
  effort: string | null;
  /** When it said it expects the work done (ISO), with `doing`; null: not said. */
  eta: string | null;
  /** Whether it does its job, in plain words (`agentHealthOf`). */
  health: Health;
  id: string;
  lastTurn: {
    cause: string;
    endedAt: string | null;
    outcome: string | null;
    startedAt: string;
  } | null;
  link: string | null;
  /** The matter he chose for its current assignment (`matter_id`), its whole subject when it has one; null: none. */
  matterId: string | null;
  model: string | null;
  /** The first line of its notes: what it took its subject to be; none for the caretaker (its notes are about his complaints). */
  notes: string;
  /** Why its first turn never began, when it did not (it was ended). */
  notStarted: string | null;
  /** How it ended, when it did. */
  outcome: string | null;
  /** While its session is open outside the desk: what waits for it there, oldest first, at most `QUEUED_SHOWN`, in words (`queuedWordsOf`). */
  queued?: string[];
  /** Its standing role (`caretaker`, `main`): what the app calls it ("the caretaker"); null for any other. */
  role: AgentRole | null;
  runtime: string;
  /** Where its session is open outside the desk while it waits (his Claude app, Claude Code elsewhere): its wakes wait until that lets go (`isSessionOpen`); null when it is not. */
  sessionOpenIn: SessionOpenIn | null;
  /** Since when that process has held it open. */
  sessionOpenSince: string | null;
  status: Exclude<AgentStatus, "active"> | "running" | "waiting";
  /** When its current status began: its open turn's start (running), its last turn's end (waiting), its end (ended, handed over), its stop (stopped); null for a stopped agent stopped before its stop time was stored, or one with no turn yet. */
  statusSince: string | null;
  /** Its latest runtime switch (`hand_over`), while under way or within an hour of settling. */
  switch?: AgentSwitch;
  /** The first line of his brief. */
  title: string;
  wait: { isDefault: boolean; reason: string; until: string } | null;
}

/** What `wakesOn` is made of, beside an agent as read: what it hears (`wakeFiltersOf`: its wait's filters and its leased matter's), and for each chat they name the name and app of the agent's own newest event there (`seenChatsOf`). Not on the wire. */
export type AgentRead = AgentNow & {
  /** The assignment it is read by (`currentAssignmentOf`); null when it holds none. */
  assignment: string | null;
  chatsSeen: Record<string, { name: string | null; source: string | null }>;
  filters: WaitFilter[];
};

/**
 * For each chat a filter of `s` names: its name and app from the newest event the desk queued for `s` there; none while
 * none of `s`'s newest `SEEN_EVENTS` came from it. Only for the reads of what wakes an agent.
 * ponytail: a chat last heard more than `SEEN_EVENTS` events ago shows no name (nothing deletes from `event`); a chat column on `event` would find it.
 */
const SEEN_EVENTS = 200;
function seenChatsOf(db: Database, s: AssignmentRow, filters: WaitFilter[]) {
  const chats = new Set(filters.flatMap((f) => f.chat ?? []));
  if (chats.size === 0) {
    return {};
  }
  const recent = newestChatEventPayloadsOf(db, s.id, SEEN_EVENTS).map(
    (r) =>
      JSON.parse(r.payload) as {
        chat?: string;
        chatName?: string;
        source?: string;
      }
  );
  const seen: AgentRead["chatsSeen"] = {};
  for (const chat of chats) {
    const e = recent.find((x) => x.chat === chat);
    if (e) {
      seen[chat] = { name: e.chatName ?? null, source: e.source ?? null };
    }
  }
  return seen;
}

const headOf = (s: string) => s.split("\n")[0]?.slice(0, 160) ?? "";

/** How many queued events an open session's read says (`AgentNow.queued`). */
const QUEUED_SHOWN = 10;
/** A queued event's name in his words, beside its chat when it has one. */
const QUEUED_WORDS: Record<string, string> = {
  [ASK_TOLD]: "what you said for it",
  [CALL_ENDED]: "a call that ended",
  [COMPLAINT_RECEIVED]: "your complaint",
  [CONVERSATION_RECORDED]: "a recorded conversation",
  [DECISION_ANSWERED]: "your answer to its card",
  [DECISION_LAPSED]: "its card, lapsed",
  [DECISION_REVISION_ASKED]: "your change to its card",
  [DECISION_WITHDRAWN]: "its card, withdrawn",
  [DRAFT_CONTESTED]: "a draft held back",
  [DRAFT_KEPT]: "a draft kept",
  [IMPORT_PAUSED]: "a paused import",
  [MAIN_QUESTION]: "a question from the main session",
  [MATTER_HANDED_BACK]: "its matter, handed back",
  [MATTER_WOKE]: "news on its matter",
  [MESSAGE_RECEIVED]: "a message",
  [PAYMENT_BOOKED]: "a payment",
  [REPLY_REACTED]: "your reaction to its reply",
  [STAY_ARRIVED]: "your arrival somewhere",
  [T3_THREAD_CHANGED]: "a change in its coding thread",
};

/** What waits for an agent whose session is open on his Mac (`AgentNow.queued`): its queued events `events`, oldest first, each in words, with the chat's name and app its payload carries. Pure. */
export const queuedWordsOf = (events: Pick<EventRow, "name" | "payload">[]) =>
  events.slice(0, QUEUED_SHOWN).map((e) => {
    const p = JSON.parse(e.payload) as { chatName?: string; source?: string };
    const words = QUEUED_WORDS[e.name] ?? e.name;
    const where = [
      p.chatName && `in ${p.chatName}`,
      p.source && `(${p.source})`,
    ]
      .filter(Boolean)
      .join(" ");
    return where ? `${words} ${where}` : words;
  });

/** What shows amber for `a` on its assignment `s` (`AgentNow.amber`): nothing unless it is active. */
function amberOf(
  a: AgentRow,
  s: AssignmentRow,
  last: TurnRow | undefined,
  open: TurnRow | null,
  dropped: number,
  now: number,
  openIn: SessionOpenIn | null
) {
  const f = flagsOf(agentWaitOf(a, s), open, dropped, now);
  return a.status === "active"
    ? [
        ...(openIn ? [`session open in ${OPEN_IN_WORDS[openIn]}`] : []),
        ...(f.defaultWait ? ["default wait"] : []),
        ...(f.late ? ["deadline late"] : []),
        ...(f.silent ? ["turn silent over an hour"] : []),
        ...(last?.outcome === "failed" ? ["last turn failed"] : []),
        ...(f.dropped > 0 ? [`${f.dropped} events dropped`] : []),
      ]
    : [];
}

/** When `a`'s current status began (`AgentNow.statusSince`), from its last turn. */
const statusSinceOf = (
  a: AgentRow,
  status: AgentNow["status"],
  last: TurnRow | undefined
) =>
  ({
    ended: a.ended_at,
    handed_over: a.ended_at,
    running: last?.started_at,
    stopped: a.stopped_at,
    waiting: last?.ended_at,
  })[status] ?? null;

/** What agent `a`'s assignment `s` adds to its read (its last turn `last`, open or not): none when it holds none (the fold moved its last away). */
function subjectPartOf(
  db: Database,
  a: AgentRow,
  s: AssignmentRow | undefined,
  {
    extra,
    isForWakes,
    last,
    now,
    openIn,
    status,
  }: {
    extra: ReadonlyMap<string, EventFilter[]>;
    isForWakes: boolean;
    last: TurnRow | undefined;
    now: number;
    openIn: SessionOpenIn | null;
    status: AgentNow["status"];
  }
) {
  if (!s) {
    return {
      amber: [],
      assignment: null,
      chatsSeen: {},
      doing: null,
      eta: null,
      filters: [],
      matterId: null,
      notes: "",
      notStarted: null,
      wait: null,
    };
  }
  const dropped = droppedEventsSince(
    db,
    s.id,
    new Date(now - DAY).toISOString()
  );
  const open = last && !last.ended_at ? last : null;
  const line = quietLineOf(db, s.id);
  const filters = [...filtersOf(s), ...(extra.get(s.id) ?? [])];
  return {
    amber: amberOf(a, s, last, open, dropped, now, openIn),
    assignment: s.id,
    chatsSeen:
      isForWakes && status === "waiting" ? seenChatsOf(db, s, filters) : {},
    doing: line?.doing ?? null,
    eta: line?.eta ?? null,
    filters,
    matterId: s.matter_id,
    // The caretaker's notes are about his complaints: they stay with it, never in a read or the nightly.
    notes: a.role === "caretaker" ? "" : headOf(readNotes(s)),
    notStarted: s.why_not_started,
    ...(openIn ? { queued: queuedWordsOf(queuedEvents(db, s.id)) } : {}),
    wait: waitOf(a, s),
  };
}

/** What every agent's read takes from beyond its rows, read once per call: Claude's live session records, why each runtime can't run (`runtime_block`), and how his Claude app lists sessions. */
interface Around {
  app: ReturnType<typeof readClaudeAppListing>;
  blocks: ReturnType<typeof runtimeBlocksOf>;
  /** Leased matter watches (`watchTriggersOf`), shown alongside assignment waits on UI reads (`isForWakes`). */
  extra: ReadonlyMap<string, EventFilter[]>;
  records: Map<string, OpenSessionRecord>;
}
function leasedWatchesOf(db: Database): ReadonlyMap<string, EventFilter[]> {
  const assignments = openAssignments(db).filter((s) => s.matter_id);
  if (assignments.length === 0) {
    return new Map();
  }
  const d = deletionsNow();
  const matterNow = readMergedInto(d);
  const byId = new Map(readOpenMattersIndexed(d).map((m) => [m.id, m]));
  const isDirect = readIsDirect(clock());
  return new Map(
    assignments.flatMap((s) => {
      if (
        !s.matter_id ||
        leasedAssignmentOf(db, s.matter_id, matterNow)?.id !== s.id
      ) {
        return [];
      }
      const m = byId.get(matterNow(s.matter_id));
      if (!(m && isOpenMatter(m)) || m.control === "owner") {
        return [];
      }
      const triggers = watchTriggersOf(m, isDirect(m.id));
      return triggers.length > 0 ? [[s.id, triggers] as const] : [];
    })
  );
}
const readAround = (db: Database, isForWakes: boolean): Around => ({
  app: isForWakes && isDeskInHisClaudeApp() ? readClaudeAppListing() : null,
  blocks: runtimeBlocksOf(db),
  extra: isForWakes ? leasedWatchesOf(db) : new Map(),
  records: readOpenSessionRecords(),
});

/** Agent `a`'s health (`agentHealthOf`) from its read so far and what the call read around it. */
function healthOf(
  db: Database,
  a: AgentRow,
  around: Around,
  now: number,
  f: Pick<HealthFacts, "amber" | "notStarted" | "sessionOpenIn" | "status"> & {
    record: OpenSessionRecord | undefined;
  }
) {
  const isListed =
    capabilitiesOf(a.runtime)?.canListInHisClaudeApp &&
    a.session &&
    isOwnLife() &&
    isDeskInHisClaudeApp();
  const home = runtimeFallbackOf(db, a.id);
  const homeBlock = home && around.blocks[home];
  return agentHealthOf(
    {
      ...f,
      app: isListed ? (around.app?.(a.session ?? "") ?? null) : null,
      failedInARow: failedInARowOf(db, a.id),
      fellBack: homeBlock ? `${home} can't run (${homeBlock})` : null,
      runtime: a.runtime,
      runtimeBlock: around.blocks[a.runtime],
      sessionOpenSince: f.record?.since ?? null,
      waitingSince: waitingSinceOf(db, a.id),
    },
    now
  );
}

/** Agent `a`'s latest runtime switch (`latestMoveOf`, `movePhaseOf`): while `starting`, or within an hour of settling (`waiting`, `done`, `failed`). */
function switchOf(
  db: Database,
  agentId: string,
  now: number
): AgentSwitch | undefined {
  const m = latestMoveOf(db, { agent: agentId });
  if (!m?.to_runtime) {
    return undefined;
  }
  const p = movePhaseOf(db, m);
  const waiting = p.phase === "starting" && isWaitingSwitch(db, m, agentId);
  const phase: AgentSwitchPhase = waiting ? "waiting" : p.phase;
  const settledAt = waiting ? m.moved_at : p.at;
  if (phase !== "starting" && settledAt && now - at(settledAt) > HOUR) {
    return undefined;
  }
  return {
    ask: m.ask,
    at: settledAt,
    phase,
    ...(p.phase === "failed" ? { reason: p.reason } : {}),
    to: m.to_runtime,
  };
}

/** Agent `a` as read now (`AgentNow`), by the assignment it works on (`on`, else `currentAssignmentOf`; `subjectPartOf`): its last turn, its anchors and its events dropped in the last day. */
function nowOf(
  db: Database,
  a: AgentRow,
  now: number,
  isForWakes: boolean,
  around: Around,
  on?: AssignmentRow
): AgentRead {
  const { records } = around;
  const last = latestTurnOfAgent(db, a.id);
  const waiting = last && !last.ended_at ? "running" : "waiting";
  const status = a.status === "active" ? waiting : a.status;
  // Open elsewhere only while it waits: a turn of the desk's own runs it.
  const record =
    status === "waiting" && a.session ? records.get(a.session) : undefined;
  const openIn = record ? sessionOpenInOf(record) : null;
  const subject = subjectPartOf(
    db,
    a,
    on ?? currentAssignmentOf(db, a.id) ?? undefined,
    { extra: around.extra, isForWakes, last, now, openIn, status }
  );
  const runtimeSwitch = switchOf(db, a.id, now);
  return {
    ...subject,
    health: healthOf(db, a, around, now, {
      amber: subject.amber,
      notStarted: subject.notStarted,
      record: openIn ? record : undefined,
      sessionOpenIn: openIn,
      status,
    }),
    ...modelOf(a),
    id: a.id,
    lastTurn: last
      ? {
          cause: last.cause,
          endedAt: last.ended_at,
          outcome: last.outcome,
          startedAt: last.started_at,
        }
      : null,
    link: a.link,
    outcome: a.outcome,
    role: a.role,
    runtime: a.runtime,
    sessionOpenIn: openIn,
    sessionOpenSince: openIn ? (record?.since ?? null) : null,
    status,
    statusSince: statusSinceOf(a, status, last),
    ...(runtimeSwitch ? { switch: runtimeSwitch } : {}),
    title: headOf(a.brief),
  };
}

/**
 * Every registered agent worth showing: the active ones, the newest stopped ones (50 each at most), and those ended in the
 * last 7 days (a handed-over agent is not listed: its successor is). `isForWakes` also reads what only `wakesOn` needs
 * (the chats a waiting agent has seen).
 */
export function agentsNow(db: Database, now: number, isForWakes = false) {
  const rows = [
    ...activeAgents(db),
    ...stoppedAgents(db, MAX_ACTIVE),
    ...agentsEndedSince(db, new Date(now - 7 * DAY).toISOString(), MAX_ACTIVE),
  ];
  const around = readAround(db, isForWakes);
  return rows.map((a) => nowOf(db, a, now, isForWakes, around));
}

/** How many past agents a matter's read lists, after its active ones. */
const PAST_SHOWN = 10;

/** The agents ever on matter `matter` (not those handed over), active first, then the newest past ones; each read by its assignment on it (an open one first), never another it holds. */
export function agentsOnMatter(
  db: Database,
  matter: string,
  now: number,
  isForWakes = false
) {
  const rows = agentRowsOnMatter(db, matter);
  const seen = new Set<string>();
  const around = readAround(db, isForWakes);
  return rows
    .filter((r) => !seen.has(r.id) && seen.add(r.id))
    .slice(0, MAX_ACTIVE + PAST_SHOWN)
    .map((r) =>
      nowOf(
        db,
        r,
        now,
        isForWakes,
        around,
        assignmentOf(db, r.on_assignment) ?? undefined
      )
    );
}
