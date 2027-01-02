// Pushes to the phone: background pushes when processing has news, and alerts (a card, an appointment, a voice ask
// heard). Each one is composed from what a push may say (`apns-request.ts`, over `@life/push-relay/push`) and sent
// through `pusherFor`: the app's own .p8 key when this install holds it, signs and sends itself; every other install
// sends through the push relay, which holds that key. An Android phone's go through the relay from every install.

import type { Pusher, Transport } from "@life/push-relay/apns-request";
import {
  apnsPusherFrom,
  packedActivityToken,
  pushTokenDigest,
} from "@life/push-relay/apns-request";
import type { Push } from "@life/push-relay/push";
import { GOOGLE_TOKEN, isForGoogle, RelayPush } from "@life/push-relay/push";
import type { Db } from "@voice/db";

import type { Fields } from "../store/index";
import {
  deletePushToken,
  listPushTokens,
  record,
  tokenPrefix,
} from "../store/index";
import type { PushConfig } from "./config";

// Above the relay's own 10 s to Apple plus a cold start, so its answer comes back rather than a timeout.
const RELAY_TIMEOUT_MS = 20_000;

/**
 * Sends one push through the push relay (`life-push.fly.dev`) instead of to Apple: what leaves this Mac for it is the
 * phone's push token and the push itself (a kind, a level, opaque push ids, never a word of the owner's or Life's); it
 * signs them with the app's key and forwards them to Apple's push service, keeping none (SECURITY.md, "What leaves the
 * Mac"). An Android phone's go on to Google's push service instead, ids only. It stops when no phone app is paired, or
 * when the app is removed: its push service refuses its token, which is dropped.
 */
export const pushRelayPusher =
  (url: string): Pusher =>
  async (token, push) => {
    const body = JSON.stringify({
      push: RelayPush.parse(push),
      token: push.kind === "liveActivity" ? packedActivityToken(token) : token,
    });
    if (Buffer.byteLength(body) > 4096)
      return { status: 413, body: "PayloadTooLarge" };
    const response = await fetch(url, {
      body,
      headers: { "content-type": "application/json" },
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
    });
    const host = response.headers.get("apns-environment");
    return {
      host: host === "production" || host === "sandbox" ? host : undefined,
      apnsId: response.headers.get("apns-id") ?? undefined,
      body: await response.text(),
      status: response.status,
    };
  };

// With the app's own key (the developer's install only, never a user's) it signs and sends its pushes to Apple itself;
// otherwise, and always for Google, whose key the relay alone holds, through the push relay. `transport` is the test's way to see the direct request.
export function pusherFor(config: PushConfig, transport?: Transport): Pusher {
  const { APNS_ENVIRONMENT, APNS_TOPIC, pushRelayUrl } = config;
  const relay = pushRelayPusher(pushRelayUrl);
  const apple =
    apnsPusherFrom(config, APNS_ENVIRONMENT, APNS_TOPIC, transport) ?? relay;
  return (token, push) =>
    (GOOGLE_TOKEN.test(token) ? relay : apple)(token, push);
}

// Sends one push to every registered phone token (an Android one only what it takes, `isForGoogle`) and records each answer: `apns.sent` with what it was for,
// the push's own kind and Life's push id when it has one (a card's: so a push Life accepted is
// traced to Apple's answer; null for a nudge or `requestsForOwner.removed`), APNs' status, id and reason, the host that
// answered and its number of requests, and the token's first characters;
// `apns.failed` when no answer came; `apns.skipped` without a token, so it sends nothing. A
// token APNs calls dead (410: the app was removed; or BadDeviceToken) is dropped independently,
// without disturbing the owner's other paired devices. Never throws. `sent` once every iPhone's push is answered and one was
// taken, Google's still going (Life waits 2 s for a `thread.heard`, sent before its answer, which must come after it on the
// iPhone too); with no yes from Apple, Google's counts; else the reason none was (`no_token`, `not_for_android` when only Android phones are paired and none takes this kind, Apple's
// or Google's, or `failed`).
export async function sendPush(
  db: Db,
  pusher: Pusher,
  about: string,
  push: Push,
  fields: Fields = {},
  except: string[] = []
): Promise<{ reason?: string; sent: boolean }> {
  const baseLogged: Fields = { about, kind: push.kind, ...fields };
  try {
    const paired = listPushTokens(db);
    const takers = paired.filter(
      (token) => isForGoogle(push) || !GOOGLE_TOKEN.test(token)
    );
    if (takers.length === 0) {
      const reason = paired.length === 0 ? "no_token" : "not_for_android";
      record(db, "apns.skipped", { ...baseLogged, reason });
      return { reason, sent: false };
    }
    const tokens = takers.filter((t) => !except.includes(pushTokenDigest(t)));
    if (tokens.length === 0) {
      return { reason: "excepted", sent: false };
    }
    const sendTo = (some: string[]) =>
      Promise.all(
        some.map((pushToken) =>
          sendPushToToken(db, pusher, pushToken, push, baseLogged)
        )
      );
    // Not waited for below when an iPhone took it, so it records its own failure.
    const google = sendTo(
      tokens.filter((token) => GOOGLE_TOKEN.test(token))
    ).catch((error: unknown) => {
      record(db, "apns.failed", { ...baseLogged, error: String(error) });
      return [{ reason: "failed", sent: false }];
    });
    const apple = await sendTo(
      tokens.filter((token) => !GOOGLE_TOKEN.test(token))
    );
    const results = apple.some((r) => r.sent)
      ? apple
      : [...apple, ...(await google)];
    if (results.some((r) => r.sent)) {
      return { sent: true };
    }
    return { reason: results[0]?.reason ?? "failed", sent: false };
  } catch (error) {
    record(db, "apns.failed", { ...baseLogged, error: String(error) });
    return { reason: "failed", sent: false };
  }
}

async function sendPushToToken(
  db: Db,
  pusher: Pusher,
  pushToken: string,
  push: Push,
  baseLogged: Fields
): Promise<{ reason?: string; sent: boolean }> {
  const logged: Fields = { ...baseLogged, token: tokenPrefix(pushToken) };
  const started = performance.now();
  try {
    const response = await pusher(pushToken, push);
    const reason = response.status === 200 ? null : reasonOf(response.body);
    if (response.status === 410 || reason === "BadDeviceToken") {
      deletePushToken(db, pushToken);
      record(db, "apns.token_dropped", logged);
    }
    record(db, "apns.sent", {
      ...logged,
      apnsId: response.apnsId ?? null,
      // The APNs host that answered and how many requests it took; absent through the relay, which keeps them.
      ...(response.host === undefined
        ? {}
        : { attempts: response.attempts ?? 1, host: response.host }),
      ms: Math.round(performance.now() - started),
      pushId: "pushId" in push ? push.pushId : null,
      reason,
      status: response.status,
    });
    return response.status === 200
      ? { sent: true }
      : {
          reason:
            reason !== null && reason !== "" ? reason : String(response.status),
          sent: false,
        };
  } catch (error) {
    record(db, "apns.failed", { ...logged, error: String(error) });
    return { reason: "failed", sent: false };
  }
}

// APNs answers a refusal with {"reason": "BadDeviceToken"}.
function reasonOf(body: string) {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null && "reason" in parsed) {
      return String(parsed.reason);
    }
    return "undefined";
  } catch {
    return body.slice(0, 100);
  }
}

// A notice another app of the owner's asks for (Life: each card, an appointment it added, each voice ask it heard, the
// cards no longer open), recorded with `about: "notice"`. Never throws.
export const phoneNotice =
  (db: Db, pusher: Pusher) => (notice: Push, except?: string[]) =>
    sendPush(db, pusher, "notice", notice, {}, except);

export type Notice = ReturnType<typeof phoneNotice>;

/** What a nudge is for: a transcript or a summary is ready, audio waits to be sent, the Mac checked in, or (`open`) the phone should wake him. */
type NudgeReason =
  | "check_in"
  | "open"
  | "resumed"
  | "summary"
  | "transcript"
  | "upload";

/** Minimum gap between background `voice.ready` nudges: caps all nudges at 60/hour so bursts stay well below the relay's 300/hour limit. */
const READY_COALESCE_MS = 60_000;

interface PendingNudge {
  coalesced: number;
  fields: Fields;
  ready: NudgeReason;
}

const defaultSchedule = (fn: () => void, ms: number): (() => void) => {
  const id: ReturnType<typeof setTimeout> = setTimeout(fn, ms);
  id.unref();
  return (): void => {
    clearTimeout(id);
  };
};

// A silent push telling the phone a transcript or a summary is ready, so it collects it now
// instead of at its next poll, or that it holds audio to send (`upload`, latency.ts askForUploads),
// or the Mac's check-in every 15 minutes (`check_in`): the phone answers with a heartbeat (what the
// owner is doing now, for Life) and moves its "Life hasn't checked in" notice further.
// Background pushes go at priority 5: iOS may hold or drop them, and the phone still polls while it
// waits on the server. Bursts within `READY_COALESCE_MS` send the first immediately and coalesce the
// rest into one trailing push. `open` is the visible alert (`voice.waiting`): never coalesced. Never throws.
export function phoneNudger(
  db: Db,
  pusher: Pusher,
  {
    coalesceMs = READY_COALESCE_MS,
    now = (): number => performance.now(),
    schedule = defaultSchedule,
  }: {
    coalesceMs?: number;
    now?: () => number;
    schedule?: (fn: () => void, ms: number) => () => void;
  } = {}
): (ready: NudgeReason, fields?: Fields) => Promise<void> {
  let lastSentAt: number = Number.NEGATIVE_INFINITY;
  let pending: PendingNudge | undefined;
  let cancelTimer: (() => void) | undefined;

  const sendReady = async (
    ready: NudgeReason,
    fields: Fields
  ): Promise<void> => {
    const result: { reason?: string; sent: boolean } = await sendPush(
      db,
      pusher,
      "processing",
      { kind: "voice.ready" },
      { ready, ...fields }
    );
    if (result.reason === "no_token") {
      lastSentAt = Number.NEGATIVE_INFINITY;
    }
  };

  const flushPending = (): void => {
    cancelTimer = undefined;
    const next: PendingNudge | undefined = pending;
    pending = undefined;
    if (next !== undefined) {
      lastSentAt = now();
      void sendReady(next.ready, {
        ...next.fields,
        coalesced: next.coalesced,
      }).catch((error: unknown) => {
        record(db, "apns.failed", {
          about: "processing",
          error: String(error),
          kind: "voice.ready",
          ready: next.ready,
        });
      });
    }
  };

  return async (ready: NudgeReason, fields: Fields = {}): Promise<void> => {
    if (ready === "open") {
      await sendPush(
        db,
        pusher,
        "processing",
        { kind: "voice.waiting" },
        { ready, ...fields }
      );
      return;
    }
    const elapsed: number = now() - lastSentAt;
    if (coalesceMs > 0 && elapsed < coalesceMs) {
      pending = {
        coalesced: (pending?.coalesced ?? 0) + 1,
        fields,
        ready,
      };
      cancelTimer ??= schedule(flushPending, Math.max(1, coalesceMs - elapsed));
      return;
    }
    cancelTimer?.();
    cancelTimer = undefined;
    pending = undefined;
    lastSentAt = now();
    await sendReady(ready, fields);
  };
}

export type Nudge = ReturnType<typeof phoneNudger>;
