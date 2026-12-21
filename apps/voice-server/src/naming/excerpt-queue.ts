// Scheduling and bounded pending queue for speaker excerpt extraction (excerpts.ts).
// Priority carries no identity authority: it decides only when and on which queue a job runs.

import { realTime } from "@life/server/src/core/clock";
import { ASK_JOIN_GAP_MS } from "@life/server/src/core/quiet";
import type { Db } from "@voice/db";

import { recognize } from "../speakers/index";
import type { Job } from "../store/index";
import {
  holdingConversations,
  jobsInConversations,
  readJobsByIds,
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
  isWake: boolean;
  lastBusyPriority: ExcerptPriority | null;
  notBefore: number;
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

const isMarkedWake = (
  job: Pick<Job, "id" | "settings">,
  markedWakes: ReadonlySet<string>
) => job.settings.wake !== undefined || markedWakes.has(job.id);

// Potential continuation: same source, capture starts at or after the marked job and within the join gap of its speech end.
const followsMarkedWake = (
  candidate: Pick<Job, "captureEnd" | "captureStart" | "id" | "sourceId">,
  marked: Pick<Job, "captureEnd" | "captureStart" | "id" | "sourceId">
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

function conversationPeers(db: Db, jobId: string) {
  const [current] = readJobsByIds(db, [jobId]);
  if (!current) {
    return null;
  }
  const holders = holdingConversations(db, jobId);
  if (holders.length === 0) {
    return { current, peers: [] as Job[] };
  }
  const peerIds = jobsInConversations(db, holders)
    .map((r) => r.id)
    .filter((id) => id !== jobId);
  return { current, peers: readJobsByIds(db, peerIds) };
}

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
  const markedWakes = new Set<string>();
  const activeWakes = new Set<string>();
  let interactiveBusy: string | null = null;
  let wakeJob: string | undefined;
  let clearRetry: (() => void) | null = null;
  let retryDueAt: number | null = null;

  const rememberWake = (jobId: string) => {
    wakeJob = jobId;
    markedWakes.delete(jobId);
    markedWakes.add(jobId);
    if (markedWakes.size > QUEUE_DEFAULTS.maxMarkedWakes) {
      const oldest = markedWakes.values().next().value;
      if (oldest !== undefined) {
        markedWakes.delete(oldest);
      }
    }
  };

  function priorityOf(jobId: string, isWake = false): ExcerptPriority {
    if (isWake || markedWakes.has(jobId)) {
      return "wake";
    }
    const found = conversationPeers(db, jobId);
    if (!found) {
      return "ordinary";
    }
    if (isMarkedWake(found.current, markedWakes)) {
      return "wake";
    }
    return found.peers.some(
      (peer) =>
        isMarkedWake(peer, markedWakes) &&
        followsMarkedWake(found.current, peer)
    )
      ? "continuation"
      : "ordinary";
  }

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
    let victim: { enqueuedAt: number; id: string; rank: number } | null = null;
    for (const [id, entry] of pending) {
      const rank = PRIORITY_RANK[priorityOf(id, entry.isWake)];
      if (
        victim === null ||
        rank < victim.rank ||
        (rank === victim.rank && entry.enqueuedAt < victim.enqueuedAt)
      ) {
        victim = { enqueuedAt: entry.enqueuedAt, id, rank };
      }
    }
    if (victim === null || victim.rank > PRIORITY_RANK[incomingPriority]) {
      return false;
    }
    pending.delete(victim.id);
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

  const promoteContinuations = () => {
    const at = now();
    for (const [id, entry] of pending) {
      if (
        entry.lastBusyPriority === "ordinary" &&
        entry.notBefore > at &&
        priorityOf(id, entry.isWake) !== "ordinary"
      ) {
        entry.notBefore = 0;
        entry.retries = 0;
      }
    }
  };

  const onIdentityBusy = (
    jobId: string,
    priority: ExcerptPriority,
    spell: PendingEntry | undefined,
    fromSweep: boolean
  ) => {
    const at = now();
    const entry: PendingEntry = spell ?? {
      enqueuedAt: at,
      isWake: priority === "wake",
      lastBusyPriority: null,
      notBefore: 0,
      retries: 0,
      skipRecorded: new Set(),
    };
    recordSkipOnce(entry, jobId, priority, "identity_busy");
    if (fromSweep || !isEnabled()) {
      return;
    }
    const scheduleMs =
      priority === "ordinary" ? ordinaryRetryMs : interactiveRetryMs;
    const waitMs = scheduleMs[entry.retries];
    if (waitMs === undefined || at - entry.enqueuedAt >= pendingTtlMs) {
      return;
    }
    entry.retries += 1;
    entry.lastBusyPriority = priority;
    entry.notBefore = at + Math.max(1, waitMs);
    if (evictIfFull(priority, at)) {
      pending.set(jobId, entry);
    }
  };

  async function executeJob(
    jobId: string,
    priority: ExcerptPriority,
    spell: PendingEntry | undefined,
    fromSweep: boolean
  ): Promise<number | null> {
    let wasIdentityBusy = false;
    try {
      const outcome = await runCut(jobId, priority);
      if (outcome.kind === "done") {
        return outcome.stored;
      }
      if (outcome.kind === "identity_busy") {
        wasIdentityBusy = true;
        onIdentityBusy(jobId, outcome.priority, spell, fromSweep);
      }
      return null;
    } finally {
      const wasWake = priority === "wake" || activeWakes.has(jobId);
      activeWakes.delete(jobId);
      busy.delete(jobId);
      if (interactiveBusy === jobId) {
        interactiveBusy = null;
      }
      if (wasWake && !wasIdentityBusy) {
        promoteContinuations();
      }
      drain();
    }
  }

  const startJob = (
    jobId: string,
    priority: ExcerptPriority,
    spell: PendingEntry | undefined,
    fromSweep: boolean
  ): Promise<number | null> => {
    const run = Promise.withResolvers<number | null>();
    busy.set(jobId, run.promise);
    if (priority !== "ordinary") {
      interactiveBusy = jobId;
    }
    void executeJob(jobId, priority, spell, fromSweep).then(
      run.resolve,
      run.reject
    );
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
      let best: {
        enqueuedAt: number;
        id: string;
        priority: ExcerptPriority;
        rank: number;
      } | null = null;
      for (const [id, entry] of pending) {
        if (busy.has(id) || entry.notBefore > at) {
          continue;
        }
        const priority = priorityOf(id, entry.isWake);
        if (!canStart(priority)) {
          continue;
        }
        const rank = PRIORITY_RANK[priority];
        if (
          best === null ||
          rank > best.rank ||
          (rank === best.rank && entry.enqueuedAt < best.enqueuedAt)
        ) {
          best = { enqueuedAt: entry.enqueuedAt, id, priority, rank };
        }
      }
      if (best === null) {
        break;
      }
      const spell = pending.get(best.id);
      pending.delete(best.id);
      void startJob(best.id, best.priority, spell, false).catch(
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
    if (isWake) {
      rememberWake(jobId);
    }
    if (!isEnabled()) {
      return null;
    }
    const active = busy.get(jobId);
    if (active) {
      if (isWake) {
        activeWakes.add(jobId);
      }
      return await active;
    }
    const at = now();
    const existing = pending.get(jobId);
    if (existing) {
      existing.isWake ||= isWake;
      const priority = priorityOf(jobId, existing.isWake);
      if (
        existing.lastBusyPriority === "ordinary" &&
        priority !== "ordinary" &&
        existing.notBefore > at
      ) {
        existing.notBefore = 0;
        existing.retries = 0;
      }
      if (fromSweep && priority !== "ordinary" && existing.notBefore > at) {
        return null;
      }
      if (fromSweep || (existing.notBefore <= at && canStart(priority))) {
        if (fromSweep && !canStart(priority)) {
          recordSkipOnce(existing, jobId, priority, "job_busy");
          return null;
        }
        pending.delete(jobId);
        return await startJob(jobId, priority, existing, fromSweep);
      }
      if (existing.notBefore <= at) {
        recordSkipOnce(existing, jobId, priority, "job_busy");
      }
      scheduleRetry();
      return null;
    }
    const priority = priorityOf(jobId, isWake);
    if (canStart(priority)) {
      return await startJob(jobId, priority, undefined, fromSweep);
    }
    if (fromSweep) {
      recordSkipOnce(undefined, jobId, priority, "job_busy");
      return null;
    }
    const entry: PendingEntry = {
      enqueuedAt: at,
      isWake,
      lastBusyPriority: null,
      notBefore: 0,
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
    const found = conversationPeers(db, jobId);
    if (found) {
      const wakeSelf = isMarkedWake(found.current, markedWakes);
      for (const peer of found.peers) {
        const linked = wakeSelf
          ? followsMarkedWake(peer, found.current)
          : isMarkedWake(peer, markedWakes) &&
            followsMarkedWake(found.current, peer);
        if (linked && sampledTurnIndexes(db, peer.id).size > 0) {
          targets.add(peer.id);
        }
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
