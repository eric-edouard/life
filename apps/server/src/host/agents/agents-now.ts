import type { Database } from "bun:sqlite";

import { z } from "zod";

import { agentLabelOf } from "../../agent-service-reads/agent-label";
import {
  agentRowsOnMatter,
  agentsEndedSince,
  droppedEventsSince,
  failedInARowOf,
  latestTurnOfAgent,
  newestChatEventPayloadsOf,
  stoppedAgents,
  waitingSinceOf,
} from "../../agent-service-reads/agent-reads";
import type {
  AgentRow,
  AssignmentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  activeAgents,
  agentWaitOf,
  assignmentOf,
  currentAssignmentOf,
  filtersOf,
  MAX_ACTIVE,
  otherMatterCountOf,
  runSelectionOf,
} from "../../agent-service-reads/agent-service-read";
import { readCannotRun } from "../../agent-service-reads/cannot-run";
import {
  isWaitingSwitch,
  latestMoveOf,
  movePhaseOf,
  runtimeBlocksOf,
} from "../../agent-service-reads/move-read";
import { quietLineOf } from "../../agent-service-reads/thread-reads";
import type { AgentRole } from "../../core/agent-role";
import { DAY, HOUR, MIN } from "../../core/clock";
import { readBranch } from "../../core/git";
import type { SelectionOption } from "../../core/model-selection";
import { renderMatterDocument } from "../../memory/matters/matter-document";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { titleOfMatter } from "../../records/matter-event";
import type { WaitFilter } from "../../records/registered-agent";
import type { ProjectedAgentStatus } from "../../wire/agent-status";
import type { Health, HealthFacts } from "./agent-health";
import { agentHealthOf } from "./agent-health";

// A registered agent as read now (`AgentNow`), from the agent service's store: what it works on, where it stands, what it waits
// for, its last turn and what shows amber; for every reader of agents (the connector, the report, the status). Bounded
// as `agent-service-read.ts`'s reads are.

const LATE_AFTER = 10 * MIN;
const SILENT_AFTER = HOUR;
const at = (t: string): number => new Date(t).getTime();

/**
 * What shows amber for an agent, worked out when read, never stored: its default wait, a deadline over 10 minutes late
 * with no turn, a turn silent (no agent tool server call) for over an hour, and its dropped events.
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
          typeof t === "string" && t.length > 0 ? at(t) : 0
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

export interface AgentNow {
  /** What shows amber: a default wait, a late deadline, a silent turn, a failed last turn, events dropped in the last day. */
  amber: string[];
  /** Whether it does its job, in plain words (`agentHealthOf`). */
  /** The branch its folder has checked out (`readBranch`: a coding worker's worktree), whatever its runtime; null: none. */
  branch: string | null;
  /** Its quiet line's words (docs/glossary.md): what it said it does now; null before it gave one. */
  doing: string | null;
  /** When it said it expects the work done (ISO), with `doing`; null: not said. */
  eta: string | null;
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
  /** Its model (`runSelectionOf`, what its turns run on): its own, else its setting's on its instance; null: the instance's default. */
  model: string | null;
  /** The first line of its working document: what it took its subject to be. */
  notes: string;
  /** Why its first turn never began, when it did not (it was ended). */
  notStarted: string | null;
  /** Its model's options, by T3's ids, as its turns run them (`runSelectionOf`: the main session's quick reasoning too); none: the model's defaults. */
  options: SelectionOption[] | null;
  /** How it ended, when it did. */
  outcome: string | null;
  /** Its standing role (`main`), or null for any worker. */
  role: AgentRole | null;
  runtime: string;
  status: ProjectedAgentStatus;
  /** When its current status began: its open turn's start (running), its last turn's end (waiting), its end (ended, handed over), its stop (stopped); null for a stopped agent stopped before its stop time was stored, or one with no turn yet. */
  statusSince: string | null;
  /** Its latest runtime switch (`hand_over`), while under way or within an hour of settling. */
  switch?: AgentSwitch;
  /** Its label (`agentLabelOf`): its name, else what it works on, and since when. */
  title: string;
  wait: { isDefault: boolean; reason: string; until: string } | null;
}

/** Its actual heard filters, with the name and app of its newest event in each named chat. Not on the wire. */
export type AgentRead = AgentNow & {
  /** The assignment it is read by (`currentAssignmentOf`); null when it holds none. */
  assignment: string | null;
  chatsSeen: Record<string, { name: string | null; source: string | null }>;
  filters: WaitFilter[];
};

/**
 * For each chat a filter of `s` names: its name and app from the newest event the agent service queued for `s` there; none while
 * none of `s`'s newest `SEEN_EVENTS` came from it. Only for the reads of what wakes an agent.
 * ponytail: a chat last heard more than `SEEN_EVENTS` events ago shows no name (nothing deletes from `event`); a chat column on `event` would find it.
 */
const ChatEventPayload = z.object({
  chat: z.string().optional(),
  chatName: z.string().optional(),
  source: z.string().optional(),
});

const SEEN_EVENTS = 200;
function seenChatsOf(db: Database, s: AssignmentRow, filters: WaitFilter[]) {
  const chats = new Set(filters.flatMap((f) => f.chat ?? []));
  if (chats.size === 0) {
    return {};
  }
  const recent = newestChatEventPayloadsOf(db, s.id, SEEN_EVENTS).map((r) => {
    const parsed: unknown = JSON.parse(r.payload);
    return ChatEventPayload.safeParse(parsed).data ?? {};
  });
  const seen: AgentRead["chatsSeen"] = {};
  for (const chat of chats) {
    const e = recent.find((x) => x.chat === chat);
    if (e) {
      seen[chat] = { name: e.chatName ?? null, source: e.source ?? null };
    }
  }
  return seen;
}

const headOf = (s: string): string => s.split("\n")[0]?.slice(0, 160) ?? "";

const isVisibleAgent = (a: Pick<AgentRow, "role">): boolean =>
  a.role !== "reminders" &&
  a.role !== "peers" &&
  a.role !== "plugin_chat" &&
  a.role !== "host_update";

/** What shows amber for `a` on its assignment `s` (`AgentNow.amber`): nothing unless it is active. */
function amberOf(
  a: AgentRow,
  s: AssignmentRow,
  last: TurnRow | undefined,
  open: TurnRow | null,
  dropped: number,
  now: number
): string[] {
  const f = flagsOf(agentWaitOf(a, s), open, dropped, now);
  return a.status === "active"
    ? [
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
): string | null =>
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
    isForWakes,
    last,
    now,
    status,
  }: {
    isForWakes: boolean;
    last: TurnRow | undefined;
    now: number;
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
      matterTitle: undefined,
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
  const open =
    last && !(typeof last.ended_at === "string" && last.ended_at.length > 0)
      ? last
      : null;
  const line = quietLineOf(db, s.id);
  const filters = filtersOf(s);
  const storedMatter =
    s.matter_id !== null && s.matter_id !== ""
      ? readMatterById(readMergedInto()(s.matter_id))
      : undefined;
  return {
    amber: amberOf(a, s, last, open, dropped, now),
    assignment: s.id,
    chatsSeen:
      isForWakes && status === "waiting" ? seenChatsOf(db, s, filters) : {},
    doing: line?.doing ?? null,
    eta: line?.eta ?? null,
    filters,
    matterId: s.matter_id,
    matterTitle: storedMatter ? titleOfMatter(storedMatter) : undefined,
    notes: storedMatter ? headOf(renderMatterDocument(storedMatter)) : "",
    notStarted: s.why_not_started,
    wait: waitOf(a, s),
  };
}

/** What every agent's read takes from beyond its rows, read once per call: why each runtime can't run (`runtime_block`). */
interface Around {
  blocks: ReturnType<typeof runtimeBlocksOf>;
}
const readAround = (db: Database): Around => ({
  blocks: runtimeBlocksOf(db),
});

/** Agent `a`'s health (`agentHealthOf`) from its read so far and what the call read around it. */
function healthOf(
  db: Database,
  a: AgentRow,
  around: Around,
  now: number,
  f: Pick<HealthFacts, "amber" | "notStarted" | "status">
) {
  const isActive = f.status === "running" || f.status === "waiting";
  const cannotRun = readCannotRun(db, a.id);
  return agentHealthOf(
    {
      ...f,
      cannotRun: cannotRun?.toldAt === undefined ? null : cannotRun.reason,
      failedInARow: failedInARowOf(db, a.id),
      runtime: a.runtime,
      runtimeBlock: around.blocks[a.runtime],
      waitingSince: isActive ? waitingSinceOf(db, a.id) : undefined,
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
  if (m === null || m.to_runtime === null || m.to_runtime === "") {
    return undefined;
  }
  const p = movePhaseOf(db, m);
  const waiting = p.phase === "starting" && isWaitingSwitch(db, m, agentId);
  const phase: AgentSwitchPhase = waiting ? "waiting" : p.phase;
  const settledAt = waiting ? m.moved_at : p.at;
  if (
    phase !== "starting" &&
    settledAt !== null &&
    settledAt !== "" &&
    now - at(settledAt) > HOUR
  ) {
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
  const last = latestTurnOfAgent(db, a.id);
  const waiting =
    last && (last.ended_at === null || last.ended_at === "")
      ? "running"
      : "waiting";
  const status = a.status === "active" ? waiting : a.status;
  const { matterTitle, ...subject } = subjectPartOf(
    db,
    a,
    on ?? currentAssignmentOf(db, a.id) ?? undefined,
    { isForWakes, last, now, status }
  );
  const runtimeSwitch = switchOf(db, a.id, now);
  const selection = runSelectionOf(a, undefined, { db, id: a.id });
  return {
    ...subject,
    branch: readBranch(a.folder),
    health: healthOf(db, a, around, now, {
      amber: subject.amber,
      notStarted: subject.notStarted,
      status,
    }),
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
    model: selection.model,
    options: selection.options ?? null,
    outcome: a.outcome,
    role: a.role,
    runtime: a.runtime,
    status,
    statusSince: statusSinceOf(a, status, last),
    ...(runtimeSwitch ? { switch: runtimeSwitch } : {}),
    title: agentLabelOf(
      a,
      matterTitle,
      otherMatterCountOf(db, a.id, subject.matterId)
    ),
  };
}

/** How many stopped or recently ended agents `agentsNow` lists. */
const MAX_PAST = 50;

/**
 * Every registered agent worth showing: the active ones (up to `MAX_ACTIVE`), the newest stopped ones (50 at most),
 * and those ended in the last 7 days (50 at most; a handed-over agent is not listed: its successor is). `isForWakes`
 * also reads what only `wakesOn` needs (the chats a waiting agent has seen).
 */
export function agentsNow(db: Database, now: number, isForWakes = false) {
  const rows = [
    ...activeAgents(db),
    ...stoppedAgents(db, MAX_PAST),
    ...agentsEndedSince(db, new Date(now - 7 * DAY).toISOString(), MAX_PAST),
  ];
  const around = readAround(db);
  // Reserved agents (`reminders`, `peers`) are internal and never shown on his agent list.
  return rows
    .filter(isVisibleAgent)
    .map((a) => nowOf(db, a, now, isForWakes, around));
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
  const around = readAround(db);
  return rows
    .filter((r) => {
      if (!isVisibleAgent(r) || seen.has(r.id)) {
        return false;
      }
      seen.add(r.id);
      return true;
    })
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
