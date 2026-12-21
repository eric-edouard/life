// Scheduling and bounded pending queue for speaker excerpt extraction (excerpts.ts).
// Priority carries no identity authority: it decides only when and on which queue a job runs.

import { realTime } from "@life/server/src/core/clock";
import { ASK_JOIN_GAP_MS } from "@life/server/src/core/quiet";
import type { Db } from "@voice/db";

import { recognize } from "../speakers/index";
import type { ExcerptJobMeta } from "../store/index";
import {
  holdingConversations,
  jobsSharingLiveConversation,
  readExcerptJob,
  readFollowingSampledPeers,
  readPrecedingWakePeers,
  record,
  reportError,
  sampledTurnIndexes,
} from "../store/index";

export type ExcerptPriority = "continuation" | "ordinary" | "wake";
export type BusyReason = "identity_busy" | "job_busy";
export type CutOutcome =
  | { kind: "done"; stored: number }
  | { kind: "identity_busy"; priority: ExcerptPriority }
  | { kind: "retry_later" };

export interface ExcerptSamplerOptions {
  interactiveRetryMs?: readonly number[];
  maxPending?: number;
  now?: () => number;
  ordinaryRetryMs?: readonly number[];
  pendingTtlMs?: number;
  schedule?: (fn: () => void, ms: number) => () => void;
}

interface PendingEntry {
  enqueuedAt: number;
  meta: ExcerptJobMeta | null;
  notBefore: number;
  priority: ExcerptPriority;
  retries: number;
  skipRecorded: Set<BusyReason>;
}

const PRIORITY_RANK: Record<ExcerptPriority, number> = {
  continuation: 1,
  ordinary: 0,
  wake: 2,
};

const QUEUE_DEFAULTS = {
  interactiveRetryMs: [1000, 2000, 4000, 5000, 5000, 5000] as readonly number[],
  maxMarkedWakes: 32,
  maxPending: 64,
  ordinaryRetryMs: [3000, 6000, 12_000, 15_000] as readonly number[],
  pendingTtlMs: 120_000,
} as const;

const defaultSchedule = (fn: () => void, ms: number) => {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return () => clearTimeout(timer);
};

// Potential continuation: same source, capture starts at or after the marked job and within the join gap of its speech end.
const followsMarkedWake = (
  candidate: ExcerptJobMeta,
  marked: ExcerptJobMeta
) => {
  if (
    candidate.id === marked.id ||
    candidate.sourceId === null ||
    candidate.sourceId === "" ||
    candidate.sourceId !== marked.sourceId ||
    candidate.captureStart === null ||
    candidate.captureEnd === null ||
    marked.captureStart === null ||
    marked.captureEnd === null
  ) {
    return false;
  }
  const cStart = candidate.captureStart.getTime();
  const cEnd = candidate.captureEnd.getTime();
  const wStart = marked.captureStart.getTime();
  const wEnd = marked.captureEnd.getTime();
  return cStart >= wStart && cEnd >= wEnd && cStart - wEnd <= ASK_JOIN_GAP_MS;
};

// Upgrades a pending entry's priority without resetting its retry budget.
const promote = (entry: PendingEntry, next: ExcerptPriority, at: number) => {
  if (PRIORITY_RANK[next] <= PRIORITY_RANK[entry.priority]) {
    return false;
  }
  const wasOrdinary = entry.priority === "ordinary";
  entry.priority = next;
  if (wasOrdinary && entry.notBefore > at) {
    entry.notBefore = 0;
  }
  return true;
};

export function excerptQueue(
  db: Db,
  {
    isEnabled,
    runCut,
  }: {
    isEnabled: () => boolean;
    runCut: (jobId: string, priority: ExcerptPriority) => Promise<CutOutcome>;
  },
  {
    interactiveRetryMs = QUEUE_DEFAULTS.interactiveRetryMs,
    maxPending = QUEUE_DEFAULTS.maxPending,
    now = realTime,
    ordinaryRetryMs = QUEUE_DEFAULTS.ordinaryRetryMs,
    pendingTtlMs = QUEUE_DEFAULTS.pendingTtlMs,
    schedule = defaultSchedule,
  }: ExcerptSamplerOptions = {}
) {
  const busy = new Map<string, Promise<number | null>>();
  const pending = new Map<string, PendingEntry>();
  const markedWakes = new Map<string, ExcerptJobMeta | null>();
  let interactiveBusy: string | null = null;
  let wakeJob: string | undefined;
  let clearRetry: (() => void) | null = null;
  let retryDueAt: number | null = null;

  const rememberWake = (jobId: string, meta: ExcerptJobMeta | null) => {
    wakeJob = jobId;
    const prev = markedWakes.get(jobId) ?? null;
    markedWakes.delete(jobId);
    markedWakes.set(jobId, meta ?? prev);
    if (markedWakes.size > QUEUE_DEFAULTS.maxMarkedWakes) {
      const oldest = markedWakes.keys().next().value;
      if (oldest !== undefined) {
        markedWakes.delete(oldest);
      }
    }
  };

  // Bounded concurrency: at most one ordinary slot and one interactive slot (never ordinary beside interactive).
  const canStart = (priority: ExcerptPriority) =>
    priority === "ordinary" ? busy.size === 0 : interactiveBusy === null;

  const recordSkipOnce = (
    entry: PendingEntry | undefined,
    jobId: string,
    priority: ExcerptPriority,
    reason: BusyReason
  ) => {
    if (entry?.skipRecorded.has(reason) === true) {
      return;
    }
    entry?.skipRecorded.add(reason);
    record(db, "excerpts.skipped", { job: jobId, priority, reason });
  };

  const pruneStale = (at: number) => {
    for (const [id, entry] of pending) {
      if (at - entry.enqueuedAt >= pendingTtlMs) {
        pending.delete(id);
      }
    }
  };

  const evictIfFull = (incomingPriority: ExcerptPriority, at: number) => {
    if (pending.size < maxPending) {
      return true;
    }
    pruneStale(at);
    if (pending.size < maxPending) {
      return true;
    }
    let victim: [string, PendingEntry] | null = null;
    for (const pair of pending) {
      const rank = PRIORITY_RANK[pair[1].priority];
      const victimRank = victim ? PRIORITY_RANK[victim[1].priority] : 0;
      if (
        victim === null ||
        rank < victimRank ||
        (rank === victimRank && pair[1].enqueuedAt < victim[1].enqueuedAt)
      ) {
        victim = pair;
      }
    }
    if (
      victim === null ||
      PRIORITY_RANK[victim[1].priority] > PRIORITY_RANK[incomingPriority]
    ) {
      return false;
    }
    pending.delete(victim[0]);
    return true;
  };

  const cancelRetryTimer = () => {
    clearRetry?.();
    clearRetry = null;
    retryDueAt = null;
  };

  const scheduleRetry = () => {
    if (pending.size === 0 || !isEnabled()) {
      cancelRetryTimer();
      return;
    }
    const at = now();
    pruneStale(at);
    let earliest = Number.POSITIVE_INFINITY;
    for (const entry of pending.values()) {
      if (entry.notBefore > at && entry.notBefore < earliest) {
        earliest = entry.notBefore;
      }
    }
    if (!Number.isFinite(earliest)) {
      cancelRetryTimer();
      return;
    }
    if (clearRetry !== null && retryDueAt === earliest) {
      return;
    }
    cancelRetryTimer();
    retryDueAt = earliest;
    clearRetry = schedule(
      () => {
        clearRetry = null;
        retryDueAt = null;
        drain();
      },
      Math.max(1, earliest - at)
    );
  };

  const rememberAndPromote = (
    jobId: string,
    wake: ExcerptJobMeta | null,
    at: number
  ) => {
    rememberWake(jobId, wake);
    if (!wake || pending.size === 0) {
      return false;
    }
    const candidates: string[] = [];
    for (const [id, entry] of pending) {
      if (
        entry.priority === "ordinary" &&
        entry.meta !== null &&
        followsMarkedWake(entry.meta, wake)
      ) {
        candidates.push(id);
      }
    }
    if (candidates.length === 0) {
      return false;
    }
    let promoted = false;
    for (const id of jobsSharingLiveConversation(db, wake.id, candidates)) {
      const entry = pending.get(id);
      if (entry && promote(entry, "continuation", at)) {
        promoted = true;
      }
    }
    return promoted;
  };

  const followsRememberedWake = (meta: ExcerptJobMeta) => {
    for (const wake of markedWakes.values()) {
      if (
        wake !== null &&
        followsMarkedWake(meta, wake) &&
        jobsSharingLiveConversation(db, wake.id, [meta.id]).has(meta.id)
      ) {
        return true;
      }
    }
    return false;
  };

  const onIdentityBusy = (
    jobId: string,
    priority: ExcerptPriority,
    spell: PendingEntry | undefined,
    meta: ExcerptJobMeta | null,
    fromSweep: boolean
  ) => {
    const at = now();
    const entry: PendingEntry = spell ?? {
      enqueuedAt: at,
      meta,
      notBefore: 0,
      priority,
      retries: 0,
      skipRecorded: new Set(),
    };
    recordSkipOnce(entry, jobId, priority, "identity_busy");
    if (fromSweep || !isEnabled()) {
      return;
    }
    const promotedInFlight =
      entry.priority === "ordinary" &&
      entry.meta !== null &&
      followsRememberedWake(entry.meta) &&
      promote(entry, "continuation", at);
    const scheduleMs =
      entry.priority === "ordinary" ? ordinaryRetryMs : interactiveRetryMs;
    const waitMs = scheduleMs[entry.retries];
    if (waitMs === undefined || at - entry.enqueuedAt >= pendingTtlMs) {
      return;
    }
    entry.retries += 1;
    entry.notBefore = promotedInFlight ? 0 : at + Math.max(1, waitMs);
    if (evictIfFull(entry.priority, at)) {
      pending.set(jobId, entry);
    }
  };

  const startJob = (
    jobId: string,
    priority: ExcerptPriority,
    spell: PendingEntry | undefined,
    meta: ExcerptJobMeta | null,
    fromSweep: boolean
  ): Promise<number | null> => {
    const run = Promise.withResolvers<number | null>();
    busy.set(jobId, run.promise);
    if (priority !== "ordinary") {
      interactiveBusy = jobId;
    }
    void (async () => {
      try {
        const outcome = await runCut(jobId, priority);
        if (outcome.kind === "done") {
          return outcome.stored;
        }
        if (outcome.kind === "identity_busy") {
          onIdentityBusy(jobId, outcome.priority, spell, meta, fromSweep);
        }
        return null;
      } finally {
        busy.delete(jobId);
        if (interactiveBusy === jobId) {
          interactiveBusy = null;
        }
        drain();
      }
    })().then(run.resolve, run.reject);
    return run.promise;
  };

  const drain = () => {
    if (!isEnabled()) {
      pending.clear();
      cancelRetryTimer();
      return;
    }
    const at = now();
    pruneStale(at);
    while (pending.size > 0) {
      let best: [string, PendingEntry] | null = null;
      for (const pair of pending) {
        const [id, entry] = pair;
        if (busy.has(id) || entry.notBefore > at || !canStart(entry.priority)) {
          continue;
        }
        const rank = PRIORITY_RANK[entry.priority];
        const bestRank = best ? PRIORITY_RANK[best[1].priority] : -1;
        if (
          best === null ||
          rank > bestRank ||
          (rank === bestRank && entry.enqueuedAt < best[1].enqueuedAt)
        ) {
          best = pair;
        }
      }
      if (best === null) {
        break;
      }
      const [id, spell] = best;
      pending.delete(id);
      void startJob(id, spell.priority, spell, spell.meta, false).catch(
        (error: unknown) => reportError(db, "excerpts", error)
      );
    }
    scheduleRetry();
  };

  const enqueue = async (
    jobId: string,
    isWake: boolean,
    fromSweep: boolean
  ): Promise<number | null> => {
    if (!isEnabled()) {
      if (isWake) {
        rememberWake(jobId, null);
      }
      return null;
    }
    const at = now();
    const active = busy.get(jobId);
    if (active) {
      if (isWake && rememberAndPromote(jobId, readExcerptJob(db, jobId), at)) {
        drain();
      }
      return await active;
    }

    const existing = pending.get(jobId);
    if (existing) {
      if (isWake) {
        promote(existing, "wake", at);
        rememberAndPromote(
          jobId,
          existing.meta ?? readExcerptJob(db, jobId),
          at
        );
      }
      const { priority } = existing;
      const ready = fromSweep
        ? priority === "ordinary" || existing.notBefore <= at
        : existing.notBefore <= at;
      if (ready && canStart(priority)) {
        pending.delete(jobId);
        return await startJob(
          jobId,
          priority,
          existing,
          existing.meta,
          fromSweep
        );
      }
      if (ready) {
        recordSkipOnce(existing, jobId, priority, "job_busy");
      }
      scheduleRetry();
      return null;
    }

    const meta = readExcerptJob(db, jobId);
    let priority: ExcerptPriority = "ordinary";
    if (isWake || markedWakes.has(jobId) || meta?.hasWake === true) {
      priority = "wake";
      rememberAndPromote(jobId, meta, at);
    } else if (
      meta !== null &&
      readPrecedingWakePeers(db, meta, ASK_JOIN_GAP_MS, [...markedWakes.keys()])
        .length > 0
    ) {
      priority = "continuation";
    }

    if (canStart(priority)) {
      return await startJob(jobId, priority, undefined, meta, fromSweep);
    }
    if (fromSweep) {
      recordSkipOnce(undefined, jobId, priority, "job_busy");
      return null;
    }
    const entry: PendingEntry = {
      enqueuedAt: at,
      meta,
      notBefore: 0,
      priority,
      retries: 0,
      skipRecorded: new Set(),
    };
    recordSkipOnce(entry, jobId, priority, "job_busy");
    if (evictIfFull(priority, at)) {
      pending.set(jobId, entry);
    }
    return null;
  };

  // A later clean reference can resolve an earlier sampled voice in the same conversation through
  // the existing nearby match (in either completion order). Speaker labels alone never carry identity.
  const reRecognizeNearby = (jobId: string, conversationId: string) => {
    const targets = new Set<string>();
    if (
      wakeJob !== undefined &&
      wakeJob !== "" &&
      wakeJob !== jobId &&
      holdingConversations(db, wakeJob).includes(conversationId) &&
      sampledTurnIndexes(db, wakeJob).size > 0
    ) {
      targets.add(wakeJob);
    }
    const current = readExcerptJob(db, jobId);
    if (current) {
      const wakeSelf = current.hasWake || markedWakes.has(current.id);
      const peers = wakeSelf
        ? readFollowingSampledPeers(db, current, ASK_JOIN_GAP_MS)
        : readPrecedingWakePeers(
            db,
            current,
            ASK_JOIN_GAP_MS,
            [...markedWakes.keys()],
            { sampledOnly: true }
          );
      for (const peer of peers) {
        targets.add(peer.id);
      }
    }
    for (const target of targets) {
      recognize(db, target);
    }
  };

  return {
    enqueue,
    isListeningTo: (jobId: string) => busy.has(jobId),
    reRecognizeNearby,
  };
}
