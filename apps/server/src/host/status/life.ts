import { statSync } from "node:fs";

import { cached } from "../../core/cached";
import { clock } from "../../core/clock";
import type { Run } from "../../memory/runs/run-log";
import { latestRuns, PROCESSING_RUNS } from "../../memory/runs/run-log";
import {
  MAX_ATTEMPTS,
  nextNight,
  readState,
  scheduleAt,
} from "../../memory/runs/schedule";
import { processingSince } from "../../memory/store/memory-lock";
import { INDEX } from "../../memory/store/memory-paths";
import { keptStores, listening } from "../../memory/units/sources";
import { readVoiceServerStatus } from "../../voice-server/voice-server-status";
import { hasParkedMarker } from "../backups/move-lease";
import { readBackup } from "../health/backup-status";
import { DECLARED_JOBS, readJobStatuses } from "../health/job-status";
import { safe } from "../health/safe-read";
import { isWatcherPolling, readWatcherHealth } from "../health/watcher-health";
import { lastCopied } from "../processes/archive";

// Life's status, for the status snapshot, the connector and `bun life status`: whether it works, how fresh its memory is
// and what runs next, from the runs (memory/runs/run-log.ts), the archive's copies and the watcher's health.

/** Each archive store's last copy (`lastCopied`), by store name. */
const copiedByStore = (): Record<string, string | null> =>
  Object.fromEntries(keptStores().map((s) => [s.name, lastCopied(s)]));
/** When a SQLite file last changed, its write-ahead log included (written before the file); null: no file. */
function dbTime(path: string) {
  const ms = Math.max(
    ...[path, `${path}-wal`].map(
      (p) => statSync(p, { throwIfNoEntry: false })?.mtimeMs ?? 0
    )
  );
  return ms ? new Date(ms).toISOString() : null;
}
/** How far back `read_life_status` looks in derived/log for the last runs of each kind. */
const STATUS_DAYS = 7;
/** The latest run of a step, and the latest that succeeded and failed, within what `read_life_status` read. */
function lastOf(list: Run[], step: string) {
  const mine = list.filter((r) => r.step === step);
  return {
    lastFailed: mine.find((r) => r.outcome === "failed") ?? null,
    lastOk: mine.find((r) => r.outcome === "ok") ?? null,
    latest: mine[0] ?? null,
  };
}
/**
 * Is Life working, how fresh is its memory, and what runs next. Four clocks, kept apart: capture (the watcher folds
 * the voice server in as it arrives; the archive copies chats), extraction (nightly), consolidation
 * (pages: nightly) and the index (rebuilt by the watcher on any change from the voice server and by every processing run: a new index is not new memory).
 * A missing record is "unknown", never healthy.
 */
export const watcherStateOf = (
  health: ReturnType<typeof readWatcherHealth>,
  isListening: boolean,
  now: number
): Record<string, unknown> => {
  if (!isListening) {
    return { state: "off" };
  }
  return health
    ? { ...health, state: isWatcherPolling(health, now) ? "ok" : "not-polling" }
    : { state: "unknown" };
};

/**
 * Each phone's newest heartbeat as the voice server holds it (`/status/live`, under the snapshot's cache key), newest
 * first: its model, when it reported, the Pendant pages it still holds, and why speech may be late (`uploads`); none
 * before any heartbeat, the error when the voice server can't be read. Data only: the reader judges it.
 */
export async function readPhoneStatuses() {
  const live = await cached("voice-server", 30_000, () =>
    safe(readVoiceServerStatus)
  );
  if (!live.ok) {
    return { error: live.error };
  }
  return (live.value.phoneHeartbeats ?? []).map((beat) => ({
    backlog: beat.backlog ?? null,
    model: beat.build?.device ?? null,
    observedAt: beat.observedAt ?? null,
    uploads: beat.uploads ?? null,
  }));
}

export async function lifeStatus(now = clock()) {
  // Started first: a slow voice server never holds up the local reads.
  const phones = readPhoneStatuses();
  const health = readWatcherHealth();
  const lock = processingSince();
  // Read the system's current zone even when this long-running process started in another one.
  const tick = scheduleAt(now);
  const night = readState(tick);
  const list = await latestRuns(STATUS_DAYS, lock);
  const running = list.filter((r) => r.outcome === "running");
  const watcher = watcherStateOf(health, listening(), now.getTime());
  return {
    backup: readBackup() ?? null,
    capture: {
      archive: copiedByStore(),
      // The key keeps its name for the status reads' contract: the verdicts are the episodes step's since 18 Oct.
      lastTriage: lastOf(list, "memory.episodes").latest?.result ?? null,
      phones: await phones,
      voiceOkAt: health?.lastOkAt ?? null,
    },
    consolidation: lastOf(list, "memory.pages"),
    extraction: lastOf(list, "memory.extract"),
    indexBuiltAt: dbTime(INDEX),
    jobs: readJobStatuses(now.getTime()),
    lookbackDays: STATUS_DAYS,
    moveParked: hasParkedMarker(),
    nightly: {
      ...lastOf(list, "memory.nightly"),
      maxAttempts: MAX_ATTEMPTS,
      next: nextNight(tick, night),
      state: night ?? "unknown",
    },
    observedAt: now.toISOString(),
    processing: lock
      ? {
          processingRun:
            running.find((r) => PROCESSING_RUNS.has(r.step))?.id ?? null,
          // The step the processing run last entered (`trackProcessingSteps`, run.ts), else the step running (runs from before 21 Oct).
          processingStep:
            running
              .find((r) => PROCESSING_RUNS.has(r.step))
              ?.processingSteps?.at(-1) ??
            running.find((r) => !PROCESSING_RUNS.has(r.step))?.step ??
            null,
          since: lock.toISOString(),
          state: "running",
        }
      : { state: "idle" },
    timeZone: tick.zone,
    watcher,
  };
}

/** A run without the ids of its steps (`read_processing_runs` lists every one). */
const shortRun = (run: Run | null) => {
  if (!run) {
    return null;
  }
  const { children: _, ...rest } = run;
  return rest;
};

const shortRuns = <T extends ReturnType<typeof lastOf>>({
  lastFailed,
  lastOk,
  latest,
  ...rest
}: T) => ({
  ...rest,
  lastFailed: shortRun(lastFailed),
  lastOk: shortRun(lastOk),
  latest: shortRun(latest),
});

/** The declared jobs this install runs: a source's own jobs only when it keeps that source. */
export const expectedJobs = (stores = keptStores()) => {
  const own = new Set(
    stores.flatMap((s) => [
      `archive.${s.name}`,
      ...(s.messaging?.inPlace ? [`chat-sync.in-place.${s.name}`] : []),
    ])
  );
  return DECLARED_JOBS.filter(
    (name) => !/^(archive|chat-sync\.in-place)\./u.test(name) || own.has(name)
  );
};

/**
 * `lifeStatus()` naming only what needs a look, for an agent's context: the jobs running, stuck or failing in full,
 * those off or `unknown` (expected, with no record, never healthy) by name, those whose last run succeeded counted,
 * and runs without their steps.
 */
export function briefLifeStatus(
  status: Awaited<ReturnType<typeof lifeStatus>>,
  expected = expectedJobs()
) {
  const { jobs, consolidation, extraction, nightly, ...rest } = status;
  return {
    ...rest,
    consolidation: shortRuns(consolidation),
    extraction: shortRuns(extraction),
    jobs: {
      needLook: jobs.filter((j) => j.state !== "ok" && j.state !== "off"),
      off: jobs.filter((j) => j.state === "off").map((j) => j.name),
      ok: jobs.filter((j) => j.state === "ok").length,
      unknown: expected.filter((name) => !jobs.some((j) => j.name === name)),
    },
    nightly: shortRuns(nightly),
  };
}

/** `read_life_status`'s answer: what needs a look, or with `full` everything. */
export async function readStatusAnswer(full?: boolean) {
  const status = await lifeStatus();
  return full === true ? status : briefLifeStatus(status);
}
