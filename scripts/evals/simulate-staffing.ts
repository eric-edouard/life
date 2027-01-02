import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { z } from "zod";

// `bun scripts/evals/simulate-staffing.ts [--since 2026-12-28T00:00:00.000Z] [--owned-project <id> ...]`
// No model calls. Feeds recorded worker events and turn durations through any staffing choice function
// (default: old recorded worker assignment vs new rule: one worker per matter, one per owned project)
// and reports waits behind unrelated matters, waits inside a project, and peak concurrent turns.

export interface StaffedTurnEvent {
  arrivedAtMs: number;
  cause: string;
  durationMs: number;
  id: string;
  matterId: string | null;
  projects: string[];
  recordedAgentId: string;
}

/** Chooses which serialized worker slot runs `ev` (one turn at a time per slot). */
export type WorkerChoiceFn = (ev: StaffedTurnEvent) => string;

/** Old staffing rule: whatever recorded worker took the turn (including `pool[0]` piling). */
export const oldStaffingChoice: WorkerChoiceFn = (ev) => ev.recordedAgentId;

/**
 * Plain model of Lane A's staffing rule:
 * - A matter tagged with exactly one owned project goes to that project's lasting owner.
 * - Otherwise (no project, unowned project, or multiple projects), it gets its own worker per matter.
 */
export const newStaffingChoiceOf =
  (ownedProjects: ReadonlySet<string>): WorkerChoiceFn =>
  (ev) => {
    if (ev.projects.length === 1) {
      const proj = ev.projects[0];
      if (proj !== undefined && proj !== "" && ownedProjects.has(proj)) {
        return `project:${proj}`;
      }
    }
    return `matter:${ev.matterId ?? ev.id}`;
  };

export interface WaitStats {
  count: number;
  maxSec: number;
  p50Sec: number;
  p90Sec: number;
}

export interface SimulationSummary {
  maxConcurrentTurns: number;
  overallWait: WaitStats;
  totalTurns: number;
  waitBehindSameMatter: WaitStats;
  waitBehindSameProject: WaitStats;
  waitBehindUnrelated: WaitStats;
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

/** Runs discrete-event staffing simulation over `events` using `chooseWorker`. Pure. */
export function simulateStaffing(
  events: readonly StaffedTurnEvent[],
  chooseWorker: WorkerChoiceFn
): SimulationSummary {
  const ordered = [...events].toSorted((a, b) => a.arrivedAtMs - b.arrivedAtMs);

  interface SlotState {
    busyUntilMs: number;
    lastMatterId: string | null;
    lastProjects: string[];
  }
  const slots = new Map<string, SlotState>();
  const intervals: { at: number; delta: -1 | 1 }[] = [];

  const overallWaits: number[] = [];
  const unrelatedWaits: number[] = [];
  const sameProjectWaits: number[] = [];
  const sameMatterWaits: number[] = [];

  for (const ev of ordered) {
    const slotKey = chooseWorker(ev);
    const prev = slots.get(slotKey);
    const startMs = prev
      ? Math.max(ev.arrivedAtMs, prev.busyUntilMs)
      : ev.arrivedAtMs;
    const waitMs = startMs - ev.arrivedAtMs;
    const endMs = startMs + Math.max(1000, ev.durationMs);

    overallWaits.push(waitMs);
    if (waitMs > 0 && prev) {
      const sameMatter =
        ev.matterId !== null && prev.lastMatterId === ev.matterId;
      const sameProject = ev.projects.some((p) =>
        prev.lastProjects.includes(p)
      );
      if (sameMatter) {
        sameMatterWaits.push(waitMs);
      } else if (sameProject) {
        sameProjectWaits.push(waitMs);
      } else {
        unrelatedWaits.push(waitMs);
      }
    }

    slots.set(slotKey, {
      busyUntilMs: endMs,
      lastMatterId: ev.matterId,
      lastProjects: ev.projects,
    });
    intervals.push({ at: startMs, delta: 1 }, { at: endMs, delta: -1 });
  }

  // Sweep line for peak concurrent turns (process endings before starts at identical timestamps).
  intervals.sort((a, b) => (a.at !== b.at ? a.at - b.at : a.delta - b.delta));
  let cur = 0;
  let maxConcurrentTurns = 0;
  for (const pt of intervals) {
    cur += pt.delta;
    if (cur > maxConcurrentTurns) {
      maxConcurrentTurns = cur;
    }
  }

  return {
    maxConcurrentTurns,
    overallWait: statsOf(overallWaits),
    totalTurns: ordered.length,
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

/** Reads `matterId -> projects[]` from the owner's `memory/matter-log.jsonl` (read-only). */
function readMatterProjects(dataDir = OWNER_DATA_DIR): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const path = join(dataDir, "memory", "matter-log.jsonl");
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

/**
 * Loads recorded worker turns since `sinceIso` from `agent-service.sqlite` (read-only).
 * Matches each turn to the events consumed when that turn started (`event.consumed_at`
 * within [started_at - 5s, started_at + 10s]) so the simulation uses real event arrival times.
 */
export function loadRecordedWorkerEvents(
  sinceIso = "2026-12-28T00:00:00.000Z",
  stateDir = LIFE_STATE_DIR,
  dataDir = OWNER_DATA_DIR
): StaffedTurnEvent[] {
  const matterProjects = readMatterProjects(dataDir);
  const dbPath = join(stateDir, "agent-service", "agent-service.sqlite");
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
                     AND abs((julianday(e.consumed_at) - julianday(t.started_at)) * 86400) <= 15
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
        cause: r.cause,
        durationMs: Math.max(1000, endMs - startMs),
        id: `turn_${r.id}`,
        matterId: r.matter_id,
        projects:
          r.matter_id !== null ? (matterProjects.get(r.matter_id) ?? []) : [],
        recordedAgentId: r.agent_id,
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

  const oldSim = simulateStaffing(events, oldStaffingChoice);
  const newSim = simulateStaffing(events, newStaffingChoiceOf(ownedSet));
  const newPerMatterOnly = simulateStaffing(
    events,
    newStaffingChoiceOf(new Set())
  );

  process.stdout.write(
    `${JSON.stringify(
      {
        newPerMatterOnly,
        newWithProjectOwners: newSim,
        old: oldSim,
        ownedProjectCount: ownedSet.size,
        since,
        totalEvents: events.length,
      },
      null,
      2
    )}\n`
  );
}
