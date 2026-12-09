// One APNs push, and nothing of the archive: what a request to Apple's push service is, the app's own .p8 key signing it
// over HTTP/2 with an ES256 provider token, and the words each kind says. `apns.ts` composes and records the pushes here;
// the push relay (`push-relay.ts`) deploys alone and holds that key for every other install. So this imports nothing of
// the server but Life's clock and push schema (push-relay/Dockerfile copies exactly what it reads).

import { createPrivateKey, type KeyObject, sign } from "node:crypto";
import { type ClientHttp2Session, connect } from "node:http2";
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

const RETRY_DELAYS_MS = [250, 750] as const;

// One persistent HTTP/2 session per APNs origin: avoids rapid reconnects in bursts (which Apple throttles/resets)
// while dropping and recreating the session on GOAWAY, close, error, or stream timeout.
const sessions = new Map<string, ClientHttp2Session>();

function sessionFor(origin: string): {
  reused: boolean;
  session: ClientHttp2Session;
} {
  const existing = sessions.get(origin);
  if (existing && !existing.closed && !existing.destroyed) {
    return { reused: true, session: existing };
  }
  const session = connect(origin);
  session.unref();
  const drop = () => {
    if (sessions.get(origin) === session) {
      sessions.delete(origin);
    }
  };
  session.on("close", drop);
  session.on("goaway", drop);
  session.on("error", drop);
  sessions.set(origin, session);
  return { reused: false, session };
}

function isStaleSessionError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return (
    code === "ERR_HTTP2_GOAWAY_SESSION" || code === "ERR_HTTP2_INVALID_SESSION"
  );
}

function postOnSession(
  origin: string,
  session: ClientHttp2Session,
  request: PushRequest
): Promise<PushResponse> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      session.off("error", onSessionError);
      fn();
    };
    const drop = () => {
      if (sessions.get(origin) === session) {
        sessions.delete(origin);
      }
    };
    const onSessionError = (err: Error) => {
      drop();
      finish(() => reject(err));
    };
    session.once("error", onSessionError);
    let stream: ReturnType<ClientHttp2Session["request"]>;
    try {
      stream = session.request({
        ":method": "POST",
        ":path": request.path,
        ...request.headers,
      });
    } catch (err) {
      drop();
      finish(() => reject(err));
      return;
    }
    stream.setTimeout(TIMEOUT_MS, () => {
      drop();
      session.destroy();
      finish(() => reject(new Error("APNs timed out")));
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
      finish(() => resolve({ apnsId, body, status }));
    });
    stream.on("error", (err: Error) => {
      drop();
      finish(() => reject(err));
    });
    stream.end(request.body);
  });
}

export const http2Post: Transport = async (origin, request) => {
  const { reused, session } = sessionFor(origin);
  try {
    return await postOnSession(origin, session, request);
  } catch (err) {
    if (reused && isStaleSessionError(err)) {
      const fresh = sessionFor(origin);
      return await postOnSession(origin, fresh.session, request);
    }
    throw err;
  }
};

/** Sends one push to the phone's token, as APNs answers. */
export type Pusher = (token: string, push: Push) => Promise<PushResponse>;

/**
 * The app's own key signing and sending: each push at `/3/device/<token>` on the device's APNs host, composed by
 * `apnsRequestOf` for `topic`, with a provider token renewed every `TOKEN_RENEW_S`; transient transport failures
 * (timeouts, resets) retry up to twice with short backoff, and a token the host calls bad is tried once on the other
 * host. `transport` is the test's way to see the request.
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
  transport: Transport = http2Post,
  pause: (ms: number) => Promise<void> = (ms) => Bun.sleep(ms)
): Pusher {
  const key = createPrivateKey(privateKey);
  const origin = ORIGINS[environment];
  const other =
    ORIGINS[environment === "production" ? "sandbox" : "production"];
  let issuedAt = 0;
  let token = "";
  const sendWithRetry = async (
    to: string,
    req: PushRequest,
    attempt = 0
  ): Promise<PushResponse> => {
    try {
      return await transport(to, req);
    } catch (error) {
      if (attempt >= RETRY_DELAYS_MS.length) {
        throw error;
      }
      await pause(RETRY_DELAYS_MS[attempt] ?? 250);
      return sendWithRetry(to, req, attempt + 1);
    }
  };
  return async (pushToken, push) => {
    const now = Math.floor(clock().getTime() / 1000);
    if (now - issuedAt >= TOKEN_RENEW_S) {
      issuedAt = now;
      token = providerToken(key, keyId, teamId, now);
    }
    const request = apnsRequestOf(push, topic);
    const send = (to: string) =>
      sendWithRetry(to, {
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
