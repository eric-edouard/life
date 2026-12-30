import type { Wake } from "@life/push-relay/apns-request";
// An ask by voice on the Live Activity (the owner's decision of 21 Dec 2026, "A! with some of the best of B"): what is
// "Hey Life"'s alone, over the delivery every ask shares (`life-activity.ts`). A push-to-start to every phone the moment
// a wake opening an ask is marked, unless the phone shows the activity already; transcribing when the recording that
// holds the wake goes to transcription (`jobs.ts`); then Life's states, by its wake. Speech may still join an answered
// ask, so its end waits here for the follow-up window, and for Life to say the ask is over.
import {
  activityIdOf,
  askedOf,
  isFinalPhase,
  lifeActivityPushOf,
  phaseOf,
} from "@life/push-relay/apns-request";
import type { HeyLifePhase } from "@life/push-relay/push";
import type { Db } from "@voice/db";

import {
  askIdOfWake,
  closeHeyLifeAsk,
  followUpPendingOf,
  heyLifeJoinsUntilOf,
  keepHeyLifeState,
  markHeyLifeWake,
  pendingHeyLifeAskIds,
  pruneHeyLifeAsks,
  readHeyLifeAsk,
} from "../store/index";
import type {
  ActivityTold,
  AskSnapshot,
  PairedClientCheck,
} from "./life-activity";
import {
  keptStateOf,
  lifeActivityDelivery,
  NOTHING_OWED,
} from "./life-activity";
import type { ActivitySender } from "./protected-activity";

const PRUNE_EVERY_MS = 5 * 60 * 1000;
/** Re-check interval while an active transcription job holds an answered Live Activity nonterminal. */
const PENDING_JOB_CHECK_MS = 5000;

const entryIdOf = (phase: HeyLifePhase): number | undefined => {
  if ("answering" in phase) return phase.answering.entry;
  if ("answered" in phase) return phase.answered.entry;
  if ("entryEnded" in phase) return phase.entryEnded.entry;
  return undefined;
};

export function heyLifeActivities(
  db: Db,
  pusher: ActivitySender,
  options: {
    isClientPaired?: PairedClientCheck;
    recordDeletion?: (askId: string) => Promise<boolean>;
    now?: () => number;
    retryMs?: readonly number[];
  } = {}
) {
  const delivery = lifeActivityDelivery(db, pusher, options);
  const { failed, flush, flushAndRetry, inOrder, now } = delivery;
  const finalizeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const cancelFinalize = (askId: string) => {
    clearTimeout(finalizeTimers.get(askId));
    finalizeTimers.delete(askId);
  };
  const cancelAllFinalize = () => {
    for (const askId of finalizeTimers.keys()) {
      cancelFinalize(askId);
    }
  };

  /**
   * Returns how long (ms) to keep `phase` nonterminal while follow-up speech or an in-flight transcription job can
   * still extend `askId`, or 0 when a bounded terminal `end` is due now.
   */
  const followUpWaitMsOf = (
    askId: string,
    phase: HeyLifePhase,
    nowMs: number,
    fallbackWakeEnd: number
  ): number => {
    if (!isFinalPhase(phase)) {
      return 0;
    }
    const pending = followUpPendingOf(db, askId);
    const joinsUntil =
      pending.joinsUntil > 0
        ? pending.joinsUntil
        : heyLifeJoinsUntilOf(fallbackWakeEnd);
    const hardEndAt =
      pending.hardEndAt > 0 ? pending.hardEndAt : fallbackWakeEnd + 180 * 1000;
    if (nowMs >= hardEndAt) {
      return 0;
    }
    if ("answered" in phase) {
      if (nowMs < joinsUntil) {
        return Math.min(joinsUntil - nowMs, hardEndAt - nowMs);
      }
      if (pending.hasPendingJob) {
        return Math.min(PENDING_JOB_CHECK_MS, hardEndAt - nowMs);
      }
      return 0;
    }
    // `entryEnded` stops accepting new un-woken continuations, and only stays nonterminal while a job is already in flight.
    if (pending.hasPendingJob) {
      return Math.min(PENDING_JOB_CHECK_MS, hardEndAt - nowMs);
    }
    return 0;
  };

  const scheduleFinalize = (askId: string, delayMs: number) => {
    cancelFinalize(askId);
    const timer = setTimeout(
      () => {
        finalizeTimers.delete(askId);
        void finalizeAsk(askId).catch(failed);
      },
      Math.max(1, delayMs)
    );
    timer.unref();
    finalizeTimers.set(askId, timer);
  };

  /**
   * Keeps Life's `snapshot` as the ask's latest state. Once a terminal `end` was delivered (`isOver`) or is queued for a
   * different entry, further updates are refused: ActivityKit ends for good. A settled phase stays an `update` while
   * Life holds the ask open (its agents still work) or follow-up speech can still be pending, with a bounded timer.
   */
  const keep = (
    askId: string,
    { around, asked, isDeleted, isEnd, isNews, phase }: AskSnapshot,
    { isDue = false, wake }: { isDue?: boolean; wake: Wake }
  ) => {
    const ask = readHeyLifeAsk(db, askId);
    if (ask?.isOver === true) {
      return false;
    }
    const latest = keptStateOf(ask?.latest);
    const latestPhase = latest ? phaseOf(latest.state) : undefined;
    const prevEntry = latestPhase ? entryIdOf(latestPhase) : undefined;
    const nextEntry = entryIdOf(phase);
    if (latest?.event === "end" && latest.stays === 0)
      return isDeleted === true;
    if (latest?.event === "end" && isDeleted !== true) {
      // Allow retrying an undelivered terminal `end` for the same entry, never a newer or nonterminal update after `end`.
      return (
        isFinalPhase(phase) &&
        prevEntry !== undefined &&
        nextEntry === prevEntry
      );
    }
    if (
      prevEntry !== undefined &&
      nextEntry !== undefined &&
      nextEntry < prevEntry
    ) {
      return false;
    }
    const isNewerEntry =
      prevEntry !== undefined &&
      nextEntry !== undefined &&
      nextEntry > prevEntry;
    if (
      !isNewerEntry &&
      latestPhase &&
      isFinalPhase(latestPhase) &&
      !isFinalPhase(phase)
    ) {
      return false;
    }
    const first = ask
      ? { end: ask.wakeEnd.getTime(), start: ask.wakeStart.getTime() }
      : wake;
    const nowMs = now();
    const waitMs =
      isDue || isDeleted === true || !isEnd
        ? 0
        : followUpWaitMsOf(askId, phase, nowMs, first.end);
    const isTerminal = isEnd && waitMs === 0;
    const push = lifeActivityPushOf({
      around,
      ask: {
        id: askId,
        joinsUntil: heyLifeJoinsUntilOf(first.end),
        wake: first,
      },
      asked:
        isNewerEntry || isDeleted === true
          ? asked
          : (asked ?? (latest ? askedOf(latest.state) : undefined)),
      event: isTerminal ? "end" : "update",
      isNews,
      now: nowMs,
      phase,
    });
    keepHeyLifeState(
      db,
      askId,
      {
        ...push,
        ...(isDeleted === true ? { stays: 0 } : {}),
        ...(isEnd ? {} : { isHeld: true }),
      },
      { wake: first }
    );
    if (waitMs > 0) {
      scheduleFinalize(askId, waitMs);
    } else {
      cancelFinalize(askId);
    }
    return true;
  };

  /** Ends a settled ask Life no longer holds, once no follow-up can still be pending (or the hard cap hits). */
  const finalizeAsk = (askId: string): Promise<ActivityTold> =>
    inOrder(askId, async () => {
      const ask = readHeyLifeAsk(db, askId);
      const latest = keptStateOf(ask?.latest);
      if (
        !ask ||
        ask.isOver ||
        !latest ||
        latest.isHeld === true ||
        // A typed ask ends when Life says so.
        !("heyLife" in latest.state.lead) ||
        !isFinalPhase(phaseOf(latest.state))
      ) {
        cancelFinalize(askId);
        return NOTHING_OWED;
      }
      if (latest.event !== "end") {
        const phase = phaseOf(latest.state);
        const wake = {
          end: ask.wakeEnd.getTime(),
          start: ask.wakeStart.getTime(),
        };
        const waitMs = followUpWaitMsOf(askId, phase, now(), wake.end);
        if (waitMs > 0) {
          scheduleFinalize(askId, waitMs);
          return NOTHING_OWED;
        }
        const { agentCount, agents, agentsLead, needs } = latest.state;
        keep(
          askId,
          {
            around: { agentCount, agents, agentsLead, needs },
            asked: askedOf(latest.state),
            isEnd: true,
            phase,
          },
          { isDue: true, wake }
        );
      }
      cancelFinalize(askId);
      return await flushAndRetry(askId);
    });

  /** Checks all non-over asks with a held final phase, sending terminal `end` when due or scheduling their timer. */
  const finalizeDue = async () => {
    for (const askId of pendingHeyLifeAskIds(db)) {
      await finalizeAsk(askId);
    }
  };

  pruneHeyLifeAsks(db);
  void finalizeDue().catch(failed);
  setInterval(() => {
    pruneHeyLifeAsks(db);
    void finalizeDue().catch(failed);
  }, PRUNE_EVERY_MS).unref();

  /** The ask a wake belongs to: the phone's, as its wake post named it, else one of its own. */
  const askOf = (wakeStart: number) =>
    askIdOfWake(db, wakeStart) ?? activityIdOf(wakeStart);

  return {
    clearTokens(opts: { clearAsks?: boolean; clientId?: string } = {}) {
      const counts = delivery.clearTokens(opts);
      if (opts.clearAsks === true || opts.clientId === undefined) {
        cancelAllFinalize();
      }
      return counts;
    },
    /** His request after the wake at `wakeStart` ended for good at `at`: an answer already shown is final now. */
    closed(wakeStart: number, at: number) {
      const askId = askOf(wakeStart);
      closeHeyLifeAsk(db, askId, at);
      return finalizeAsk(askId);
    },
    /** Bounded terminal finalization sweep for asks whose follow-up window closed without a new entry. */
    finalizeDue,
    /**
     * The phone marked a wake of `sourceId` for ask `askId` (the phone's; its own when the phone named none). On the
     * wake opening the ask, a push-to-start of "Listening" to every phone, unless the phone shows the activity
     * already (`hasActivity`, the app in front); a wake that joined an ask starts nothing.
     */
    async marked(
      wake: Wake,
      hasActivity: boolean,
      {
        askId = activityIdOf(wake.start),
        sourceId,
      }: { askId?: string; sourceId: string }
    ) {
      if (!markHeyLifeWake(db, askId, sourceId, wake)) {
        return;
      }
      const push = lifeActivityPushOf({
        ask: { id: askId, joinsUntil: heyLifeJoinsUntilOf(wake.end), wake },
        event: hasActivity ? "update" : "start",
        now: now(),
        phase: { listening: {} },
      });
      // Listening is shown either way, by the phone or this start: only a later state is owed to an activity.
      keepHeyLifeState(db, askId, push, { isShown: true, wake });
      if (!hasActivity) {
        await delivery.start(askId, push, wake.start);
      }
    },
    /** Life's snapshot of an ask typed in the app, by the phone's own id. */
    toldTyped: (...told: Parameters<typeof delivery.told>) =>
      delivery.told(...told),
    tokenStored: (...stored: Parameters<typeof delivery.tokenStored>) =>
      delivery.tokenStored(...stored),
    /** The recording that holds the wake went to transcription: no more speech joins the ask. */
    transcribing(wakeStart: number): Promise<ActivityTold> {
      const askId = askOf(wakeStart);
      return inOrder(askId, () => {
        const latest = keptStateOf(readHeyLifeAsk(db, askId)?.latest);
        if (!latest || !("listening" in phaseOf(latest.state))) {
          return Promise.resolve(NOTHING_OWED);
        }
        keep(
          askId,
          { isEnd: false, phase: { transcribing: {} } },
          { wake: { end: wakeStart, start: wakeStart } }
        );
        return flush(askId);
      });
    },
    /** Life's snapshot of the ask holding the wake that started at `wakeStart`. */
    told(wakeStart: number, snapshot: AskSnapshot): Promise<ActivityTold> {
      const askId = askOf(wakeStart);
      return inOrder(askId, () =>
        delivery.deliverSnapshot(askId, snapshot, (next) =>
          keep(askId, next, { wake: { end: wakeStart, start: wakeStart } })
        )
      );
    },
  };
}

export type HeyLifeActivities = ReturnType<typeof heyLifeActivities>;
