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
  heyLifeActivityPushOf,
  isFinalPhase,
} from "@life/push-relay/apns-request";
import { HeyLifeActivityPush } from "@life/push-relay/push";
import type { Db } from "@voice/db";

import {
  activityCountOf,
  askIdOfWake,
  deleteStartToken,
  dropHeyLifeToken,
  heyLifeJoinsUntilOf,
  heyLifeNow,
  keepHeyLifeState,
  listStartTokens,
  markHeyLifeOver,
  markHeyLifeSent,
  markHeyLifeWake,
  owedTokensOf,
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

export function heyLifeActivities(
  db: Db,
  pusher: Pusher,
  {
    now = heyLifeNow,
    retryMs = TOKEN_RETRY_MS,
  }: { now?: () => number; retryMs?: readonly number[] } = {}
) {
  pruneHeyLifeAsks(db);
  setInterval(() => pruneHeyLifeAsks(db), PRUNE_EVERY_MS).unref();

  // One chain per ask: its pushes reach Apple in the order they were composed.
  const chains = new Map<string, Promise<unknown>>();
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
      owed.map(async (token) => {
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
    if (taken && isFinalPhase(push.state.phase)) {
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
   * Keeps `phase` as the ask's latest state, unless a newer entry already owns the ask, or the same entry is already
   * over/final and this is not a final update for it. A newer continuation entry (`nextEntry > prevEntry`) reopens
   * the ask so follow-up speech updates the Live Activity cleanly.
   */
  const keep = (
    askId: string,
    phase: Phase,
    { asked, wake }: { asked?: string | null; wake: Wake }
  ) => {
    const ask = readHeyLifeAsk(db, askId);
    const latest = latestPushOf(ask?.latest);
    const prevEntry = latest ? entryIdOf(latest.state.phase) : undefined;
    const nextEntry = entryIdOf(phase);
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
      (ask?.isOver === true ||
        (latest && isFinalPhase(latest.state.phase) && !isFinalPhase(phase)))
    ) {
      return false;
    }
    const first = ask
      ? { end: ask.wakeEnd.getTime(), start: ask.wakeStart.getTime() }
      : wake;
    keepHeyLifeState(
      db,
      askId,
      heyLifeActivityPushOf({
        asked: isNewerEntry ? asked : (asked ?? latest?.state.asked),
        id: askId,
        joinsUntil: heyLifeJoinsUntilOf(first.end),
        now: now(),
        phase,
        wake: first,
      }),
      { reopen: isNewerEntry, wake: first }
    );
    return true;
  };

  /** The ask a wake belongs to: the phone's, as its wake post named it, else one of its own. */
  const askOf = (wakeStart: number) =>
    askIdOfWake(db, wakeStart) ?? activityIdOf(wakeStart);

  return {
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
      await Promise.all(
        tokens.map(async (token) => {
          if ((await sendTo(token, push, wake.start)) === "gone") {
            deleteStartToken(db, token);
          }
        })
      );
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
     * A phone's token: its push-to-start one (no `askId`), or an activity's of an ask, which gets the ask's owed
     * state, tried again here while Apple can't take it (no one else would: its sender was told it was held). Resolves
     * after the first try.
     */
    async tokenStored(token: string, askId?: string) {
      record(db, "apns.token_stored", {
        kind: askId === undefined ? "liveActivityStart" : "liveActivity",
        token: tokenPrefix(token),
      });
      if (askId === undefined) {
        storeStartToken(db, token);
        return;
      }
      storeHeyLifeToken(db, askId, token);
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
