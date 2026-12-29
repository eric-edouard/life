// One APNs push, and nothing of the archive: what a request to Apple's push service is, the app's own .p8 key signing it
// over HTTP/2 with an ES256 provider token, and the words each kind says. The voice server's `apns.ts` composes and
// records the pushes here; the push relay (`relay.ts`) deploys alone and holds that key for every other install. So this
// imports nothing outside this folder (`imports.test.ts` checks).

import type { KeyObject } from "node:crypto";
import { createPrivateKey, sign } from "node:crypto";
import type { ClientHttp2Session } from "node:http2";
import { connect } from "node:http2";

import type {
  ActivityAround,
  HeyLifeActivityPush,
  HeyLifePhase,
  LifeActivityPush,
  LifeActivityState,
  Push,
  RelayPush,
} from "./push";

/** An Apple device's push token, hex: what the app uploads (`routes/health.ts`) and what the relay accepts on the wire. */
export const PUSH_TOKEN = /^[0-9a-f]{16,512}$/;

/** A push token as Life names it to the voice server (`POST /notifications`, `except`): never itself in a path. */
export const pushTokenDigest = (token: string): string =>
  new Bun.CryptoHasher("sha256").update(token).digest("hex").slice(0, 32);

export interface PushRequest {
  body: string;
  headers: Record<string, string>;
  path: string;
}
export interface PushResponse {
  // APNs' id for the notification, to quote to Apple.
  apnsId?: string | undefined;
  /** How many requests it took (transport retries and the other host included), when this process sent it itself. */
  attempts?: number | undefined;
  body: string;
  /** The APNs host that gave this answer, or Google, when this process sent it itself. */
  host?: ApnsHost | "google" | undefined;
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
const SECONDS_PER_MINUTE = 60;
const TOKEN_RENEW_MINUTES = 30;
const TOKEN_RENEW_S = TOKEN_RENEW_MINUTES * SECONDS_PER_MINUTE;
const TIMEOUT_MS = 10_000;
const FIRST_RETRY_DELAY_MS = 250;
const SECOND_RETRY_DELAY_MS = 750;
const MS_PER_SECOND = 1000;
const HTTP_BAD_REQUEST = 400;
const HTTP_OK = 200;
/** The most tokens whose host a pusher remembers; the oldest is forgotten first. */
const HOSTS_REMEMBERED = 10_000;

const providerToken = (
  key: KeyObject,
  keyId: string,
  teamId: string,
  issuedAt: number
): string => {
  const part = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${part({ alg: "ES256", kid: keyId })}.${part({ iat: issuedAt, iss: teamId })}`;
  const signature = sign("sha256", Buffer.from(input), {
    dsaEncoding: "ieee-p1363",
    key,
  });
  return `${input}.${signature.toString("base64url")}`;
};

const RETRY_DELAYS_MS = [FIRST_RETRY_DELAY_MS, SECOND_RETRY_DELAY_MS] as const;

// One persistent HTTP/2 session per APNs origin: avoids rapid reconnects in bursts (which Apple throttles/resets)
// while dropping and recreating the session on GOAWAY, close, error, or stream timeout.
const sessions = new Map<string, ClientHttp2Session>();

const sessionFor = (origin: string): ClientHttp2Session => {
  const existing = sessions.get(origin);
  if (existing && !existing.closed && !existing.destroyed) {
    return existing;
  }
  const session = connect(origin);
  session.unref();
  const drop = (): void => {
    if (sessions.get(origin) === session) {
      sessions.delete(origin);
    }
  };
  session.on("close", drop);
  session.on("goaway", drop);
  session.on("error", drop);
  sessions.set(origin, session);
  return session;
};

export const http2Post: Transport = (origin, request) =>
  new Promise((resolve, reject) => {
    const session = sessionFor(origin);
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

/** Sends one push to the phone's token, as APNs answers. */
export type Pusher = (token: string, push: RelayPush) => Promise<PushResponse>;

type ApnsHost = keyof typeof ORIGINS;

/** Each push token's host that last accepted it, in memory, the oldest forgotten first past `HOSTS_REMEMBERED` (a Map keeps insertion order). */
const acceptedHosts = (): {
  forget: (pushToken: string) => void;
  of: (pushToken: string) => ApnsHost | undefined;
  remember: (pushToken: string, host: ApnsHost) => void;
} => {
  const hosts = new Map<string, ApnsHost>();
  return {
    forget: (pushToken: string): void => {
      hosts.delete(pushToken);
    },
    of: (pushToken: string): ApnsHost | undefined => hosts.get(pushToken),
    remember: (pushToken: string, host: ApnsHost): void => {
      hosts.delete(pushToken);
      hosts.set(pushToken, host);
      const oldest = hosts.keys().next().value;
      if (hosts.size > HOSTS_REMEMBERED && oldest !== undefined) {
        hosts.delete(oldest);
      }
    },
  };
};

/**
 * The app's own key signing and sending: each push at `/3/device/<token>` on the device's APNs host, composed by
 * `apnsRequestOf` for `topic`, with a provider token renewed every `TOKEN_RENEW_S`; transient transport failures
 * (timeouts, resets) retry up to twice with short backoff, and a token the host calls bad is tried once on the other
 * host. The host that last accepted a token is tried first for it next time (in memory only, never logged), so a phone
 * on the other host costs one request, not two. `transport` is the test's way to see the request.
 */
export const apnsPusher = (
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
  pause: (ms: number) => Promise<void> = (ms: number): Promise<void> =>
    Bun.sleep(ms)
): Pusher => {
  const key = createPrivateKey(privateKey);
  const accepted = acceptedHosts();
  let issuedAt = 0;
  let token = "";
  const sendWithRetry = async (
    to: string,
    req: PushRequest,
    tried: { n: number },
    attempt = 0
  ): Promise<PushResponse> => {
    tried.n += 1;
    try {
      return await transport(to, req);
    } catch (error) {
      if (attempt >= RETRY_DELAYS_MS.length) {
        throw error;
      }
      await pause(RETRY_DELAYS_MS[attempt] ?? FIRST_RETRY_DELAY_MS);
      return await sendWithRetry(to, req, tried, attempt + 1);
    }
  };
  return async (pushToken: string, push: RelayPush): Promise<PushResponse> => {
    const now = Math.floor(Date.now() / MS_PER_SECOND);
    if (now - issuedAt >= TOKEN_RENEW_S) {
      issuedAt = now;
      token = providerToken(key, keyId, teamId, now);
    }
    const request = apnsRequestOf(push, topic);
    const tried = { n: 0 };
    const send = async (host: keyof typeof ORIGINS): Promise<PushResponse> => {
      const answer = await sendWithRetry(
        ORIGINS[host],
        {
          ...request,
          headers: { ...request.headers, authorization: `bearer ${token}` },
          path: `/3/device/${pushToken}`,
        },
        tried
      );
      if (answer.status === HTTP_OK) {
        accepted.remember(pushToken, host);
      }
      return { ...answer, attempts: tried.n, host };
    };
    const tryFirst = accepted.of(pushToken) ?? environment;
    const first = await send(tryFirst);
    if (
      !(
        first.status === HTTP_BAD_REQUEST &&
        first.body.includes("BadDeviceToken")
      )
    ) {
      return first;
    }
    // A token of the other host (an Ad Hoc OTA build's is production, an Xcode build's sandbox; 5 Dec 2026): try it there.
    // Its answer stands: still bad there drops the token (forgotten here too); a passing outage keeps it.
    accepted.forget(pushToken);
    return await send(tryFirst === "production" ? "sandbox" : "production");
  };
};

/**
 * The pusher the install's own key makes, when its env holds all three (its id, its .p8 and the team's id), and nothing
 * when one is missing: `apns.ts` then goes through the relay, and the relay refuses to start without a key.
 */
export const apnsPusherFrom = (
  env: {
    APNS_KEY_ID?: string | undefined;
    APNS_PRIVATE_KEY?: string | undefined;
    APNS_TEAM_ID?: string | undefined;
  },
  environment: keyof typeof ORIGINS,
  topic: string,
  transport?: Transport
): Pusher | undefined => {
  const { APNS_KEY_ID, APNS_PRIVATE_KEY, APNS_TEAM_ID } = env;
  if (
    typeof APNS_KEY_ID !== "string" ||
    APNS_KEY_ID === "" ||
    typeof APNS_PRIVATE_KEY !== "string" ||
    APNS_PRIVATE_KEY === "" ||
    typeof APNS_TEAM_ID !== "string" ||
    APNS_TEAM_ID === ""
  ) {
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
};

/** The words an alert shows, per kind: the one place they live (a card's own text is written by the phone, from the connector). */
const ALERTS: Record<
  Exclude<
    Push["kind"],
    "chat.messages.removed" | "requestsForOwner.removed" | "voice.ready"
  >,
  { body: string; category?: string; thread?: string; title: string }
> = {
  "calendar.added": {
    body: "Added to your calendar",
    category: "life.calendar",
    title: "Life",
  },
  // Incoming chat message: fixed generic fallback words; NotificationService rewrites from `read_chat_notification`.
  "chat.message": {
    body: "Open Life to read it.",
    category: "life.chat.message.unread",
    thread: "life-chat-message",
    title: "New message",
  },
  // A local exact alert match: fixed generic words, zero private text leaves the Mac.
  "exactAlert.matched": {
    body: "Open Life to see what matched.",
    title: "Life alert",
  },
  "hostMove.started": {
    body: "Open Life to connect your new computer.",
    title: "Moving your Life",
  },
  "hostUpdate.available": {
    body: "Tap to see what's new and update your computer.",
    title: "Life update ready",
  },
  "notifications.test": {
    body: "This is how Life reaches you.",
    title: "Notifications work",
  },
  "requestForOwner.new": {
    body: "Tap to see what it asks.",
    category: "life.requestForOwner",
    thread: "life-requests-for-owner",
    title: "Life needs your answer",
  },
  "thread.answered": {
    body: "Tap to read the answer.",
    category: "life.thread",
    thread: "life-thread",
    title: "Life answered you",
  },
  "thread.failed": {
    body: "Open Life to see what happened.",
    category: "life.thread",
    thread: "life-thread",
    title: "Life couldn't finish this",
  },
  "thread.heard": {
    body: "On it.",
    category: "life.thread",
    thread: "life-thread",
    title: "Life heard you",
  },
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

/** The owner's words for a wake just heard (21 Dec 2026): the alert that starts the activity, as the phone's own says. */
const HEARD = { body: "Life is listening…", title: "Hey Life request heard" };
const SECONDS = 1000;
const ANSWER_STAYS_S = 300;
const END_STAYS_S = 900;

/** Apple takes 4 KB: what a state may weigh here, with `aps` and a start's alert around it. */
const MAX_CONTENT_BYTES = 3600;

/**
 * An ask by voice also as an app on 0.17.0 or older reads it, its own keys beside the new ones: each app ignores the
 * other's. When both don't fit, the ones of the app as old as the computer that sent it.
 * shortcut: goes with `HeyLifeActivityPush`.
 */
const stateForAnyPhone = (
  state: LifeActivityState,
  isFromOlder: boolean
): object => {
  if (!("heyLife" in state.lead)) {
    return state;
  }
  const older = state.lead.heyLife.state;
  const both = { ...older, ...state };
  if (Buffer.byteLength(JSON.stringify(both)) <= MAX_CONTENT_BYTES) {
    return both;
  }
  return isFromOlder ? older : state;
};

/** An older computer's push as today's: nothing beside the ask, written now. */
const asLifeActivity = ({
  event,
  staleAt,
  state,
}: HeyLifeActivityPush): LifeActivityPush => ({
  event,
  kind: "liveActivity",
  priority: 10,
  state: {
    ...NOTHING_AROUND,
    at: referenceSecondsOf(Date.now()),
    id: state.id,
    lead: { heyLife: { state } },
  },
  ...(staleAt === undefined ? {} : { staleAt }),
  ...(event === "end"
    ? { stays: "answered" in state.phase ? ANSWER_STAYS_S : END_STAYS_S }
    : {}),
});

/**
 * A Live Activity push (`liveactivity`, its own topic): the phone's state as `content-state`, Apple's
 * `timestamp` so the newest wins, its `stale-date`. A start is push-to-start: the activity's type, an alert (Apple
 * requires one, so the phone lights up as its local start does) and `input-push-token` (iOS 18: the system wakes the
 * app with the new activity's update token). Apple's budget pays for priority 10, so its composer keeps that for news.
 */
const liveActivityOf = (
  push: LifeActivityPush,
  topic: string,
  isFromOlder = false
): Omit<PushRequest, "path"> => ({
  body: JSON.stringify({
    aps: {
      "content-state": stateForAnyPhone(push.state, isFromOlder),
      event: push.event,
      timestamp: Math.floor(Date.now() / SECONDS),
      ...(push.staleAt === undefined ? {} : { "stale-date": push.staleAt }),
      ...(push.event === "end"
        ? {
            "dismissal-date":
              Math.floor(Date.now() / SECONDS) + (push.stays ?? 0),
          }
        : {}),
      ...(push.event === "start"
        ? {
            // No sound: the phone's own notification already sounded for this wake (`HeyLifeLiveActivity`).
            alert: HEARD,
            attributes: {},
            "attributes-type": isFromOlder
              ? "HeyLifeActivityAttributes"
              : "LifeActivityAttributes",
            "input-push-token": 1,
          }
        : {}),
    },
  }),
  headers: {
    "apns-priority": String(push.priority),
    "apns-push-type": "liveactivity",
    "apns-topic": `${topic}.push-type.liveactivity`,
  },
});

/**
 * One push, composed: what it says and how it interrupts. An alert carries the kind's fixed words, `level` as Apple's
 * `interruption-level` (a passive one makes no sound), and the app's own `kind` beside `aps` for local wording:
 * the phone routes on it and names it among his notifications (`apns-collapse-id`), and a card's or an appointment's
 * category lets it rewrite the words from the connector. A new card's also wakes the app (`content-available`), which
 * reads the cards again for the Home Screen widget. A background push has no alert, sound or badge (Apple refuses
 * them on one) and goes at priority 5, where iOS may hold it: what it says is also read in the foreground.
 */
export const apnsRequestOf = (
  push: RelayPush,
  topic: string
): Omit<PushRequest, "path"> => {
  if (push.kind === "liveActivity") {
    return liveActivityOf(push, topic);
  }
  if (push.kind === "heyLife.activity") {
    // Its phone is most likely as old: one that isn't knows no such activity, and its notification stands in.
    return liveActivityOf(asLifeActivity(push), topic, true);
  }
  if (push.kind === "chat.messages.removed") {
    return backgroundOf(topic, {
      kind: "chat.messages.removed",
      removed: push.removed,
    });
  }
  if (push.kind === "requestsForOwner.removed") {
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
        ...(push.kind === "requestForOwner.new" || push.kind === "chat.message"
          ? { "content-available": 1 }
          : {}),
        "mutable-content": 1,
        // An answer may have set or moved a reminder: the app is woken to take its rings (`ringing`).
        // A host move started: wake the app in the background so it persists moving state even without a tap.
        ...(push.kind === "thread.answered" || push.kind === "hostMove.started"
          ? { "content-available": 1 }
          : {}),
        ...(category ? { category } : {}),
        ...(thread ? { "thread-id": thread } : {}),
        ...(level ? { "interruption-level": level } : {}),
        ...(level === "passive" ? {} : { sound: "default" }),
      },
      kind: push.kind,
      ...(pushId ? { pushId } : {}),
    }),
    headers: {
      ...(pushId ? { "apns-collapse-id": pushId } : {}),
      "apns-priority": "10",
      "apns-push-type": "alert",
      "apns-topic": topic,
    },
  };
};

// The Live Activity's state as the Mac pushes it (`LifeActivityPush`): one composer, so every sender writes the phone's
// `LifeActivityState` the same way.

/** 1 January 2001 in seconds since 1970: the phone's default `Date` coding counts from it. */
const REFERENCE_EPOCH_S = 978_307_200;
/** The longest words a state carries (`push.ts`): a longer one is cut at a word, with an ellipsis. */
const MAX_WORDS = 300;
/** How long after its join window an ask with no entry turns stale (the phone's `SpokenAskState.noNewsAfter`). */
export const NO_NEWS_AFTER_MS = 180_000;
/** Life posts what it is doing at least this often while an activity lives, so its phone can tell a quiet computer. */
export const ACTIVITY_HEARTBEAT_MS = 300_000;
/** How long a state Life posted stays trusted: two heartbeats missed, and a minute. */
export const ACTIVITY_STALE_AFTER_MS = 2 * ACTIVITY_HEARTBEAT_MS + 60_000;

/** An instant (ms since 1970) as the phone decodes a `Date`. */
export const referenceSecondsOf = (ms: number) =>
  ms / MS_PER_SECOND - REFERENCE_EPOCH_S;

/** One id per wake, the same from either sender: a UUID drawn from its start. */
export const activityIdOf = (wakeStartMs: number) => {
  const hex = new Bun.CryptoHasher("sha256")
    .update(`hey-life:${wakeStartMs}`)
    .digest("hex");
  const variant = (8 + (Number.parseInt(hex.slice(16, 17), 16) % 4)).toString(
    16
  );
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
};

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Words as a state carries them: trimmed, none for empty, cut at `MAX_WORDS` UTF-16 units (what the schema counts) on a
 * word, or else a grapheme, boundary, never inside an emoji or a surrogate pair, with an ellipsis.
 */
export const activityWordsOf = (text: string | null | undefined) => {
  const words = text?.trim().replaceAll(/\s+/g, " ") ?? "";
  if (words === "") {
    return undefined;
  }
  if (words.length <= MAX_WORDS) {
    return words;
  }
  let cut = "";
  let atSpace = "";
  for (const { segment } of GRAPHEMES.segment(words)) {
    if (cut.length + segment.length > MAX_WORDS - 1) {
      break;
    }
    if (segment === " ") {
      atSpace = cut;
    }
    cut += segment;
  }
  const head = atSpace.length >= MAX_WORDS / 2 ? atSpace : cut;
  return `${head}…`;
};

export interface Wake {
  end: number;
  start: number;
}

/** Whether nothing moves the ask on after this phase: an answer, or an entry ended without one. */
export const isFinalPhase = (phase: HeyLifePhase) =>
  "answered" in phase || "entryEnded" in phase;

/** Nothing beside the ask: what a state holds before Life took it. */
const NOTHING_AROUND: ActivityAround = {
  agentCount: 0,
  agents: [],
  agentsLead: false,
};

/** When a state turns stale, in seconds since 1970: before Life took the ask its no-news bound, then Life's heartbeats. */
const staleAtOf = (phase: HeyLifePhase, joinsUntilMs: number, nowMs: number) =>
  Math.ceil(
    ("listening" in phase || "transcribing" in phase
      ? joinsUntilMs + NO_NEWS_AFTER_MS
      : nowMs + ACTIVITY_STALE_AFTER_MS) / MS_PER_SECOND
  );

/** The most a state may weigh: Apple takes 4 KB with what the relay and `aps` add around it. */
const MAX_STATE_BYTES = 3200;

/** `state` within `MAX_STATE_BYTES`: past it the agents go and their count stays, never the ask's own words. */
const withinBytes = (state: LifeActivityState): LifeActivityState =>
  Buffer.byteLength(JSON.stringify(state)) > MAX_STATE_BYTES
    ? { ...state, agents: [] }
    : state;

/** An ask as the Mac names it: one typed in the app by the phone's id, one by voice by its first wake too. */
export interface ActivityAsk {
  id: string;
  /** How long speech may still join it (ms): Life no longer knows once the entry exists, so its wake's end by default. */
  joinsUntil?: number;
  wake?: Wake;
}

const leadOf = (
  { id, joinsUntil, wake }: ActivityAsk,
  phase: HeyLifePhase,
  asked: string | undefined
): LifeActivityState["lead"] => {
  const words = asked === undefined ? {} : { asked };
  if (wake !== undefined) {
    const until = referenceSecondsOf(joinsUntil ?? wake.end);
    const { end, start } = wake;
    return {
      heyLife: {
        state: {
          ...words,
          id,
          joinsUntil: until,
          phase,
          wakes: [
            { end: referenceSecondsOf(end), start: referenceSecondsOf(start) },
          ],
        },
      },
    };
  }
  if ("listening" in phase || "transcribing" in phase) {
    throw new Error("only an ask by voice is heard before Life takes it");
  }
  return { asked: { state: { ...words, phase } } };
};

/** The push of an ask's state: `event` says whether it opens the activity, moves it on or ends it. */
export function lifeActivityPushOf({
  around = NOTHING_AROUND,
  ask,
  asked,
  event,
  isNews = true,
  now,
  phase,
}: {
  around?: ActivityAround;
  ask: ActivityAsk;
  asked?: string | null | undefined;
  event: LifeActivityPush["event"];
  /** False for agents alone or a sign of life: Apple may hold it. */
  isNews?: boolean;
  now: number;
  phase: HeyLifePhase;
}): LifeActivityPush {
  const until = ask.joinsUntil ?? ask.wake?.end ?? now;
  return {
    event,
    kind: "liveActivity",
    priority: isNews || event !== "update" ? 10 : 5,
    state: withinBytes({
      ...around,
      at: referenceSecondsOf(now),
      id: ask.id,
      lead: leadOf(ask, phase, activityWordsOf(asked)),
    }),
    ...(event === "end"
      ? { stays: "answered" in phase ? ANSWER_STAYS_S : END_STAYS_S }
      : { staleAt: staleAtOf(phase, until, now) }),
  };
}

/** The phase a pushed state's ask is in, whichever way it was asked. */
export const phaseOf = ({ lead }: LifeActivityState): HeyLifePhase =>
  "heyLife" in lead ? lead.heyLife.state.phase : lead.asked.state.phase;

/** The words of a pushed state's ask. */
export const askedOf = ({ lead }: LifeActivityState): string | undefined =>
  "heyLife" in lead ? lead.heyLife.state.asked : lead.asked.state.asked;
