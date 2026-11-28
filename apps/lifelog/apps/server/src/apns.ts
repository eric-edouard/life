// Pushes to the phone: background pushes when processing has news, and alerts (a card, an appointment, a voice ask
// heard). Each one is composed from what a push may say (`@life/server/src/core/push`) and signed with the app's .p8 key
// over HTTP/2, with an ES256 provider token. An install holding that key (the developer's) signs and sends them itself;
// one without it sends no push yet.

import { createPrivateKey, type KeyObject, sign } from "node:crypto";
import { connect } from "node:http2";
import { clock } from "@life/server/src/core/clock";
import type { Push } from "@life/server/src/core/push";
import type { Db } from "@lifelog/db";
import { alertPushToken } from "@lifelog/db/schema";
import { eq } from "drizzle-orm";
import type { Config } from "./config";
import { type Fields, record, tokenPrefix } from "./events";

export interface PushRequest {
  body: string;
  headers: Record<string, string>;
  path: string;
}
export interface PushResponse {
  // APNs' id for the notification, to quote to Apple.
  apnsId?: string | undefined;
  body: string;
  status: number;
}
export type Transport = (
  origin: string,
  request: PushRequest
) => Promise<PushResponse>;

const ORIGINS = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
} as const;
// Apple refuses a provider token older than an hour and one renewed more often than every
// 20 minutes.
const TOKEN_RENEW_S = 30 * 60;
const TIMEOUT_MS = 10_000;

function providerToken(
  key: KeyObject,
  keyId: string,
  teamId: string,
  issuedAt: number
) {
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${part({ alg: "ES256", kid: keyId })}.${part({ iat: issuedAt, iss: teamId })}`;
  const signature = sign("sha256", Buffer.from(input), {
    dsaEncoding: "ieee-p1363",
    key,
  });
  return `${input}.${signature.toString("base64url")}`;
}

// ponytail: one HTTP/2 connection per push, fine at ~100 a day; keep a session open if
// pushes ever come in bursts (Apple frowns on rapid reconnects).
const http2Post: Transport = (origin, request) =>
  new Promise((resolve, reject) => {
    const session = connect(origin);
    session.setTimeout(TIMEOUT_MS, () =>
      session.destroy(new Error("APNs timed out"))
    );
    session.on("error", reject);
    const stream = session.request({
      ":method": "POST",
      ":path": request.path,
      ...request.headers,
    });
    let status = 0;
    let apnsId: string | undefined;
    let body = "";
    stream.setEncoding("utf8");
    stream.on("response", (headers) => {
      status = Number(headers[":status"]);
      apnsId = headers["apns-id"]?.toString();
    });
    stream.on("data", (chunk: string) => {
      body += chunk;
    });
    stream.on("end", () => {
      session.close();
      resolve({ apnsId, body, status });
    });
    stream.on("error", reject);
    stream.end(request.body);
  });

/**
 * Sends one request to `path` on the device's APNs host, signed with the app's own key: the provider token, renewed
 * every `TOKEN_RENEW_S`. What the push says and its headers are the composer's.
 */
export function apnsSigner(
  {
    environment,
    keyId,
    privateKey,
    teamId,
  }: {
    environment: keyof typeof ORIGINS;
    keyId: string;
    privateKey: string;
    teamId: string;
  },
  transport: Transport = http2Post
) {
  const key = createPrivateKey(privateKey);
  const origin = ORIGINS[environment];
  let issuedAt = 0;
  let token = "";
  return (path: string, request: Omit<PushRequest, "path">) => {
    const now = Math.floor(clock().getTime() / 1000);
    if (now - issuedAt >= TOKEN_RENEW_S) {
      issuedAt = now;
      token = providerToken(key, keyId, teamId, now);
    }
    return transport(origin, {
      ...request,
      headers: { ...request.headers, authorization: `bearer ${token}` },
      path,
    });
  };
}

/** Sends one push to the phone's token, as APNs answers. */
export type Pusher = (token: string, push: Push) => Promise<PushResponse>;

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

/** The words an alert shows, per kind: the one place they live (a card's own text is written by the phone, from the connector). */
const ALERTS: Record<
  Exclude<Push["kind"], "cards.removed" | "voice.ready">,
  { body: string; category?: string; thread?: string; title: string }
> = {
  "calendar.added": {
    body: "Added to your calendar",
    category: "life.calendar",
    title: "Life",
  },
  "card.new": {
    body: "New card",
    category: "life.card",
    thread: "life-cards",
    title: "Life",
  },
  "thread.answered": { body: "Open Life to read it.", title: "Life answered" },
  "thread.failed": {
    body: "Open Life to read it.",
    title: "Life couldn't do it",
  },
  "thread.heard": { body: "On it.", title: "Life heard you" },
  "voice.waiting": {
    body: "Your Pendant has audio waiting to sync.",
    title: "Open lifelog",
  },
};

const backgroundOf = (
  topic: string,
  fields: Record<string, unknown>
): Omit<PushRequest, "path"> => ({
  body: JSON.stringify({ aps: { "content-available": 1 }, ...fields }),
  headers: {
    "apns-priority": "5",
    "apns-push-type": "background",
    "apns-topic": topic,
  },
});

/**
 * One push, composed: what it says and how it interrupts. An alert carries the kind's fixed words, `level` as Apple's
 * `interruption-level` (a passive one makes no sound), and the app's own `kind` beside `aps` when it has a `pushId`:
 * the phone routes on it and names it among his notifications (`apns-collapse-id`), and a card's or an appointment's
 * category lets it rewrite the words from the connector. A background push has no alert, sound or badge (Apple refuses
 * them on one) and goes at priority 5, where iOS may hold it: what it says is also read in the foreground.
 */
export const apnsRequestOf = (
  push: Push,
  topic: string
): Omit<PushRequest, "path"> => {
  if (push.kind === "cards.removed") {
    return backgroundOf(topic, { removed: push.removed });
  }
  if (push.kind === "voice.ready") {
    return backgroundOf(topic, { lifelog: "processing" });
  }
  const { body, category, thread, title } = ALERTS[push.kind];
  const pushId = "pushId" in push ? push.pushId : undefined;
  const level = "level" in push ? push.level : undefined;
  return {
    body: JSON.stringify({
      aps: {
        alert: { body, title },
        ...(category ? { category, "mutable-content": 1 } : {}),
        ...(thread ? { "thread-id": thread } : {}),
        ...(level ? { "interruption-level": level } : {}),
        ...(level === "passive" ? {} : { sound: "default" }),
      },
      ...(pushId ? { kind: push.kind, pushId } : {}),
    }),
    headers: {
      ...(pushId ? { "apns-collapse-id": pushId } : {}),
      "apns-priority": "10",
      "apns-push-type": "alert",
      "apns-topic": topic,
    },
  };
};

// With the app's own key (the developer's install only, never a user's) it signs and sends its pushes itself; an
// install without that key sends no push yet. `transport` is the test's way to see the request.
export function pusherFor(
  config: Config,
  transport?: Transport
): Pusher | null {
  const {
    APNS_ENVIRONMENT,
    APNS_KEY_ID,
    APNS_PRIVATE_KEY,
    APNS_TEAM_ID,
    APNS_TOPIC,
  } = config;
  if (!(APNS_KEY_ID && APNS_PRIVATE_KEY && APNS_TEAM_ID)) {
    return null;
  }
  const signer = apnsSigner(
    {
      environment: APNS_ENVIRONMENT,
      keyId: APNS_KEY_ID,
      privateKey: APNS_PRIVATE_KEY,
      teamId: APNS_TEAM_ID,
    },
    transport
  );
  return (token, push) =>
    signer(`/3/device/${token}`, apnsRequestOf(push, APNS_TOPIC));
}

// Sends one push to the phone's latest token and records it: `apns.sent` with what it was for,
// the push's own kind, APNs' status, id and reason, and the token's first characters;
// `apns.failed` when no answer came; `apns.skipped` without a token or without the app's key on
// this install, so it sends nothing. A token APNs calls dead (410: the app was removed; or
// BadDeviceToken) is dropped, unless a fresh one already replaced it: pushes wait for the phone's
// next token instead of failing on the old one. Never throws.
export async function sendPush(
  db: Db,
  pusher: Pusher | null,
  about: string,
  push: Push,
  fields: Fields = {}
) {
  let logged: Fields = { about, ...fields };
  const started = performance.now();
  try {
    const pushToken = latestPushToken(db);
    if (!pushToken) {
      record(db, "apns.skipped", {
        ...logged,
        reason: "no_token",
      });
      return;
    }
    logged = { ...logged, token: tokenPrefix(pushToken) };
    if (!pusher) {
      record(db, "apns.skipped", {
        ...logged,
        reason: "no_key",
      });
      return;
    }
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
      reason,
      status: response.status,
    });
  } catch (error) {
    record(db, "apns.failed", { ...logged, error: String(error) });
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
export const phoneNotice = (db: Db, pusher: Pusher | null) => (notice: Push) =>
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
export function phoneNudger(db: Db, pusher: Pusher | null) {
  return (ready: NudgeReason, fields: Fields = {}) =>
    sendPush(
      db,
      pusher,
      "processing",
      ready === "open" ? { kind: "voice.waiting" } : { kind: "voice.ready" },
      { ready, ...fields }
    );
}

export type Nudge = ReturnType<typeof phoneNudger>;
