// Pushes to the phone: background pushes when processing has news, and alerts (a card, an appointment, a voice ask
// heard). Each one is composed from what a push may say (`apns-request.ts`, over `@life/push-relay/push`) and sent
// through `pusherFor`: the app's own .p8 key when this install holds it, signs and sends itself; every other install
// sends through the push relay, which holds that key.

import {
  apnsPusherFrom,
  type Pusher,
  type Transport,
} from "@life/push-relay/apns-request";
import type { Push } from "@life/push-relay/push";
import type { Db } from "@voice/db";
import { alertPushToken } from "@voice/db/schema";
import { eq } from "drizzle-orm";
import type { Config } from "../config";
import { type Fields, record, tokenPrefix } from "../events";
import { apnsPusherFrom, type Pusher, type Transport } from "./apns-request";
import type { Config } from "./config";
import { type Fields, record, tokenPrefix } from "./events";

// Above the relay's own 10 s to Apple plus a cold start, so its answer comes back rather than a timeout.
const RELAY_TIMEOUT_MS = 20_000;

/**
 * Sends one push through the push relay (`life-push.fly.dev`) instead of to Apple: what leaves this Mac for it is the
 * phone's push token and the push itself (a kind, a level, opaque push ids, never a word of the owner's or Life's); it
 * signs them with the app's key and forwards them to Apple's push service, keeping none (SECURITY.md, "What leaves the
 * Mac"). It stops when no phone app is paired, or when the app is removed: Apple refuses its token, which is dropped.
 */
export const pushRelayPusher =
  (url: string): Pusher =>
  async (token, push) => {
    const response = await fetch(url, {
      body: JSON.stringify({ push, token }),
      headers: { "content-type": "application/json" },
      method: "POST",
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
    });
    return {
      apnsId: response.headers.get("apns-id") ?? undefined,
      body: await response.text(),
      status: response.status,
    };
  };

// With the app's own key (the developer's install only, never a user's) it signs and sends its pushes itself; otherwise
// through the push relay. `transport` is the test's way to see the direct request.
export function pusherFor(config: Config, transport?: Transport): Pusher {
  const { APNS_ENVIRONMENT, APNS_TOPIC, PUSH_RELAY_URL } = config;
  return (
    apnsPusherFrom(config, APNS_ENVIRONMENT, APNS_TOPIC, transport) ??
    pushRelayPusher(PUSH_RELAY_URL)
  );
}

// The phone's push token, one row (`alert_push_token`), for alerts and silent pushes alike.
export function storePushToken(db: Db, pushToken: string) {
  db.insert(alertPushToken)
    .values({ id: 1, pushToken })
    .onConflictDoUpdate({ set: { pushToken }, target: alertPushToken.id })
    .run();
}

export function latestPushToken(db: Db) {
  const row = db
    .select({ pushToken: alertPushToken.pushToken })
    .from(alertPushToken)
    .where(eq(alertPushToken.id, 1))
    .get();
  return row?.pushToken ?? null;
}

// Sends one push to the phone's latest token and records it: `apns.sent` with what it was for,
// the push's own kind and Life's push id when it has one (a card's: so a push Life accepted is
// traced to Apple's answer; null for a nudge or `decisions.removed`), APNs' status, id and reason, and the token's first characters;
// `apns.failed` when no answer came; `apns.skipped` without a token, so it sends nothing. A
// token APNs calls dead (410: the app was removed; or BadDeviceToken) is dropped, unless a fresh
// one already replaced it: pushes wait for the phone's next token instead of failing on the old
// one. Never throws. What reached Apple's yes: `sent`, else the reason it didn't (`no_token`, Apple's, or `failed`).
export async function sendPush(
  db: Db,
  pusher: Pusher,
  about: string,
  push: Push,
  fields: Fields = {}
): Promise<{ reason?: string; sent: boolean }> {
  let logged: Fields = { about, ...fields };
  const started = performance.now();
  try {
    const pushToken = latestPushToken(db);
    if (!pushToken) {
      record(db, "apns.skipped", {
        ...logged,
        reason: "no_token",
      });
      return { reason: "no_token", sent: false };
    }
    logged = { ...logged, token: tokenPrefix(pushToken) };
    const response = await pusher(pushToken, push);
    const reason = response.status === 200 ? null : reasonOf(response.body);
    if (response.status === 410 || reason === "BadDeviceToken") {
      db.delete(alertPushToken)
        .where(eq(alertPushToken.pushToken, pushToken))
        .run();
      record(db, "apns.token_dropped", logged);
    }
    record(db, "apns.sent", {
      ...logged,
      apnsId: response.apnsId ?? null,
      kind: push.kind,
      ms: Math.round(performance.now() - started),
      pushId: "pushId" in push ? push.pushId : null,
      reason,
      status: response.status,
    });
    return response.status === 200
      ? { sent: true }
      : { reason: reason || String(response.status), sent: false };
  } catch (error) {
    record(db, "apns.failed", { ...logged, error: String(error) });
    return { reason: "failed", sent: false };
  }
}

// APNs answers a refusal with {"reason": "BadDeviceToken"}.
function reasonOf(body: string) {
  try {
    return String(JSON.parse(body).reason);
  } catch {
    return body.slice(0, 100);
  }
}

// A notice another app of the owner's asks for (Life: each card, an appointment it added, each voice ask it heard, the
// cards that left its inbox), recorded with `about: "notice"`. Never throws.
export const phoneNotice = (db: Db, pusher: Pusher) => (notice: Push) =>
  sendPush(db, pusher, "notice", notice);

export type Notice = ReturnType<typeof phoneNotice>;

/** What a nudge is for: a transcript or a summary is ready, audio waits to be sent, the Mac checked in, or (`open`) the phone should wake him. */
type NudgeReason =
  | "check_in"
  | "open"
  | "resumed"
  | "summary"
  | "transcript"
  | "upload";

// A silent push telling the phone a transcript or a summary is ready, so it collects it now
// instead of at its next poll, or that it holds audio to send (`upload`, latency.ts askForUploads),
// or the Mac's check-in every 15 minutes (`check_in`): the phone answers with a heartbeat (what the
// owner is doing now, for Life) and moves its "Life hasn't checked in" notice further.
// Background pushes go at priority 5: iOS may hold or drop them, and the phone still polls while it
// waits on the server. `open` is the visible one: it asks the owner to open the app, as the Pendant
// holds audio to sync. Never throws.
export function phoneNudger(db: Db, pusher: Pusher) {
  return async (ready: NudgeReason, fields: Fields = {}) => {
    await sendPush(
      db,
      pusher,
      "processing",
      ready === "open" ? { kind: "voice.waiting" } : { kind: "voice.ready" },
      { ready, ...fields }
    );
  };
}

export type Nudge = ReturnType<typeof phoneNudger>;
