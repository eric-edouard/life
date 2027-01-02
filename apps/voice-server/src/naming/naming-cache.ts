// Three independent off-thread read-only workers: fast incremental `items` for GET /naming-queue,
// heavy 3D PCA `projection` for GET /speakers/map and the newest voices' `likeness` for GET /turns/latest. Each keeps its own snapshot, pending build,
// and retry backoff so a slow voice-map build never starves the naming queue.

import { clock, MIN } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";

import {
  archiveFile,
  latestSeqOf,
  reportError,
  VOICE_CHANGE_KINDS,
} from "../store/index";
import type { NamingCard } from "./naming-card";
import type { readVoiceMap } from "./naming-queue";
import type { readRecentLikeness } from "./sounds-like";

export const MAP_RETRY_DELAY = MIN / 2;
const IDLE_WORKER_MS = 2 * MIN;

type VoiceMap = ReturnType<typeof readVoiceMap> & { building?: boolean };

export interface QueueCache {
  // Marks the cached snapshot ineligible for stale reads until a rebuild covers the current change seq (e.g. after an owner answer).
  invalidateStale?: () => void;
  items: () => NamingCard[] | Promise<NamingCard[]>;
  // Returns the last ready snapshot immediately while triggering a background rebuild; falls back to fresh when cold or invalidated.
  itemsStale?: () => NamingCard[] | Promise<NamingCard[]>;
  // Whom the newest voices sound like, as last worked out; asking starts a newer answer when voices changed since.
  likeness: () => ReturnType<typeof readRecentLikeness>;
  map: () => VoiceMap | null;
}

const isUnrefable = (value: unknown): value is { unref: () => void } =>
  typeof value === "object" &&
  value !== null &&
  "unref" in value &&
  typeof value.unref === "function";

function workerSlot<T>(
  db: Db,
  kind: "items" | "likeness" | "projection",
  label: string,
  workerUrl: string,
  idle?: { clearValue: boolean; ms: number }
) {
  let worker: Worker | null = null;
  let value: T | null = null;
  let seen: number | null = null;
  let pending:
    | (ReturnType<typeof Promise.withResolvers<void>> & { revision: number })
    | null = null;
  let failure: { revision: number; retryAt: number } | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const clearIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  };
  const close = () => {
    clearIdle();
    const w = worker;
    worker = null;
    w?.terminate();
    pending?.resolve();
    pending = null;
  };
  const scheduleIdle = () => {
    if (!idle || !worker || pending) {
      return;
    }
    clearIdle();
    idleTimer = setTimeout(() => {
      if (pending) {
        return;
      }
      close();
      if (idle.clearValue) {
        value = null;
        seen = null;
      }
    }, idle.ms);
    idleTimer.unref();
  };
  const failed = (error: unknown) => {
    if (pending) {
      failure = {
        retryAt: clock().getTime() + MAP_RETRY_DELAY,
        revision: pending.revision,
      };
    }
    close();
    reportError(db, label, error);
  };
  const trigger = () => {
    const revision = latestSeqOf(db, VOICE_CHANGE_KINDS);
    if (
      !pending &&
      seen !== revision &&
      !(failure?.revision === revision && clock().getTime() < failure.retryAt)
    ) {
      clearIdle();
      if (worker) {
        worker.postMessage(null, []);
      } else {
        const file = archiveFile(db);
        if ((file ?? "") === "") {
          throw new Error(`${label} requires a file-backed archive`);
        }
        const w = new Worker(workerUrl);
        if (isUnrefable(w)) {
          w.unref();
        }
        w.onmessage = ({ data }: MessageEvent<{ seen: number; value: T }>) => {
          if (worker !== w) {
            return;
          }
          ({ seen, value } = data);
          failure = null;
          pending?.resolve();
          pending = null;
          scheduleIdle();
        };
        w.onerror = (event) => {
          if (worker === w) {
            failed(new Error(event.message));
          }
        };
        w.addEventListener("close", () => {
          if (worker === w) {
            failed(new Error(`${label} worker exited`));
          }
        });
        worker = w;
        worker.postMessage({ file, kind }, []);
      }
      pending = { ...Promise.withResolvers<void>(), revision };
    } else {
      scheduleIdle();
    }
    return { building: pending !== null, seen, value };
  };
  const readFresh = async () => {
    const requested = latestSeqOf(db, VOICE_CHANGE_KINDS);
    // Catch up through this request, without chasing writes that arrive while it waits.
    for (;;) {
      if (seen !== null && seen >= requested) {
        break;
      }
      const previous = value;
      trigger();
      await pending?.promise;
      if (value === previous) {
        break; // Keep the displayed snapshot; queue readers must reject a stale snapshot.
      }
    }
    if (value === null || seen === null || seen < requested) {
      throw new Error(`${label} worker could not build the snapshot`);
    }
    return value;
  };
  return { close, readFresh, trigger };
}

export function queueCache(db: Db, workerUrl: string) {
  const cards = workerSlot<NamingCard[]>(
    db,
    "items",
    "naming queue",
    workerUrl
  );
  const voiceMap = workerSlot<VoiceMap>(
    db,
    "projection",
    "voice map",
    workerUrl,
    { clearValue: false, ms: IDLE_WORKER_MS }
  );
  const likeness = workerSlot<ReturnType<typeof readRecentLikeness>>(
    db,
    "likeness",
    "voice likeness",
    workerUrl,
    { clearValue: false, ms: IDLE_WORKER_MS }
  );
  let minFreshSeq = -1;
  return {
    close() {
      cards.close();
      likeness.close();
      voiceMap.close();
    },
    invalidateStale() {
      minFreshSeq = Math.max(minFreshSeq, latestSeqOf(db, VOICE_CHANGE_KINDS));
      cards.trigger();
    },
    items: () => cards.readFresh(),
    itemsStale: async () => {
      const { seen, value } = cards.trigger();
      if (value !== null && seen !== null && seen >= minFreshSeq) {
        return value;
      }
      return await cards.readFresh();
    },
    likeness: () => likeness.trigger().value ?? [],
    map(): VoiceMap | null {
      const { building, value } = voiceMap.trigger();
      return value ? { ...value, building } : null;
    },
    warm() {
      cards.trigger();
    },
  };
}

// One index per immutable worker snapshot. A card may cover several requested jobs and must arrive
// once, with all its voices and evidence, at its original priority.
const byJob = new WeakMap<NamingCard[], Map<string, number[]>>();

const indexOfCards = (cards: NamingCard[]): Map<string, number[]> => {
  const index = new Map<string, number[]>();
  for (const [position, card] of cards.entries()) {
    for (const { jobId } of card.voices) {
      const positions = index.get(jobId) ?? [];
      positions.push(position);
      index.set(jobId, positions);
    }
  }
  byJob.set(cards, index);
  return index;
};
export const cardsForJobs = (
  cards: NamingCard[],
  jobs?: string[]
): NamingCard[] => {
  if (!jobs) {
    return cards;
  }
  const index = byJob.get(cards) ?? indexOfCards(cards);
  const positions = new Set(jobs.flatMap((job) => index.get(job) ?? []));
  return [...positions].sort((a, b) => a - b).flatMap((i) => cards[i] ?? []);
};
