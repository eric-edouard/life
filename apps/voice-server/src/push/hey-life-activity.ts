// The Hey Life Live Activity, driven from the Mac (the owner's decision of 21 Dec 2026, "A! with some of the best of B"):
// a push-to-start to every phone the moment a wake opening an ask is marked, unless the phone shows the activity
// already, then one push on each change of state: transcribing when the recording that holds the wake goes to
// transcription (`jobs.ts`), and answering, its steps and the outcome from Life (`POST /notifications/hey-life`). Each
// goes to the ask's own activity token (`PUT /notifications/live-activity-token`), keyed by the ask's id, the phone's
// and the Mac's alike. Its latest state is kept in the archive until sent (`store/hey-life-asks.ts`): one with no token
// yet goes the moment the phone hands it over, and a restart loses none. Pushes for one ask go one at a time, in order.
// Priority 10, a stale date on each state but an outcome (`@life/push-relay/apns-request`). Every push is an `apns.sent`
// (or `apns.skipped`) of `about: "heyLife"` with its event, its phase and `msSinceWake`: the wake → state timings.

import type { Pusher, Wake } from "@life/push-relay/apns-request";
import {
  activityIdOf,
  heyLifeActivityPushOf,
  isFinalPhase,
} from "@life/push-relay/apns-request";
import type { HeyLifeActivityPush } from "@life/push-relay/push";
import { clock } from "@life/server/src/core/clock";
import { ASK_JOIN_GAP_MS } from "@life/server/src/core/quiet";
import type { Db } from "@voice/db";

import {
  askIdOfWake,
  deleteStartToken,
  dropHeyLifeToken,
  keepHeyLifeState,
  listStartTokens,
  markHeyLifeSent,
  markHeyLifeWake,
  readHeyLifeAsk,
  record,
  storeHeyLifeToken,
  storeStartToken,
  tokenPrefix,
} from "../store/index";

type Phase = HeyLifeActivityPush["state"]["phase"];

/**
 * What became of a state: `taken` once nothing more is owed for it here (sent, held for the activity's token, or its
 * activity gone), false when Apple couldn't be reached or refused for now, so its sender tries again.
 */
export interface HeyLifeTold {
  held: boolean;
  sent: boolean;
  taken: boolean;
}

const phaseName = (phase: Phase) => Object.keys(phase)[0] ?? "unknown";
const isGone = (status: number, body: string) =>
  status === 410 || body.includes("BadDeviceToken");

export function heyLifeActivities(
  db: Db,
  pusher: Pusher,
  now: () => number = () => clock().getTime()
) {
  // One chain per ask: its pushes reach Apple in the order they were composed.
  const chains = new Map<string, Promise<unknown>>();
  const inOrder = <T>(askId: string, work: () => Promise<T>): Promise<T> => {
    const next = (chains.get(askId) ?? Promise.resolve()).then(work, work);
    const tail = next.catch(() => undefined);
    chains.set(askId, tail);
    void tail.then(() => {
      if (chains.get(askId) === tail) {
        chains.delete(askId);
      }
    });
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

  /** Sends ask `askId`'s latest state if it is still owed, or holds it for the activity's token. */
  const flush = async (askId: string): Promise<HeyLifeTold> => {
    const ask = readHeyLifeAsk(db, askId);
    const push = ask?.latest;
    if (!ask || !push || ask.sentSeq >= ask.latestSeq) {
      return { held: false, sent: false, taken: true };
    }
    const wakeStart = ask.wakeStart.getTime();
    if (ask.token === null) {
      record(db, "apns.skipped", {
        about: "heyLife",
        msSinceWake: now() - wakeStart,
        phase: phaseName(push.state.phase),
        reason: "no_activity_token",
      });
      return { held: true, sent: false, taken: true };
    }
    const seq = ask.latestSeq;
    // A state kept as a start goes as an update: the activity is there.
    const outcome = await sendTo(
      ask.token,
      push.event === "start" ? { ...push, event: "update" } : push,
      wakeStart
    );
    if (outcome === "gone") {
      dropHeyLifeToken(db, ask.token);
    }
    // Only this state: one kept meanwhile stays owed, and goes next in this ask's chain.
    if (outcome !== "failed") {
      markHeyLifeSent(db, askId, seq);
    }
    return {
      held: false,
      sent: outcome === "sent",
      taken: outcome !== "failed",
    };
  };

  /** Keeps `phase` as the ask's latest state, unless an outcome is kept already and this is not one. */
  const keep = (
    askId: string,
    phase: Phase,
    { asked, wake }: { asked?: string | null; wake: Wake }
  ) => {
    const ask = readHeyLifeAsk(db, askId);
    const latest = ask?.latest;
    if (latest && isFinalPhase(latest.state.phase) && !isFinalPhase(phase)) {
      return false;
    }
    const first = ask
      ? { end: ask.wakeEnd.getTime(), start: ask.wakeStart.getTime() }
      : wake;
    keepHeyLifeState(
      db,
      askId,
      heyLifeActivityPushOf({
        asked: asked ?? latest?.state.asked,
        id: askId,
        joinsUntil: first.end + ASK_JOIN_GAP_MS,
        now: now(),
        phase,
        wake: first,
      }),
      { wake: first }
    );
    return true;
  };

  /** The ask a wake belongs to: the phone's, as its wake post named it, else one of its own. */
  const askOf = (wakeStart: number) =>
    askIdOfWake(db, wakeStart) ?? activityIdOf(wakeStart);

  return {
    /**
     * The phone marked a wake of ask `askId` (the phone's; its own when the phone named none). On the wake opening the
     * ask, a push-to-start of "Listening" to every phone, unless the phone shows the activity already (`hasActivity`,
     * the app in front); a wake that joined an ask starts nothing.
     */
    async marked(
      wake: Wake,
      hasActivity: boolean,
      askId = activityIdOf(wake.start)
    ) {
      if (!markHeyLifeWake(db, askId, wake)) {
        return;
      }
      const push = heyLifeActivityPushOf({
        id: askId,
        isStart: !hasActivity,
        joinsUntil: wake.end + ASK_JOIN_GAP_MS,
        now: now(),
        phase: { listening: {} },
        wake,
      });
      // Listening is shown either way, by the phone or this start: only a later state is owed to the activity.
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
        const latest = readHeyLifeAsk(db, askId)?.latest;
        if (!latest || !("listening" in latest.state.phase)) {
          return Promise.resolve({ held: false, sent: false, taken: true });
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
          : Promise.resolve({ held: false, sent: false, taken: true })
      );
    },
    /** A phone's token: its push-to-start one (no `askId`), or an ask's activity's, which gets the ask's owed state. */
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
      await inOrder(askId, () => flush(askId));
    },
  };
}

export type HeyLifeActivities = ReturnType<typeof heyLifeActivities>;
