import type { runFollowerOf } from "./t3-run-events";
import type { T3Run, T3StreamItem } from "./t3-wire";
import { IS_RUN_END } from "./t3-wire";

/** Bounded window to keep a turn open while waiting for T3 to materialize a follow-up run after a steer or native claim. */
export const STEER_ADOPTION_TIMEOUT_MS = 15_000;

/**
 * Tracks steered messages dispatched into an active T3 turn, pending steer-adoption timers, queued follow-up runs
 * created by T3 for steered messages, and buffered stream items replayed when a queued steer run activates.
 */
export function createT3TurnSteerTracker(endIfOwedNothing: () => void) {
  /** Message ids dispatched via `steer_active`. */
  const steeredMessages = new Set<string>();
  /** Steered admissions still awaiting a matching `T3Run` (`userMessageId === id`), `dropSteered`, or timer expiry. */
  const pendingSteeredAdoptions = new Map<string, Timer>();
  /** Separate T3 runs created for steered messages (`runId -> latest T3Run`). */
  const queuedSteerRuns = new Map<string, T3Run>();
  const followedSteerRuns = new Set<string>();
  /** Stream events observed while an unfollowed queued steer run exists, replayed in order once its follower activates. */
  const pendingSteerItems: T3StreamItem[] = [];

  const nextQueuedSteerRun = () =>
    [...queuedSteerRuns.values()].find((run) => !followedSteerRuns.has(run.id));

  const clearPendingSteered = (id: string) => {
    const timer = pendingSteeredAdoptions.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      pendingSteeredAdoptions.delete(id);
    }
  };

  const clearAllPendingSteered = () => {
    for (const timer of pendingSteeredAdoptions.values()) {
      clearTimeout(timer);
    }
    pendingSteeredAdoptions.clear();
  };

  const noteSteered = (id: string, pendingAdoptionMs?: number) => {
    steeredMessages.add(id);
    if (pendingAdoptionMs !== undefined) {
      clearPendingSteered(id);
      const timer = setTimeout(() => {
        // The id stays known: T3 can start the follow-up run only once a long active run ends.
        pendingSteeredAdoptions.delete(id);
        endIfOwedNothing();
      }, pendingAdoptionMs);
      timer.unref();
      pendingSteeredAdoptions.set(id, timer);
    }
  };

  const dropSteered = (id: string) => {
    steeredMessages.delete(id);
    clearPendingSteered(id);
    endIfOwedNothing();
  };

  const observeRuns = (itemRuns: readonly T3Run[], item: T3StreamItem) => {
    for (const run of itemRuns) {
      if (
        steeredMessages.has(run.userMessageId) ||
        queuedSteerRuns.has(run.id)
      ) {
        clearPendingSteered(run.userMessageId);
        queuedSteerRuns.set(run.id, run);
      }
    }
    if (item.kind !== "snapshot" && nextQueuedSteerRun() !== undefined) {
      pendingSteerItems.push(item);
    }
  };

  const markFollowed = (runIds: readonly string[]) => {
    for (const id of runIds) {
      if (queuedSteerRuns.has(id)) {
        followedSteerRuns.add(id);
      }
    }
  };

  const replayQueuedRun = (
    queuedRun: T3Run,
    follower: ReturnType<typeof runFollowerOf>,
    isHearingSnapshot: boolean
  ) => {
    followedSteerRuns.add(queuedRun.id);
    // Outside a snapshot (which the live `followers` loop will feed to this follower next),
    // replay the observed run row and any buffered events so early words or terminal status are never dropped.
    if (!isHearingSnapshot) {
      const replay = pendingSteerItems.slice();
      if (nextQueuedSteerRun() === undefined) {
        pendingSteerItems.length = 0;
      }
      // Bind the run non-terminally first so buffered words/usage replay before any terminal status ends the follower.
      follower.hear({
        event: {
          payload: IS_RUN_END.has(queuedRun.status)
            ? { ...queuedRun, status: "running" }
            : queuedRun,
          type: "run.updated",
        },
        kind: "event",
        sequence: 0,
      });
      for (const buffered of replay) {
        if (follower.ended) break;
        follower.hear(buffered);
      }
      if (!follower.ended && IS_RUN_END.has(queuedRun.status)) {
        follower.hear({
          event: { payload: queuedRun, type: "run.updated" },
          kind: "event",
          sequence: 0,
        });
      }
    } else if (nextQueuedSteerRun() === undefined) {
      pendingSteerItems.length = 0;
    }
  };

  return {
    clearAllPendingSteered,
    dropSteered,
    followedSteerRuns,
    hasPendingAdoptions: () => pendingSteeredAdoptions.size > 0,
    isQueuedRun: (id: string) => queuedSteerRuns.get(id)?.status === "queued",
    markFollowed,
    nextQueuedSteerRun,
    noteSteered,
    observeRuns,
    replayQueuedRun,
    steeredMessages,
  };
}
