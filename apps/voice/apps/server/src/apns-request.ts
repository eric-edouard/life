// One APNs push, and nothing of the archive: what a request to Apple's push service is, the app's own .p8 key signing it
// over HTTP/2 with an ES256 provider token, and the words each kind says. `apns.ts` composes and records the pushes here;
// the push relay (`push-relay.ts`) deploys alone and holds that key for every other install. So this imports nothing of
// the server but Life's clock and push schema (push-relay/Dockerfile copies exactly what it reads).

import { createPrivateKey, type KeyObject, sign } from "node:crypto";
import { connect } from "node:http2";
import { clock } from "@life/server/src/core/clock";
import type { Push } from "@life/server/src/core/push";
import project from "../../ios/project.yml";

/** The app's bundle id (`apps/ios/project.yml`): APNs' topic, and the server's default (`APNS_TOPIC`). */
export const APP_TOPIC: string = project.settings.base.PHONE_BUNDLE_ID;
/** The phone's push token, hex: what the app uploads (`routes/health.ts`) and what the relay accepts on the wire. */
export const PUSH_TOKEN = /^[0-9a-f]{16,512}$/;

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

/** Sends one push to the phone's token, as APNs answers. */
export type Pusher = (token: string, push: Push) => Promise<PushResponse>;

/**
 * The app's own key signing and sending: each push at `/3/device/<token>` on the device's APNs host, composed by
 * `apnsRequestOf` for `topic`, with a provider token renewed every `TOKEN_RENEW_S`; a token the host calls bad is tried
 * once on the other host. `transport` is the test's way to see
 * the request.
 */
export function apnsPusher(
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
  topic: string,
  transport: Transport = http2Post
): Pusher {
  const key = createPrivateKey(privateKey);
  const origin = ORIGINS[environment];
  const other =
    ORIGINS[environment === "production" ? "sandbox" : "production"];
  let issuedAt = 0;
  let token = "";
  return async (pushToken, push) => {
    const now = Math.floor(clock().getTime() / 1000);
    if (now - issuedAt >= TOKEN_RENEW_S) {
      issuedAt = now;
      token = providerToken(key, keyId, teamId, now);
    }
    const request = apnsRequestOf(push, topic);
    const send = (to: string) =>
      transport(to, {
        ...request,
        headers: { ...request.headers, authorization: `bearer ${token}` },
        path: `/3/device/${pushToken}`,
      });
    const first = await send(origin);
    if (!(first.status === 400 && first.body.includes("BadDeviceToken"))) {
      return first;
    }
    // A token of the other host (an Ad Hoc OTA build's is production, an Xcode build's sandbox; 5 Dec 2026): try it there.
    // ponytail: two requests per push for such a phone, nothing remembered; cache the host per token if pushes grow.
    // Its answer stands: still bad there drops the token; a passing outage keeps it.
    return send(other);
  };
}

/**
 * The pusher the install's own key makes, when its env holds all three (its id, its .p8 and the team's id), and nothing
 * when one is missing: `apns.ts` then goes through the relay, and the relay refuses to start without a key.
 */
export function apnsPusherFrom(
  env: {
    APNS_KEY_ID?: string | undefined;
    APNS_PRIVATE_KEY?: string | undefined;
    APNS_TEAM_ID?: string | undefined;
  },
  environment: keyof typeof ORIGINS,
  topic: string,
  transport?: Transport
): Pusher | undefined {
  const { APNS_KEY_ID, APNS_PRIVATE_KEY, APNS_TEAM_ID } = env;
  if (!(APNS_KEY_ID && APNS_PRIVATE_KEY && APNS_TEAM_ID)) {
    return undefined;
  }
  return apnsPusher(
    {
      environment,
      keyId: APNS_KEY_ID,
      privateKey: APNS_PRIVATE_KEY,
      teamId: APNS_TEAM_ID,
    },
    topic,
    transport
  );
}

/** The words an alert shows, per kind: the one place they live (a card's own text is written by the phone, from the connector). */
const ALERTS: Record<
  Exclude<Push["kind"], "decisions.removed" | "voice.ready">,
  { body: string; category?: string; thread?: string; title: string }
> = {
  "calendar.added": {
    body: "Added to your calendar",
    category: "life.calendar",
    title: "Life",
  },
  // A quick suggestion: the phone writes its draft's words from the connector (`read_quick_suggestions`).
  "chat.suggestions_ready": {
    body: "A draft is ready",
    category: "life.suggestion",
    title: "Life",
  },
  "decision.new": {
    body: "Tap to see what it asks.",
    category: "life.decision",
    thread: "life-decisions",
    title: "Life needs your answer",
  },
  "thread.answered": {
    body: "Tap to read the answer.",
    title: "Life answered you",
  },
  "thread.failed": {
    body: "Tap to see why.",
    title: "Life couldn't do what you asked",
  },
  "thread.heard": { body: "On it.", title: "Life heard you" },
  "voice.waiting": {
    body: "Your Pendant has audio waiting to sync.",
    title: "Open Life",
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
  if (push.kind === "decisions.removed") {
    return backgroundOf(topic, { removed: push.removed });
  }
  if (push.kind === "voice.ready") {
    return backgroundOf(topic, { voice: "processing" });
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
