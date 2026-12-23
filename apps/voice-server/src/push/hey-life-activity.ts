// The Hey Life Live Activity, driven from the Mac (the owner's decision of 21 Dec 2026, "A! with some of the best of B"):
// a push-to-start to every phone the moment a wake opening an ask is marked, unless the phone shows the activity
// already, then one push on each change of state: transcribing when the recording that holds the wake goes to
// transcription (`jobs.ts`), and answering, its steps and the outcome from Life (`POST /notifications/hey-life`). Each
// goes to every activity of the ask, one per phone, by its token (`PUT /notifications/live-activity-token`), keyed by
// the ask's id, the phone's and the Mac's alike. Its latest state is kept in the archive until every activity has it
// (`store/hey-life-asks.ts`): an activity whose token comes later gets it then, and a restart loses none. Pushes for one
// ask go one at a time, in order. Priority 10, a stale date on each state but an outcome
// (`@life/push-relay/apns-request`). Every push is an `apns.sent` (or `apns.skipped`) of `about: "heyLife"` with its
// event, its phase and `msSinceWake`: the wake → state timings.

import type { Pusher, Wake } from "@life/push-relay/apns-request";
import {
  activityIdOf,
  activityWordsOf,
  heyLifeActivityPushOf,
  isFinalPhase,
} from "@life/push-relay/apns-request";
import { HeyLifeActivityPush } from "@life/push-relay/push";
import type { Db } from "@voice/db";

import {
  activityCountOf,
  askIdOfWake,
  clearHeyLifeTokens,
  deleteStartToken,
  dropHeyLifeToken,
  closeHeyLifeAsk,
  followUpPendingOf,
  heyLifeJoinsUntilOf,
  heyLifeNow,
  keepHeyLifeState,
  listStartTokens,
  markHeyLifeOver,
  markHeyLifeSent,
  markHeyLifeWake,
  owedTokensOf,
  pendingHeyLifeAskIds,
  pruneHeyLifeAsks,
  readHeyLifeAsk,
  record,
  storeHeyLifeToken,
  storeStartToken,
  tokenPrefix,
} from "../store/index";

type Phase = HeyLifeActivityPush["state"]["phase"];

/**
 * What became of a state: `taken` once nothing more is owed for it here (sent to every activity, held for an
 * activity's token, or the activity gone), false when Apple couldn't be reached or refused for now, so its sender
 * tries again.
 */
export interface HeyLifeTold {
  held: boolean;
  sent: boolean;
  taken: boolean;
}

const NOTHING_OWED: HeyLifeTold = { held: false, sent: false, taken: true };
/** When a state owed to a token that just came goes again after Apple couldn't take it: no one else retries it. */
const TOKEN_RETRY_MS = [2000, 10_000, 60_000, 300_000];
const PRUNE_EVERY_MS = 5 * 60 * 1000;
/** Re-check interval while an active transcription job holds an answered Live Activity nonterminal. */
const PENDING_JOB_CHECK_MS = 5000;

const phaseName = (phase: Phase) => Object.keys(phase)[0] ?? "unknown";
const entryIdOf = (phase: Phase): number | undefined => {
  if ("answering" in phase) return phase.answering.entry;
  if ("answered" in phase) return phase.answered.entry;
  if ("entryEnded" in phase) return phase.entryEnded.entry;
  return undefined;
};
const isGone = (status: number, body: string) =>
  status === 410 || body.includes("BadDeviceToken");
const latestPushOf = (raw: unknown): HeyLifeActivityPush | null => {
  const parsed = HeyLifeActivityPush.safeParse(raw);
  return parsed.success ? parsed.data : null;
};

/** Result of verifying whether a token's owning OAuth phone client is still paired with Life. */
export type ClientPairStatus = "paired" | "revoked" | "unavailable";
export type PairedClientCheck = (clientId: string) => Promise<ClientPairStatus>;

const PAIRED_CHECK_TIMEOUT_MS = 2000;

/**
 * Queries Life's loopback-only `GET /paired-phones/:clientId` endpoint behind its dedicated token.
 * Fails closed (`"unavailable"`) when unconfigured, unreachable, timed out, or malformed.
 */
export function lifePairedClientCheck({
  token,
  url,
}: {
  token?: string;
  url?: string;
}): PairedClientCheck {
  if (url === undefined || url === "" || token === undefined || token === "") {
    return () => Promise.resolve("unavailable");
  }
  const base = url.replace(/\/+$/, "");
  return async (clientId: string): Promise<ClientPairStatus> => {
    try {
      const res = await fetch(
        `${base}/paired-phones/${encodeURIComponent(clientId)}`,
        {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(PAIRED_CHECK_TIMEOUT_MS),
        }
      );
      if (res.status !== 200) {
        return "unavailable";
      }
      const body: unknown = await res.json();
      if (
        typeof body === "object" &&
        body !== null &&
        "paired" in body &&
        typeof body.paired === "boolean"
      ) {
        return body.paired ? "paired" : "revoked";
      }
      return "unavailable";
    } catch {
      return "unavailable";
    }
  };
}

export function heyLifeActivities(
  db: Db,
  pusher: Pusher,
  {
    isClientPaired = () => Promise.resolve("unavailable"),
    now = heyLifeNow,
    retryMs = TOKEN_RETRY_MS,
  }: {
    isClientPaired?: PairedClientCheck;
    now?: () => number;
    retryMs?: readonly number[];
  } = {}
) {
  // One chain per ask: its pushes reach Apple in the order they were composed.
  const chains = new Map<string, Promise<unknown>>();
  const finalizeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const cancelFinalize = (askId: string) => {
    const existing = finalizeTimers.get(askId);
    if (existing !== undefined) {
      clearTimeout(existing);
      finalizeTimers.delete(askId);
    }
  };
  const cancelAllFinalize = () => {
    for (const timer of finalizeTimers.values()) {
      clearTimeout(timer);
    }
    finalizeTimers.clear();
  };
  const inOrder = <T>(askId: string, work: () => Promise<T>): Promise<T> => {
    const next = (chains.get(askId) ?? Promise.resolve()).then(work, work);
    const cleanup = () => {
      if (chains.get(askId) === tail) {
        chains.delete(askId);
      }
    };
    const tail: Promise<void> = next.then(cleanup, cleanup);
    chains.set(askId, tail);
    return next;
  };

  /** Sends one push; what Apple said of it. Never throws. */
  const sendTo = async (
    token: string,
    push: HeyLifeActivityPush,
    wakeStart: number
  ): Promise<"sent" | "gone" | "failed"> => {
    const logged = {
      about: "heyLife",
      event: push.event,
      kind: push.kind,
      msSinceWake: now() - wakeStart,
      phase: phaseName(push.state.phase),
      token: tokenPrefix(token),
    };
    const began = performance.now();
    try {
      const response = await pusher(token, push);
      record(db, "apns.sent", {
        ...logged,
        ms: Math.round(performance.now() - began),
        reason: response.status === 200 ? null : response.body.slice(0, 100),
        status: response.status,
      });
      if (isGone(response.status, response.body)) {
        record(db, "apns.token_dropped", logged);
        return "gone";
      }
      return response.status === 200 ? "sent" : "failed";
    } catch (error) {
      record(db, "apns.failed", { ...logged, error: String(error) });
      return "failed";
    }
  };

  /**
   * Authorizes `clientId` live against Life before any APNs send (start, update, finalize, startup sweep, retry, or
   * completed-ask replay). Unattributed or revoked tokens are dropped immediately; an unreachable check fails closed.
   */
  const authorizeToken = async (
    clientId: string | null,
    token: string,
    phase: Phase,
    wakeStart: number
  ): Promise<ClientPairStatus> => {
    if (clientId === null || clientId === "") {
      record(db, "apns.token_dropped", {
        about: "heyLife",
        msSinceWake: now() - wakeStart,
        phase: phaseName(phase),
        reason: "unattributed_client",
        token: tokenPrefix(token),
      });
      return "revoked";
    }
    const status = await isClientPaired(clientId);
    if (status === "revoked") {
      record(db, "apns.token_dropped", {
        about: "heyLife",
        msSinceWake: now() - wakeStart,
        phase: phaseName(phase),
        reason: "client_revoked",
        token: tokenPrefix(token),
      });
    } else if (status === "unavailable") {
      record(db, "apns.skipped", {
        about: "heyLife",
        msSinceWake: now() - wakeStart,
        phase: phaseName(phase),
        reason: "auth_check_unavailable",
        token: tokenPrefix(token),
      });
    }
    return status;
  };

  /** Sends one push-to-start to an attributed token; returns `"retry"` only when Life auth is unavailable. */
  const sendStartTo = async (
    clientId: string | null,
    token: string,
    push: HeyLifeActivityPush,
    wakeStart: number
  ): Promise<"done" | "retry"> => {
    const auth = await authorizeToken(
      clientId,
      token,
      push.state.phase,
      wakeStart
    );
    if (auth === "revoked") {
      deleteStartToken(db, token, clientId);
      return "done";
    }
    if (auth === "unavailable") {
      return "retry";
    }
    if ((await sendTo(token, push, wakeStart)) === "gone") {
      deleteStartToken(db, token);
    }
    return "done";
  };

  /** Retries push-to-start tokens blocked by an unavailable Life auth check while the ask is still listening. */
  const retryStartPushes = async (
    askId: string,
    wakeStart: number,
    push: HeyLifeActivityPush,
    initial: readonly { clientId: string | null; token: string }[]
  ) => {
    let pending = [...initial];
    for (const wait of retryMs) {
      await Bun.sleep(wait);
      const ask = readHeyLifeAsk(db, askId);
      const latest = latestPushOf(ask?.latest);
      if (
        ask?.isOver === true ||
        !latest ||
        !("listening" in latest.state.phase)
      ) {
        return;
      }
      const nextPending: { clientId: string | null; token: string }[] = [];
      await Promise.all(
        pending.map(async (entry) => {
          if (
            (await sendStartTo(
              entry.clientId,
              entry.token,
              push,
              wakeStart
            )) === "retry"
          ) {
            nextPending.push(entry);
          }
        })
      );
      pending = nextPending;
      if (pending.length === 0) {
        return;
      }
    }
  };

  /** Sends ask `askId`'s latest state to each activity still owed it, or holds it for the first activity's token. */
  const flush = async (askId: string): Promise<HeyLifeTold> => {
    const ask = readHeyLifeAsk(db, askId);
    const push = latestPushOf(ask?.latest);
    if (!ask || !push) {
      return NOTHING_OWED;
    }
    const seq = ask.latestSeq;
    const wakeStart = ask.wakeStart.getTime();
    const owed = owedTokensOf(db, askId, seq);
    if (owed.length === 0) {
      if (activityCountOf(db, askId) > 0 || ask.sentSeq >= seq) {
        return NOTHING_OWED;
      }
      record(db, "apns.skipped", {
        about: "heyLife",
        msSinceWake: now() - wakeStart,
        phase: phaseName(push.state.phase),
        reason: "no_activity_token",
      });
      return { held: true, sent: false, taken: true };
    }
    // A state kept as a start goes as an update: the activity is there.
    const sent =
      push.event === "start" ? { ...push, event: "update" as const } : push;
    const outcomes = await Promise.all(
      owed.map(async ({ clientId, token }) => {
        const auth = await authorizeToken(
          clientId,
          token,
          sent.state.phase,
          wakeStart
        );
        if (auth === "revoked") {
          dropHeyLifeToken(db, askId, token, clientId);
          return "gone" as const;
        }
        if (auth === "unavailable") {
          return "failed" as const;
        }
        const outcome = await sendTo(token, sent, wakeStart);
        if (outcome === "gone") {
          dropHeyLifeToken(db, askId, token);
        } else if (outcome === "sent") {
          // Only this state: one kept meanwhile stays owed, and goes next in this ask's chain.
          markHeyLifeSent(db, askId, token, seq);
        }
        return outcome;
      })
    );
    const taken = !outcomes.includes("failed");
    // Only an actually sent terminal `end` closes the activity permanently; nonterminal `answered` updates keep it alive.
    if (taken && sent.event === "end") {
      cancelFinalize(askId);
      markHeyLifeOver(db, askId);
    }
    return { held: false, sent: outcomes.includes("sent"), taken };
  };

  /** Flushes again after each of `retryMs` while Apple can't take an activity's owed state. */
  const flushUntilTaken = async (askId: string) => {
    for (const wait of retryMs) {
      await Bun.sleep(wait);
      if ((await inOrder(askId, () => flush(askId))).taken) {
        return;
      }
    }
  };

  /**
   * Returns how long (ms) to keep `phase` nonterminal while follow-up speech or an in-flight transcription job can
   * still extend `askId`, or 0 when a bounded terminal `end` is due now.
   */
  const followUpWaitMsOf = (
    askId: string,
    phase: Phase,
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
        void finalizeAsk(askId).catch((error: unknown) =>
          record(db, "apns.failed", { about: "heyLife", error: String(error) })
        );
      },
      Math.max(1, delayMs)
    );
    timer.unref();
    finalizeTimers.set(askId, timer);
  };

  /**
   * Keeps `phase` as the ask's latest state. Once a terminal APNs `end` has been delivered (`isOver`) or queued for a
   * different entry, further updates are refused — ActivityKit permanently ends on `end` and cannot be revived by SQL.
   * While follow-up speech can still be pending, final phases are sent as nonterminal `update`s with a bounded timer.
   */
  const keep = (
    askId: string,
    phase: Phase,
    {
      asked,
      forceTerminal = false,
      wake,
    }: { asked?: string | null; forceTerminal?: boolean; wake: Wake }
  ) => {
    const ask = readHeyLifeAsk(db, askId);
    const latest = latestPushOf(ask?.latest);
    if (ask?.isOver === true) {
      return false;
    }
    const prevEntry = latest ? entryIdOf(latest.state.phase) : undefined;
    const nextEntry = entryIdOf(phase);
    if (latest?.event === "end") {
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
      latest &&
      isFinalPhase(latest.state.phase) &&
      !isFinalPhase(phase)
    ) {
      return false;
    }
    const first = ask
      ? { end: ask.wakeEnd.getTime(), start: ask.wakeStart.getTime() }
      : wake;
    const nowMs = now();
    const waitMs = forceTerminal
      ? 0
      : followUpWaitMsOf(askId, phase, nowMs, first.end);
    const isTerminal = isFinalPhase(phase) && waitMs === 0;
    const nextAsked = isNewerEntry ? asked : (asked ?? latest?.state.asked);
    if (
      !isNewerEntry &&
      !isTerminal &&
      latest &&
      latest.event === "update" &&
      JSON.stringify(latest.state.phase) === JSON.stringify(phase) &&
      latest.state.asked === activityWordsOf(nextAsked)
    ) {
      if (waitMs > 0) {
        scheduleFinalize(askId, waitMs);
      }
      return true;
    }
    keepHeyLifeState(
      db,
      askId,
      heyLifeActivityPushOf({
        asked: nextAsked,
        id: askId,
        isTerminal,
        joinsUntil: heyLifeJoinsUntilOf(first.end),
        now: nowMs,
        phase,
        wake: first,
      }),
      { wake: first }
    );
    if (waitMs > 0) {
      scheduleFinalize(askId, waitMs);
    } else {
      cancelFinalize(askId);
    }
    return true;
  };

  /** Promotes a nonterminal final phase to terminal `end` once no follow-up can still be pending (or the hard cap hits). */
  const finalizeAsk = (askId: string): Promise<HeyLifeTold> =>
    inOrder(askId, async () => {
      const ask = readHeyLifeAsk(db, askId);
      const latest = latestPushOf(ask?.latest);
      if (!ask || ask.isOver || !latest || !isFinalPhase(latest.state.phase)) {
        cancelFinalize(askId);
        return NOTHING_OWED;
      }
      if (latest.event === "end") {
        cancelFinalize(askId);
        const told = await flush(askId);
        if (!told.taken) {
          void flushUntilTaken(askId).catch((error: unknown) =>
            record(db, "apns.failed", {
              about: "heyLife",
              error: String(error),
            })
          );
        }
        return told;
      }
      const wake = {
        end: ask.wakeEnd.getTime(),
        start: ask.wakeStart.getTime(),
      };
      const waitMs = followUpWaitMsOf(
        askId,
        latest.state.phase,
        now(),
        wake.end
      );
      if (waitMs > 0) {
        scheduleFinalize(askId, waitMs);
        return NOTHING_OWED;
      }
      keep(askId, latest.state.phase, {
        asked: latest.state.asked,
        forceTerminal: true,
        wake,
      });
      const told = await flush(askId);
      if (!told.taken) {
        void flushUntilTaken(askId).catch((error: unknown) =>
          record(db, "apns.failed", { about: "heyLife", error: String(error) })
        );
      }
      return told;
    });

  /** Checks all non-over asks with a held final phase, sending terminal `end` when due or scheduling their timer. */
  const finalizeDue = async () => {
    for (const askId of pendingHeyLifeAskIds(db)) {
      await finalizeAsk(askId);
    }
  };

  pruneHeyLifeAsks(db);
  void finalizeDue().catch((error: unknown) =>
    record(db, "apns.failed", { about: "heyLife", error: String(error) })
  );
  setInterval(() => {
    pruneHeyLifeAsks(db);
    void finalizeDue().catch((error: unknown) =>
      record(db, "apns.failed", { about: "heyLife", error: String(error) })
    );
  }, PRUNE_EVERY_MS).unref();

  /** The ask a wake belongs to: the phone's, as its wake post named it, else one of its own. */
  const askOf = (wakeStart: number) =>
    askIdOfWake(db, wakeStart) ?? activityIdOf(wakeStart);

  return {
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
      const push = heyLifeActivityPushOf({
        id: askId,
        isStart: !hasActivity,
        joinsUntil: heyLifeJoinsUntilOf(wake.end),
        now: now(),
        phase: { listening: {} },
        wake,
      });
      // Listening is shown either way, by the phone or this start: only a later state is owed to an activity.
      keepHeyLifeState(db, askId, push, { isShown: true, wake });
      if (hasActivity) {
        return;
      }
      const tokens = listStartTokens(db);
      if (tokens.length === 0) {
        record(db, "apns.skipped", {
          about: "heyLife",
          msSinceWake: now() - wake.start,
          phase: "listening",
          reason: "no_start_token",
        });
        return;
      }
      const retryTokens: { clientId: string | null; token: string }[] = [];
      await Promise.all(
        tokens.map(async (entry) => {
          if (
            (await sendStartTo(
              entry.clientId,
              entry.token,
              push,
              wake.start
            )) === "retry"
          ) {
            retryTokens.push(entry);
          }
        })
      );
      if (retryTokens.length > 0 && retryMs.length > 0) {
        void retryStartPushes(askId, wake.start, push, retryTokens).catch(
          (error: unknown) =>
            record(db, "apns.failed", {
              about: "heyLife",
              error: String(error),
            })
        );
      }
    },
    /** The recording that holds the wake went to transcription: no more speech joins the ask. */
    transcribing(wakeStart: number): Promise<HeyLifeTold> {
      const askId = askOf(wakeStart);
      return inOrder(askId, () => {
        const latest = latestPushOf(readHeyLifeAsk(db, askId)?.latest);
        if (!latest || !("listening" in latest.state.phase)) {
          return Promise.resolve(NOTHING_OWED);
        }
        keep(
          askId,
          { transcribing: {} },
          { wake: { end: wakeStart, start: wakeStart } }
        );
        return flush(askId);
      });
    },
    /** Life's state of the ask holding the wake that started at `wakeStart`: answering and its steps, or the outcome. */
    told(
      wakeStart: number,
      phase: Phase,
      asked?: string | null
    ): Promise<HeyLifeTold> {
      const askId = askOf(wakeStart);
      return inOrder(askId, () =>
        keep(askId, phase, {
          asked,
          wake: { end: wakeStart, start: wakeStart },
        })
          ? flush(askId)
          : Promise.resolve(NOTHING_OWED)
      );
    },
    /**
     * Clears Live Activity tokens for one revoked phone client (or all when `clientId` is omitted). Clears held
     * `latest` words and pending finalization timers only when `clearAsks` is true or `clientId` is omitted.
     */
    clearTokens(opts: { clearAsks?: boolean; clientId?: string } = {}): {
      activityTokens: number;
      asksCleared: number;
      startTokens: number;
    } {
      const counts = clearHeyLifeTokens(db, opts);
      if (opts.clearAsks === true || opts.clientId === undefined) {
        cancelAllFinalize();
      }
      record(db, "apns.live_activity_tokens_cleared", counts);
      return counts;
    },
    /**
     * A phone's token, bound to its verified OAuth `clientId`: its push-to-start one (no `askId`), or an activity's of
     * an ask, which gets the ask's owed state, tried again here while Apple can't take it (no one else would: its
     * sender was told it was held). Resolves after the first try.
     */
    async tokenStored(
      token: string,
      askId: string | undefined,
      clientId: string
    ) {
      record(db, "apns.token_stored", {
        kind: askId === undefined ? "liveActivityStart" : "liveActivity",
        token: tokenPrefix(token),
      });
      if (askId === undefined) {
        storeStartToken(db, token, clientId);
        return;
      }
      storeHeyLifeToken(db, askId, token, clientId);
      const first = await inOrder(askId, () => flush(askId));
      if (!first.taken) {
        void flushUntilTaken(askId).catch((error: unknown) =>
          record(db, "apns.failed", { about: "heyLife", error: String(error) })
        );
      }
    },
  };
}

export type HeyLifeActivities = ReturnType<typeof heyLifeActivities>;
