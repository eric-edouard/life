import { lifeActivityPushOf, phaseOf } from "@life/push-relay/apns-request";
// The Live Activity, driven from the Mac: what is true of any ask on it. Each state of an ask goes to every activity
// showing it, one per phone, by its token (`PUT /notifications/live-activity-token`), keyed by the ask's id, the phone's
// and the Mac's alike. Its latest state is kept in the archive until every activity has it (`store/hey-life-asks.ts`): an
// activity whose token comes later gets it then, and a restart loses none. Pushes for one ask go one at a time, in order.
// Every push is an `apns.sent` (or `apns.skipped`) of `about: "liveActivity"` with its event, its phase and
// `msSinceAsked`. It decides nothing about what an ask says or when it ends: Life does (`POST
// /notifications/live-activity`), and an ask by voice has its own rules on top (`hey-life-activity.ts`).
import type { ActivityAround, HeyLifePhase } from "@life/push-relay/push";
import { LifeActivityPush } from "@life/push-relay/push";
import type { Db } from "@voice/db";
import { z } from "zod";

import {
  activityCountOf,
  clearHeyLifeTokens,
  deleteStartToken,
  dropHeyLifeToken,
  hasNewerAsk,
  heyLifeNow,
  keepHeyLifeState,
  listStartTokens,
  markHeyLifeOver,
  markHeyLifeSent,
  owedTokensOf,
  readHeyLifeAsk,
  record,
  storeHeyLifeToken,
  storeStartToken,
  tokenPrefix,
} from "../store/index";
import type { ActivitySender } from "./protected-activity";
import { badActivityToken } from "./protected-activity";

/**
 * What became of a state: `taken` once nothing more is owed for it here (sent to every activity, held for an
 * activity's token, or the activity gone), false when Apple couldn't be reached or refused for now, so its sender
 * tries again.
 */
export interface ActivityTold {
  held: boolean;
  sent: boolean;
  taken: boolean;
}

export const NOTHING_OWED: ActivityTold = {
  held: false,
  sent: false,
  taken: true,
};
/** When a state owed to a token that just came goes again after Apple couldn't take it: no one else retries it. */
const TOKEN_RETRY_MS = [2000, 10_000, 60_000, 300_000];

/** What Life says of an ask: where it stands, what shows beside it, and whether its activity is over. */
export interface AskSnapshot {
  around?: ActivityAround;
  asked?: string | null | undefined;
  /** He deleted the ask: its activity goes at once, with no words. */
  isDeleted?: boolean;
  isEnd: boolean;
  isNews?: boolean;
  phase: HeyLifePhase;
}

/** An ask's latest state as kept: its push, and for a settled ask by voice whether Life still holds it open. */
const KeptState = LifeActivityPush.extend({ isHeld: z.boolean().optional() });
export type KeptState = z.infer<typeof KeptState>;
export const keptStateOf = (raw: unknown): KeptState | null =>
  KeptState.safeParse(raw).data ?? null;

const phaseName = (push: LifeActivityPush) =>
  Object.keys(phaseOf(push.state))[0] ?? "unknown";
const isGone = (status: number, body: string) =>
  status === 410 || badActivityToken(status, body);

/** Result of verifying whether a token's owning OAuth phone client is still paired with Life. */
export type ClientPairStatus = "paired" | "revoked" | "unavailable";
export type PairedClientCheck = (clientId: string) => Promise<ClientPairStatus>;

const PAIRED_CHECK_TIMEOUT_MS = 2000;

/**
 * Queries Life's loopback-only `GET /paired-phones/status/:clientId` endpoint behind its dedicated token.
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
        `${base}/paired-phones/status/${encodeURIComponent(clientId)}`,
        {
          headers: { authorization: `Bearer ${token}` },
          redirect: "error",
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

/** Sends, keeps and authorizes the activity's states: what every ask on it shares. */
export function lifeActivityDelivery(
  db: Db,
  pusher: ActivitySender,
  {
    isClientPaired = () => Promise.resolve("unavailable"),
    recordDeletion = () => Promise.resolve(false),
    now = heyLifeNow,
    retryMs = TOKEN_RETRY_MS,
  }: {
    isClientPaired?: PairedClientCheck;
    recordDeletion?: (askId: string) => Promise<boolean>;
    now?: () => number;
    retryMs?: readonly number[];
  } = {}
) {
  const failed = (error: unknown) =>
    record(db, "apns.failed", { about: "liveActivity", error: String(error) });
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
    push: LifeActivityPush,
    askedAt: number,
    clientId: string | null,
    seq: number,
    retryStart = false
  ): Promise<"sent" | "gone" | "failed" | "alreadyAccepted"> => {
    const logged = {
      about: "liveActivity",
      event: push.event,
      kind: push.kind,
      msSinceAsked: now() - askedAt,
      phase: phaseName(push),
      token: tokenPrefix(token),
    };
    const began = performance.now();
    try {
      if (clientId === null || clientId === "") return "failed";
      const current = () => {
        const ask = readHeyLifeAsk(db, push.state.id);
        if (
          !ask ||
          (ask.isOver && push.event !== "end") ||
          ask.latestSeq !== seq ||
          (push.event === "start" &&
            ((retryStart && activityCountOf(db, push.state.id, clientId) > 0) ||
              hasNewerAsk(db, askedAt)))
        )
          return false;
        const tokens =
          push.event === "start"
            ? listStartTokens(db)
            : owedTokensOf(db, push.state.id, seq);
        return tokens.some(
          (entry) => entry.token === token && entry.clientId === clientId
        );
      };
      if (!current()) return "failed";
      const response = await pusher(token, push, {
        askedAt,
        clientId,
        sequence: push.event === "start" ? 1 : seq + 1,
        current,
      });
      if (response === "alreadyAccepted") return response;
      record(db, response.status === 200 ? "apns.sent" : "apns.failed", {
        ...logged,
        ms: Math.round(performance.now() - began),
        reason: response.status === 200 ? null : "activity_delivery_failed",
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
    push: LifeActivityPush,
    askedAt: number
  ): Promise<ClientPairStatus> => {
    if (clientId === null || clientId === "") {
      record(db, "apns.token_dropped", {
        about: "liveActivity",
        msSinceAsked: now() - askedAt,
        phase: phaseName(push),
        reason: "unattributed_client",
        token: tokenPrefix(token),
      });
      return "revoked";
    }
    const status = await isClientPaired(clientId);
    if (status === "revoked") {
      record(db, "apns.token_dropped", {
        about: "liveActivity",
        msSinceAsked: now() - askedAt,
        phase: phaseName(push),
        reason: "client_revoked",
        token: tokenPrefix(token),
      });
    } else if (status === "unavailable") {
      record(db, "apns.skipped", {
        about: "liveActivity",
        msSinceAsked: now() - askedAt,
        phase: phaseName(push),
        reason: "auth_check_unavailable",
        token: tokenPrefix(token),
      });
    }
    return status;
  };

  /** Sends one push-to-start to an attributed token; returns `"retry"` for temporary failures. */
  const sendStartTo = async (
    clientId: string | null,
    token: string,
    push: LifeActivityPush,
    askedAt: number,
    retryStart = false
  ): Promise<"done" | "retry"> => {
    const auth = await authorizeToken(clientId, token, push, askedAt);
    if (auth === "revoked") {
      deleteStartToken(db, token, clientId);
      return "done";
    }
    if (auth === "unavailable") {
      return "retry";
    }
    const ask = readHeyLifeAsk(db, push.state.id);
    if (!ask || ask.isOver || ask.latestSeq !== 1) return "done";
    const outcome = await sendTo(
      token,
      push,
      askedAt,
      clientId,
      ask.latestSeq,
      retryStart
    );
    if (outcome === "failed") return "retry";
    if (outcome === "gone") {
      deleteStartToken(db, token, clientId);
    }
    return "done";
  };

  /** Retries push-to-start tokens after a temporary failure while the ask is still listening. */
  const retryStartPushes = async (
    askId: string,
    askedAt: number,
    push: LifeActivityPush,
    initial: readonly { clientId: string | null; token: string }[]
  ) => {
    let pending = [...initial];
    for (const wait of retryMs) {
      await Bun.sleep(wait);
      const ask = readHeyLifeAsk(db, askId);
      const latest = keptStateOf(ask?.latest);
      if (
        ask?.isOver === true ||
        !latest ||
        !("listening" in phaseOf(latest.state)) ||
        hasNewerAsk(db, askedAt)
      ) {
        return;
      }
      const nextPending: { clientId: string | null; token: string }[] = [];
      await Promise.all(
        pending.map(async (entry) => {
          if (
            !listStartTokens(db).some(
              (t) => t.clientId === entry.clientId && t.token === entry.token
            )
          )
            return;
          if (
            (await sendStartTo(
              entry.clientId,
              entry.token,
              push,
              askedAt,
              true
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

  /** Keeps Life's snapshot of typed ask `askId` as its latest state; false once it ended. */
  const keepSnapshot = (
    askId: string,
    askedAt: number,
    { around, asked, isDeleted, isEnd, isNews, phase }: AskSnapshot
  ) => {
    const ask = readHeyLifeAsk(db, askId);
    if (ask?.isOver === true) return false;
    const pending = keptStateOf(ask?.latest);
    // Keep the receipt and per-phone delivery progress through a caller retry.
    if (pending?.event === "end" && (isDeleted !== true || pending.stays === 0))
      return isEnd;
    const push = lifeActivityPushOf({
      around,
      ask: { id: askId },
      asked,
      event: isEnd ? "end" : "update",
      isNews,
      now: now(),
      phase,
    });
    keepHeyLifeState(
      db,
      askId,
      isDeleted === true ? { ...push, stays: 0 } : push,
      {
        wake: { end: askedAt, start: askedAt },
      }
    );
    return true;
  };

  /** Sends ask `askId`'s latest state to each activity still owed it, or holds it for the first activity's token. */
  const flush = async (askId: string): Promise<ActivityTold> => {
    const ask = readHeyLifeAsk(db, askId);
    const kept = keptStateOf(ask?.latest);
    if (!ask || !kept) {
      return NOTHING_OWED;
    }
    const { isHeld: _, ...push } = kept;
    const seq = ask.latestSeq;
    const askedAt = ask.wakeStart.getTime();
    const owed = owedTokensOf(db, askId, seq);
    if (owed.length === 0) {
      if (activityCountOf(db, askId) > 0 || ask.sentSeq >= seq) {
        return NOTHING_OWED;
      }
      record(db, "apns.skipped", {
        about: "liveActivity",
        msSinceAsked: now() - askedAt,
        phase: phaseName(push),
        reason: "no_activity_token",
      });
      // No phone may ever show it (the system's Live Activities switch): its words go with an ended ask's.
      if (push.event === "end") {
        markHeyLifeOver(db, askId);
      }
      return { held: true, sent: false, taken: true };
    }
    // A state kept as a start goes as an update: the activity is there.
    const sent =
      push.event === "start" ? { ...push, event: "update" as const } : push;
    const outcomes = await Promise.all(
      owed.map(async ({ clientId, token }) => {
        const auth = await authorizeToken(clientId, token, sent, askedAt);
        if (auth === "revoked") {
          dropHeyLifeToken(db, askId, token, clientId);
          return "gone" as const;
        }
        if (auth === "unavailable") {
          return "failed" as const;
        }
        const outcome = await sendTo(token, sent, askedAt, clientId, seq);
        if (outcome === "gone") {
          dropHeyLifeToken(db, askId, token, clientId);
        } else if (
          clientId !== null &&
          (outcome === "sent" || outcome === "alreadyAccepted")
        ) {
          // Only this state: one kept meanwhile stays owed, and goes next in this ask's chain.
          markHeyLifeSent(db, askId, token, seq, clientId);
        }
        return outcome;
      })
    );
    const taken = !outcomes.includes("failed");
    // Only an actually sent terminal `end` closes the activity permanently; nonterminal `answered` updates keep it alive.
    if (taken && sent.event === "end") {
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

  /** Flushes, then again by itself while Apple can't take it: for a state no sender waits on. Resolves after the first try. */
  const flushAndRetry = async (askId: string) => {
    const first = await flush(askId);
    if (!first.taken) {
      void flushUntilTaken(askId).catch(failed);
    }
    return first;
  };

  const deliverSnapshot = async (
    askId: string,
    snapshot: AskSnapshot,
    keep: (snapshot: AskSnapshot) => boolean
  ) => {
    if (snapshot.isDeleted !== true)
      return keep(snapshot) ? await flush(askId) : NOTHING_OWED;
    const { phase } = snapshot;
    if (!("answered" in phase))
      return { held: false, sent: false, taken: false };
    const kept = keep({
      isDeleted: true,
      isEnd: true,
      phase: { answered: { entry: phase.answered.entry } },
    });
    if (!(await recordDeletion(askId)))
      return { held: true, sent: false, taken: false };
    return kept ? await flush(askId) : NOTHING_OWED;
  };

  return {
    deliverSnapshot,
    /**
     * Clears Live Activity tokens for one revoked phone client (or all when `clientId` is omitted). Clears held
     * `latest` words only when `clearAsks` is true or `clientId` is omitted.
     */
    clearTokens(opts: { clearAsks?: boolean; clientId?: string } = {}) {
      const counts = clearHeyLifeTokens(db, opts);
      record(db, "apns.live_activity_tokens_cleared", counts);
      return counts;
    },
    failed,
    flush,
    flushAndRetry,
    inOrder,
    now,
    /** Push-to-start of `push` on every phone, tried again while Life can't say whether a phone is still paired. */
    async start(askId: string, push: LifeActivityPush, askedAt: number) {
      const tokens = listStartTokens(db);
      if (tokens.length === 0) {
        record(db, "apns.skipped", {
          about: "liveActivity",
          msSinceAsked: now() - askedAt,
          phase: phaseName(push),
          reason: "no_start_token",
        });
        return;
      }
      const retryTokens: { clientId: string | null; token: string }[] = [];
      await Promise.all(
        tokens.map(async (entry) => {
          if (
            (await sendStartTo(entry.clientId, entry.token, push, askedAt)) ===
            "retry"
          ) {
            retryTokens.push(entry);
          }
        })
      );
      if (retryTokens.length > 0 && retryMs.length > 0) {
        void retryStartPushes(askId, askedAt, push, retryTokens).catch(failed);
      }
    },
    /**
     * Life's snapshot of the typed ask `askId`, sent to its activity or kept for its token. Life alone says when it
     * ends: an ended one takes nothing more.
     */
    told(
      askId: string,
      askedAt: number,
      snapshot: AskSnapshot
    ): Promise<ActivityTold> {
      return inOrder(askId, () =>
        deliverSnapshot(askId, snapshot, (next) =>
          keepSnapshot(askId, askedAt, next)
        )
      );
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
      await inOrder(askId, () => flushAndRetry(askId));
    },
  };
}
