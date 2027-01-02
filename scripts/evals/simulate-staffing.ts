import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { z } from "zod";

// `bun scripts/evals/simulate-staffing.ts [--since 2026-12-28T00:00:00.000Z] [--owned-project <id> ...]`
// No model calls. Feeds recorded worker events and turn durations through any staffing choice function
// (default: old recorded worker assignment vs new rule: one worker per matter, one per owned project)
// and reports real recorded waits beside simulated waits behind unrelated matters, behind same project,
// and peak concurrent turns.

export const NEW_RULE_MAX_P90_WAIT_SEC = 300;
export const NEW_RULE_MAX_CONCURRENT_TURNS = 8;

export interface StaffedTurnEvent {
  arrivedAtMs: number;
  /** Work of no matter still runs one turn at a time. */
  assignmentId?: string;
  cause: string;
  durationMs: number;
  id: string;
  matterId: string | null;
  projects: string[];
  recordedAgentId: string;
  recordedEndMs?: number;
  recordedStartMs?: number;
}

/** Chooses which serialized worker slot runs `ev` (one turn at a time per slot). */
export type WorkerChoiceFn = (ev: StaffedTurnEvent) => string;

/** Old staffing rule: whatever recorded worker took the turn (including `pool[0]` piling). */
export const oldStaffingChoice: WorkerChoiceFn = (ev) => ev.recordedAgentId;

/**
 * Plain model of Lane A's staffing rule:
 * - A matter whose projects have exactly one lasting owner goes to that project's lasting owner.
 * - Otherwise (no project, none owned, or several owned), it gets its own worker per matter.
 */
export const newStaffingChoiceOf =
  (ownedProjects: ReadonlySet<string>): WorkerChoiceFn =>
  (ev) => {
    const owned = [...new Set(ev.projects)].filter((p) => ownedProjects.has(p));
    if (owned.length === 1) {
      return `project:${owned[0]}`;
    }
    return `matter:${ev.matterId ?? ev.assignmentId ?? ev.id}`;
  };

export interface WaitStats {
  count: number;
  maxSec: number;
  p50Sec: number;
  p90Sec: number;
}

export interface SimulationSummary {
  allTurnsP90WaitSec: number;
  gate?: {
    maxConcurrentTurnsOk: boolean;
    p90WaitSecOk: boolean;
    pass: boolean;
    sameProjectP90Ok: boolean;
  };
  maxConcurrentTurns: number;
  overallWait: WaitStats;
  totalTurns: number;
  waitBehindSameMatter: WaitStats;
  waitBehindSameProject: WaitStats;
  waitBehindUnrelated: WaitStats;
}

interface SlotTurn {
  endMs: number;
  id: string;
  matterId: string | null;
  projects: string[];
  startMs: number;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return sorted[idx] ?? 0;
}

function statsOf(waitsMs: readonly number[]): WaitStats {
  const positive = waitsMs.filter((w) => w > 0).toSorted((a, b) => a - b);
  return {
    count: positive.length,
    maxSec: Number(((positive.at(-1) ?? 0) / 1000).toFixed(1)),
    p50Sec: Number((percentile(positive, 50) / 1000).toFixed(1)),
    p90Sec: Number((percentile(positive, 90) / 1000).toFixed(1)),
  };
}

/** Classifies a wait by EVERY turn that ran on the same slot during `[arrivedAtMs, startMs)`. */
function classifyWaitByBlockers(
  ev: StaffedTurnEvent,
  blockers: readonly SlotTurn[]
): "sameMatter" | "sameProject" | "unrelated" {
  let sawSameProject = false;
  for (const b of blockers) {
    const sameMatter = ev.matterId !== null && b.matterId === ev.matterId;
    if (sameMatter) {
      continue;
    }
    const sameProject = ev.projects.some((p) => b.projects.includes(p));
    if (sameProject) {
      sawSameProject = true;
    } else {
      return "unrelated";
    }
  }
  return sawSameProject ? "sameProject" : "sameMatter";
}

function peakConcurrencyOf(intervals: { at: number; delta: -1 | 1 }[]): number {
  // Process endings before starts at identical timestamps.
  intervals.sort((a, b) => (a.at !== b.at ? a.at - b.at : a.delta - b.delta));
  let cur = 0;
  let max = 0;
  for (const pt of intervals) {
    cur += pt.delta;
    if (cur > max) {
      max = cur;
    }
  }
  return max;
}

export function evaluateNewRuleGate(summary: SimulationSummary) {
  const p90WaitSecOk = summary.allTurnsP90WaitSec <= NEW_RULE_MAX_P90_WAIT_SEC;
  const sameProjectP90Ok =
    summary.waitBehindSameProject.p90Sec <= NEW_RULE_MAX_P90_WAIT_SEC;
  const maxConcurrentTurnsOk =
    summary.maxConcurrentTurns <= NEW_RULE_MAX_CONCURRENT_TURNS;
  return {
    maxConcurrentTurnsOk,
    p90WaitSecOk,
    pass: p90WaitSecOk && sameProjectP90Ok && maxConcurrentTurnsOk,
    sameProjectP90Ok,
  };
}

/** Runs discrete-event staffing simulation over `events` using `chooseWorker`. Pure. */
export function simulateStaffing(
  events: readonly StaffedTurnEvent[],
  chooseWorker: WorkerChoiceFn
): SimulationSummary {
  const ordered = [...events].toSorted((a, b) => a.arrivedAtMs - b.arrivedAtMs);

  const slotTurns = new Map<string, SlotTurn[]>();
  const intervals: { at: number; delta: -1 | 1 }[] = [];

  const overallWaits: number[] = [];
  const unrelatedWaits: number[] = [];
  const sameProjectWaits: number[] = [];
  const sameMatterWaits: number[] = [];

  for (const ev of ordered) {
    const slotKey = chooseWorker(ev);
    const history = slotTurns.get(slotKey) ?? [];
    const last = history.at(-1);
    const startMs = last
      ? Math.max(ev.arrivedAtMs, last.endMs)
      : ev.arrivedAtMs;
    const waitMs = startMs - ev.arrivedAtMs;
    const endMs = startMs + Math.max(1000, ev.durationMs);

    overallWaits.push(waitMs);
    if (waitMs > 0) {
      const blockers = history.filter(
        (t) => t.endMs > ev.arrivedAtMs && t.startMs < startMs
      );
      const kind = classifyWaitByBlockers(ev, blockers);
      if (kind === "unrelated") {
        unrelatedWaits.push(waitMs);
      } else if (kind === "sameProject") {
        sameProjectWaits.push(waitMs);
      } else {
        sameMatterWaits.push(waitMs);
      }
    }

    history.push({
      endMs,
      id: ev.id,
      matterId: ev.matterId,
      projects: ev.projects,
      startMs,
    });
    slotTurns.set(slotKey, history);
    intervals.push({ at: startMs, delta: 1 }, { at: endMs, delta: -1 });
  }

  const allSorted = [...overallWaits].toSorted((a, b) => a - b);
  return {
    allTurnsP90WaitSec: Number((percentile(allSorted, 90) / 1000).toFixed(1)),
    maxConcurrentTurns: peakConcurrencyOf(intervals),
    overallWait: statsOf(overallWaits),
    totalTurns: ordered.length,
    waitBehindSameMatter: statsOf(sameMatterWaits),
    waitBehindSameProject: statsOf(sameProjectWaits),
    waitBehindUnrelated: statsOf(unrelatedWaits),
  };
}

/**
 * Computes real recorded waits (from `arrivedAtMs` to `recordedStartMs`) classified by
 * every recorded turn that ran on the same agent slot during `[arrivedAtMs, recordedStartMs)`.
 */
export function computeRecordedWaits(
  events: readonly StaffedTurnEvent[]
): SimulationSummary {
  const byAgent = new Map<string, SlotTurn[]>();
  const intervals: { at: number; delta: -1 | 1 }[] = [];

  for (const ev of events) {
    const startMs = ev.recordedStartMs ?? ev.arrivedAtMs;
    const endMs = ev.recordedEndMs ?? startMs + Math.max(1000, ev.durationMs);
    const list = byAgent.get(ev.recordedAgentId) ?? [];
    list.push({
      endMs,
      id: ev.id,
      matterId: ev.matterId,
      projects: ev.projects,
      startMs,
    });
    byAgent.set(ev.recordedAgentId, list);
    intervals.push({ at: startMs, delta: 1 }, { at: endMs, delta: -1 });
  }

  const overallWaits: number[] = [];
  const unrelatedWaits: number[] = [];
  const sameProjectWaits: number[] = [];
  const sameMatterWaits: number[] = [];

  for (const ev of events) {
    const startMs = ev.recordedStartMs ?? ev.arrivedAtMs;
    const waitMs = Math.max(0, startMs - ev.arrivedAtMs);
    if (waitMs <= 0) {
      continue;
    }
    const agentTurns = byAgent.get(ev.recordedAgentId) ?? [];
    const blockers = agentTurns.filter(
      (t) => t.id !== ev.id && t.endMs > ev.arrivedAtMs && t.startMs < startMs
    );
    if (blockers.length === 0) {
      continue;
    }
    overallWaits.push(waitMs);
    const kind = classifyWaitByBlockers(ev, blockers);
    if (kind === "unrelated") {
      unrelatedWaits.push(waitMs);
    } else if (kind === "sameProject") {
      sameProjectWaits.push(waitMs);
    } else {
      sameMatterWaits.push(waitMs);
    }
  }

  const allRecordedWaits = events.map((ev) => {
    const startMs = ev.recordedStartMs ?? ev.arrivedAtMs;
    const waitMs = Math.max(0, startMs - ev.arrivedAtMs);
    if (waitMs <= 0) return 0;
    const agentTurns = byAgent.get(ev.recordedAgentId) ?? [];
    const hasBlocker = agentTurns.some(
      (t) => t.id !== ev.id && t.endMs > ev.arrivedAtMs && t.startMs < startMs
    );
    return hasBlocker ? waitMs : 0;
  });
  const allSorted = [...allRecordedWaits].toSorted((a, b) => a - b);
  return {
    allTurnsP90WaitSec: Number((percentile(allSorted, 90) / 1000).toFixed(1)),
    maxConcurrentTurns: peakConcurrencyOf(intervals),
    overallWait: statsOf(overallWaits),
    totalTurns: events.length,
    waitBehindSameMatter: statsOf(sameMatterWaits),
    waitBehindSameProject: statsOf(sameProjectWaits),
    waitBehindUnrelated: statsOf(unrelatedWaits),
  };
}

const MatterLogRow = z.looseObject({
  id: z.string().optional(),
  matter: z.string().optional(),
  matterId: z.string().optional(),
  projects: z.string().array().optional(),
});

const WorkerTurnRow = z.object({
  agent_id: z.string(),
  assignment_id: z.string(),
  cause: z.string(),
  earliest_event_at: z.string().nullable(),
  ended_at: z.string(),
  id: z.number(),
  matter_id: z.string().nullable(),
  started_at: z.string(),
});

/** Resolves the live Life data dir if the default `OWNER_DATA_DIR` lacks `memory/matter-log.jsonl`. */
function resolveLiveDataDir(dataDir: string): string {
  if (existsSync(join(dataDir, "memory", "matter-log.jsonl"))) {
    return dataDir;
  }
  const appSupport = join(
    homedir(),
    "Library",
    "Application Support",
    "Life",
    "data"
  );
  if (existsSync(join(appSupport, "memory", "matter-log.jsonl"))) {
    return appSupport;
  }
  return dataDir;
}

/** Reads `matterId -> projects[]` from the owner's `memory/matter-log.jsonl` (read-only). */
function readMatterProjects(dataDir = OWNER_DATA_DIR): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const path = join(resolveLiveDataDir(dataDir), "memory", "matter-log.jsonl");
  if (!existsSync(path)) {
    return map;
  }
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) {
      continue;
    }
    try {
      const parsed = MatterLogRow.safeParse(JSON.parse(line));
      if (!parsed.success) {
        continue;
      }
      const id = parsed.data.matterId ?? parsed.data.id ?? parsed.data.matter;
      if (id !== undefined && id !== "" && parsed.data.projects !== undefined) {
        map.set(id, parsed.data.projects);
      }
    } catch {
      // Skip malformed line.
    }
  }
  return map;
}

/** Resolves the live Life state dir if the default checkout `LIFE_STATE_DIR` lacks `agent-service.sqlite`. */
function resolveLiveStateDir(stateDir: string): string {
  if (existsSync(join(stateDir, "agent-service", "agent-service.sqlite"))) {
    return stateDir;
  }
  const appSupport = join(
    homedir(),
    "Library",
    "Application Support",
    "Life",
    "state"
  );
  if (existsSync(join(appSupport, "agent-service", "agent-service.sqlite"))) {
    return appSupport;
  }
  return stateDir;
}

/**
 * Loads recorded worker turns since `sinceIso` from `agent-service.sqlite` (read-only).
 * Matches each turn to the events it consumed (`event.consumed_at` is stamped when the turn ends,
 * so `e.consumed_at BETWEEN t.started_at AND t.ended_at + 5s`) so the simulation uses real arrival times.
 */
export function loadRecordedWorkerEvents(
  sinceIso = "2026-12-28T00:00:00.000Z",
  stateDir = LIFE_STATE_DIR,
  dataDir = OWNER_DATA_DIR
): StaffedTurnEvent[] {
  const matterProjects = readMatterProjects(dataDir);
  const resolvedStateDir = resolveLiveStateDir(stateDir);
  const dbPath = join(
    resolvedStateDir,
    "agent-service",
    "agent-service.sqlite"
  );
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = WorkerTurnRow.array().parse(
      db
        .query(
          `SELECT t.id, t.agent_id, t.assignment_id, t.cause,
                  coalesce(t.matter_id, asg.matter_id) as matter_id,
                  t.started_at, t.ended_at,
                  (SELECT min(e.received_at)
                   FROM event e
                   WHERE e.assignment_id = t.assignment_id
                     AND e.consumed_at IS NOT NULL
                     AND e.consumed_at >= t.started_at
                     AND julianday(e.consumed_at) <= julianday(t.ended_at) + (5.0 / 86400.0)
                     AND e.received_at <= t.started_at
                  ) as earliest_event_at
           FROM turn t
           JOIN agent a ON a.id = t.agent_id
           LEFT JOIN assignment asg ON asg.id = t.assignment_id
           WHERE a.role IS NULL
             AND t.started_at >= ?
             AND t.ended_at IS NOT NULL
           ORDER BY t.started_at ASC`
        )
        .all(sinceIso)
    );

    return rows.map((r) => {
      const startMs = Date.parse(r.started_at);
      const endMs = Date.parse(r.ended_at);
      const eventMs =
        r.earliest_event_at !== null
          ? Date.parse(r.earliest_event_at)
          : startMs;
      // Ignore stale events received > 2h before turn start (e.g. parked overnight / paused agent).
      const arrivedAtMs =
        eventMs < startMs && startMs - eventMs <= 2 * 3_600_000
          ? eventMs
          : startMs;
      return {
        arrivedAtMs,
        assignmentId: r.assignment_id,
        cause: r.cause,
        durationMs: Math.max(1000, endMs - startMs),
        id: `turn_${r.id}`,
        matterId: r.matter_id,
        projects:
          r.matter_id !== null ? (matterProjects.get(r.matter_id) ?? []) : [],
        recordedAgentId: r.agent_id,
        recordedEndMs: endMs,
        recordedStartMs: startMs,
      };
    });
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  let since = "2026-12-28T00:00:00.000Z";
  const owned = new Set<string>();
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const next = argv[i + 1];
    if (argv[i] === "--since" && next !== undefined && next !== "") {
      since = next;
      i++;
    } else if (
      argv[i] === "--owned-project" &&
      next !== undefined &&
      next !== ""
    ) {
      owned.add(next);
      i++;
    }
  }

  const events = loadRecordedWorkerEvents(since);
  const allProjects = new Set<string>();
  for (const ev of events) {
    for (const p of ev.projects) {
      allProjects.add(p);
    }
  }
  const ownedSet = owned.size > 0 ? owned : allProjects;

  const recorded = computeRecordedWaits(events);
  const oldSim = simulateStaffing(events, oldStaffingChoice);
  const newSimRaw = simulateStaffing(events, newStaffingChoiceOf(ownedSet));
  const newSim = { ...newSimRaw, gate: evaluateNewRuleGate(newSimRaw) };
  const newPerMatterRaw = simulateStaffing(
    events,
    newStaffingChoiceOf(new Set())
  );
  const newPerMatterOnly = {
    ...newPerMatterRaw,
    gate: evaluateNewRuleGate(newPerMatterRaw),
  };

  process.stdout.write(
    `${JSON.stringify(
      {
        newPerMatterOnly,
        newWithProjectOwners: newSim,
        old: oldSim,
        ownedProjectCount: ownedSet.size,
        recorded,
        since,
        totalEvents: events.length,
      },
      null,
      2
    )}\n`
  );
}
