import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "bun:test";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import type { ServerHttp2Stream } from "node:http2";
import { createServer } from "node:http2";

import type { Pusher, PushRequest } from "@life/push-relay/apns-request";
import {
  apnsPusher,
  apnsRequestOf,
  http2Post,
  pushTokenDigest,
} from "@life/push-relay/apns-request";
import type { Push } from "@life/push-relay/push";
import { RelayPush } from "@life/push-relay/push";
import { sha256Hex } from "@life/server/src/core/hash";
import { z } from "zod";

import { OWNER_TOKEN, testConfig, testDb } from "../../test-support/testing";
import { createApp } from "../app";
import { services } from "../services";
import {
  latestPushToken,
  listPushTokens,
  storePushToken,
} from "../store/housekeeping/push-tokens";
import { phoneNotice, phoneNudger, pusherFor } from "./apns";

const PUSH_TOKEN = "ab".repeat(80);
const TOPIC = "com.example.app";
const PUSH_ID = "9f2c41d07ab35e68";
const { privateKey, publicKey } = generateKeyPairSync("ec", {
  namedCurve: "P-256",
});

let env: Awaited<ReturnType<typeof testDb>>;
let sent: { origin: string; request: PushRequest }[] = [];

const config = testConfig("http://localhost:1", {
  APNS_KEY_ID: "KEY1234567",
  APNS_PRIVATE_KEY: privateKey.export({
    format: "pem",
    type: "pkcs8",
  }),
  APNS_TEAM_ID: "TEAM123456",
  APNS_TOPIC: TOPIC,
  LIFE_TOKEN_HASH: sha256Hex("test-life-token"),
});
// The direct path, its request kept instead of sent.
const pusher = (status = 200, body = "") =>
  pusherFor(config, (origin, request) => {
    sent.push({ origin, request });
    return Promise.resolve({ apnsId: "apns-1", body, status });
  });
const appWith = (apns: Pusher) =>
  createApp(
    services(config, env.db, {
      apns,
      intelligence: null,
      search: null,
    })
  );

/**
 * A stand-in for the push relay on a port of its own, speaking its wire (`apps/push-relay/WIRE.md`): exactly
 * `{token, push}` with `push` a `Push`, answered as Apple answered `send`.
 */
const RelayRequest = z.strictObject({
  push: z.unknown(),
  token: z.string(),
});
const EventRow = z.object({
  fields: z.record(z.string(), z.unknown()),
  name: z.string(),
});

const serveRelay = (send: Pusher) =>
  Bun.serve({
    fetch: async (request) => {
      const { push, token } = RelayRequest.parse(await request.json());
      const answer = await send(token, RelayPush.parse(push));
      return new Response(answer.body, {
        headers:
          answer.apnsId !== undefined && answer.apnsId.length > 0
            ? { "apns-id": answer.apnsId }
            : {},
        status: answer.status,
      });
    },
    port: 0,
  });

beforeAll(() => {
  env = testDb();
});
afterAll(() => {
  env.drop();
});
beforeEach(() => {
  env.reset();
  sent = [];
});

const putToken = (
  app: ReturnType<typeof createApp>,
  token: string,
  bearer = OWNER_TOKEN
) =>
  app.request("/notifications/push-token", {
    body: JSON.stringify({ token }),
    headers: {
      Authorization: `Bearer ${bearer}`,
      "Content-Type": "application/json",
    },
    method: "PUT",
  });

const post = (app: ReturnType<typeof createApp>, push: unknown) =>
  app.request("/notifications", {
    body: JSON.stringify(push),
    headers: {
      Authorization: "Bearer test-life-token",
      "Content-Type": "application/json",
    },
    method: "POST",
  });

const sentBody = (index = -1): unknown =>
  JSON.parse(sent.at(index)?.request.body ?? "");

test("the provider token is an ES256 JWT Apple can verify", async () => {
  storePushToken(env.db, PUSH_TOKEN);
  await phoneNudger(env.db, pusher())("summary");
  expect(sent[0]?.origin).toBe("https://api.sandbox.push.apple.com");
  const auth = sent[0]?.request.headers.authorization ?? "";
  const [header, claims, signature] = auth.replace("bearer ", "").split(".");
  const decode = (part = ""): unknown =>
    JSON.parse(Buffer.from(part, "base64url").toString());
  expect(decode(header)).toEqual({ alg: "ES256", kid: "KEY1234567" });
  const parsedClaims = z
    .object({ iat: z.number(), iss: z.string() })
    .parse(decode(claims));
  expect(parsedClaims.iss).toBe("TEAM123456");
  expect(Math.abs(parsedClaims.iat - Date.now() / 1000)).toBeLessThanOrEqual(2);
  // WebCrypto checks the raw r‖s signature the way APNs does.
  const key = await crypto.subtle.importKey(
    "jwk",
    publicKey.export({ format: "jwk" }),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"]
  );
  const valid = await crypto.subtle.verify(
    { hash: "SHA-256", name: "ECDSA" },
    key,
    Buffer.from(signature ?? "", "base64url"),
    Buffer.from(`${header}.${claims}`)
  );
  expect(valid).toBe(true);
});

test("a token APNs calls dead is dropped, so pushes wait for the phone's next one", async () => {
  const push = pusher(410, JSON.stringify({ reason: "Unregistered" }));
  const app = appWith(push);
  expect((await putToken(app, PUSH_TOKEN)).status).toBe(200);
  await phoneNudger(env.db, push)("transcript");
  expect(sent).toHaveLength(1);
  expect(latestPushToken(env.db)).toBeNull();
  const res = await app.request(
    `/events?since=${new Date(Date.now() - 60_000).toISOString()}`,
    { headers: { Authorization: `Bearer ${OWNER_TOKEN}` } }
  );
  const seen = z.array(EventRow).parse(await res.json());
  expect(seen.find((e) => e.name === "apns.sent")?.fields).toMatchObject({
    about: "processing",
    apnsId: "apns-1",
    kind: "voice.ready",
    reason: "Unregistered",
    status: 410,
    token: "abababab",
  });
  expect(seen.map((e) => e.name)).toContain("apns.token_dropped");
});

// Regression: a card push Life logged as accepted is traced to Apple's answer by its push id.
test("a notice's APNs answer is recorded with Life's push id", async () => {
  storePushToken(env.db, PUSH_TOKEN);
  const push = pusher(
    400,
    JSON.stringify({ reason: "DeviceTokenNotForTopic" })
  );
  await phoneNotice(
    env.db,
    push
  )({ kind: "requestForOwner.new", level: "time-sensitive", pushId: PUSH_ID });
  const res = await appWith(push).request(
    `/events?since=${new Date(Date.now() - 60_000).toISOString()}`,
    { headers: { Authorization: `Bearer ${OWNER_TOKEN}` } }
  );
  const seen = z.array(EventRow).parse(await res.json());
  expect(seen.find((e) => e.name === "apns.sent")?.fields).toMatchObject({
    about: "notice",
    kind: "requestForOwner.new",
    pushId: PUSH_ID,
    reason: "DeviceTokenNotForTopic",
    status: 400,
  });
});

test("APNs' 429 or a failed answer never drops the phone's token", async () => {
  const push = pusher(429, JSON.stringify({ reason: "TooManyRequests" }));
  storePushToken(env.db, PUSH_TOKEN);
  await phoneNudger(env.db, push)("transcript");
  expect(latestPushToken(env.db)).toBe(PUSH_TOKEN);
  sent = [];
  await phoneNudger(env.db, pusher(500, ""))("transcript");
  expect(latestPushToken(env.db)).toBe(PUSH_TOKEN);
});

test("an install without the app's own key sends through the push relay, and records its answer", async () => {
  // A stand-in for the relay runs here, on a port of its own, keeping what it was asked to send.
  const forwarded: { push: RelayPush; token: string }[] = [];
  const relay: Pusher = (token, push) => {
    forwarded.push({ push, token });
    return Promise.resolve({ apnsId: "apns-relay-1", body: "", status: 200 });
  };
  const server = serveRelay(relay);
  const viaRelay = pusherFor(
    testConfig("http://localhost:1", {
      PUSH_RELAY_URL: `http://127.0.0.1:${server.port}/push`,
    })
  );
  storePushToken(env.db, PUSH_TOKEN);
  await phoneNudger(env.db, viaRelay)("summary", { job: "j1" });
  await server.stop(true);
  expect(forwarded).toEqual([
    { push: { kind: "voice.ready" }, token: PUSH_TOKEN },
  ]);
  const res = await appWith(viaRelay).request(
    `/events?since=${new Date(Date.now() - 60_000).toISOString()}`,
    { headers: { Authorization: `Bearer ${OWNER_TOKEN}` } }
  );
  const seen = z.array(EventRow).parse(await res.json());
  expect(seen.find((e) => e.name === "apns.sent")?.fields).toMatchObject({
    about: "processing",
    apnsId: "apns-relay-1",
    kind: "voice.ready",
    ready: "summary",
    status: 200,
    token: "abababab",
  });
  // Apple refusing the token through the relay drops it here too, as the direct path does.
  const dead = serveRelay(() =>
    Promise.resolve({
      body: JSON.stringify({ reason: "Unregistered" }),
      status: 410,
    })
  );
  storePushToken(env.db, PUSH_TOKEN);
  await phoneNudger(
    env.db,
    pusherFor(
      testConfig("http://localhost:1", {
        PUSH_RELAY_URL: `http://127.0.0.1:${dead.port}/push`,
      })
    )
  )("summary");
  await dead.stop(true);
  expect(latestPushToken(env.db)).toBeNull();
  const after = await appWith(viaRelay).request(
    `/events?since=${new Date(Date.now() - 60_000).toISOString()}`,
    { headers: { Authorization: `Bearer ${OWNER_TOKEN}` } }
  );
  const names = z
    .array(z.looseObject({ name: z.string() }))
    .parse(await after.json())
    .map((e) => e.name);
  expect(names).toContain("apns.token_dropped");
});

const GOOGLE_TOKEN = `${"c".repeat(22)}:APA91b${"x-_".repeat(40)}`;

/** Waits for what goes on after the answer, a second at most: the test's own check then says what is missing. */
const until = async (isDone: () => boolean) => {
  for (let i = 0; i < 200 && !isDone(); i += 1) {
    await Bun.sleep(5);
  }
};

test("an Android phone's pushes go through the relay even with the app's own key, an iPhone's never there, and it gets no sync nudge", async () => {
  const forwarded: { push: RelayPush; token: string }[] = [];
  let status = 200;
  const server = serveRelay((token, push) => {
    forwarded.push({ push, token });
    return Promise.resolve({ body: "", status });
  });
  const both = pusherFor(
    { ...config, pushRelayUrl: `http://127.0.0.1:${server.port}/push` },
    (origin, request) => {
      sent.push({ origin, request });
      return Promise.resolve({ body: "", status: 200 });
    }
  );
  const app = appWith(both);
  expect((await putToken(app, PUSH_TOKEN)).status).toBe(200);
  expect((await putToken(app, GOOGLE_TOKEN)).status).toBe(200);
  await phoneNudger(env.db, both)("summary");
  expect([sent.length, forwarded.length]).toEqual([1, 0]);
  const card = { kind: "requestForOwner.new", pushId: PUSH_ID } as const;
  await phoneNotice(env.db, both)(card);
  expect(sent).toHaveLength(2);
  await until(() => forwarded.length > 0);
  expect(forwarded).toEqual([{ push: card, token: GOOGLE_TOKEN }]);
  // Google calls it gone: it alone is dropped, after the iPhone's yes has answered.
  status = 410;
  await phoneNotice(env.db, both)(card);
  await until(() => listPushTokens(env.db).length === 1);
  await server.stop(true);
  expect(listPushTokens(env.db)).toEqual([PUSH_TOKEN]);
});

test("a quick Google never answers for a slow iPhone, whose next push must come after this one", async () => {
  storePushToken(env.db, PUSH_TOKEN);
  storePushToken(env.db, GOOGLE_TOKEN);
  const apple = Promise.withResolvers<{ body: string; status: number }>();
  let isAnswered = false;
  const answer = phoneNotice(env.db, (token) =>
    token === GOOGLE_TOKEN
      ? Promise.resolve({ body: "", status: 200 })
      : apple.promise
  )({ kind: "thread.heard", pushId: PUSH_ID }).then((said) => {
    isAnswered = true;
    return said;
  });
  await Bun.sleep(20);
  expect(isAnswered).toBe(false);
  apple.resolve({ body: "", status: 200 });
  expect(await answer).toEqual({ sent: true });
});

test("a slow Google never holds up the iPhone's yes, and a refused iPhone waits for the Android phone's", async () => {
  storePushToken(env.db, PUSH_TOKEN);
  storePushToken(env.db, GOOGLE_TOKEN);
  const heard = { kind: "thread.heard", pushId: PUSH_ID } as const;
  const google = Promise.withResolvers<{ body: string; status: number }>();
  let apple = 200;
  const slow: Pusher = (token) =>
    token === GOOGLE_TOKEN
      ? google.promise
      : Promise.resolve({ body: "", status: apple });
  expect(await phoneNotice(env.db, slow)(heard)).toEqual({ sent: true });
  apple = 500;
  const waiting = phoneNotice(env.db, slow)(heard);
  google.resolve({ body: "", status: 200 });
  expect(await waiting).toEqual({ sent: true });
});

test("a reminder an iPhone rings by itself still goes to the Android phone, and never to that iPhone", async () => {
  storePushToken(env.db, PUSH_TOKEN);
  storePushToken(env.db, GOOGLE_TOKEN);
  const asked: string[] = [];
  const taking: Pusher = (token) => {
    asked.push(token);
    return Promise.resolve({ body: "", status: 200 });
  };
  const ring = { kind: "thread.answered", pushId: PUSH_ID } as const;
  expect(
    await phoneNotice(env.db, taking)(ring, [pushTokenDigest(PUSH_TOKEN)])
  ).toEqual({ sent: true });
  expect(asked).toEqual([GOOGLE_TOKEN]);
});

test("a sync nudge with only an Android phone paired is not called a missing token", async () => {
  storePushToken(env.db, GOOGLE_TOKEN);
  const never: Pusher = () => Promise.reject(new Error("nothing goes"));
  expect(await phoneNotice(env.db, never)({ kind: "voice.ready" })).toEqual({
    reason: "not_for_android",
    sent: false,
  });
});

test("only the device token stores a push token, and only one of Apple's or Google's shape", async () => {
  const app = appWith(pusher());
  expect((await putToken(app, "abc:short")).status).toBe(400);
  expect((await putToken(app, "not hex")).status).toBe(400);
  expect((await putToken(app, PUSH_TOKEN, "not-a-token")).status).toBe(401);
});

test("an event with content-sized fields is refused", async () => {
  const res = await appWith(pusher()).request("/events", {
    body: JSON.stringify({
      at: new Date().toISOString(),
      fields: { text: "x".repeat(201) },
      id: randomUUID(),
      name: "activity.started",
    }),
    headers: {
      Authorization: `Bearer ${OWNER_TOKEN}`,
      "Content-Type": "application/json",
    },
    method: "POST",
  });
  expect(res.status).toBe(400);
});

test("a ready transcript is a silent push to the app, which the phone recognizes", async () => {
  const nudge = phoneNudger(env.db, pusher());
  await nudge("transcript");
  expect(sent).toHaveLength(0);
  storePushToken(env.db, PUSH_TOKEN);
  await nudge("transcript", { job: "j1" });
  const [push] = sent;
  expect(push?.request.path).toBe(`/3/device/${PUSH_TOKEN}`);
  expect(push?.request.headers).toMatchObject({
    "apns-priority": "5",
    "apns-push-type": "background",
    "apns-topic": TOPIC,
  });
  expect(JSON.parse(push?.request.body ?? "")).toEqual({
    aps: { "content-available": 1 },
    voice: "processing",
  });
});

test("every kind's push: the words, the category, and no id or word of ours beside it", () => {
  const payload = (push: Push): unknown =>
    JSON.parse(apnsRequestOf(push, TOPIC).body);
  const headers = (push: Push) => apnsRequestOf(push, TOPIC).headers;
  // A card names its id, can be rewritten by the phone, and joins Life's thread.
  expect(
    payload({ kind: "requestForOwner.new", level: "active", pushId: PUSH_ID })
  ).toEqual({
    aps: {
      alert: {
        body: "Tap to see what it asks.",
        title: "Life needs your answer",
      },
      category: "life.requestForOwner",
      "content-available": 1,
      "interruption-level": "active",
      "mutable-content": 1,
      sound: "default",
      "thread-id": "life-requests-for-owner",
    },
    kind: "requestForOwner.new",
    pushId: PUSH_ID,
  });
  expect(
    headers({
      kind: "requestForOwner.new",
      level: "time-sensitive",
      pushId: PUSH_ID,
    })
  ).toEqual({
    "apns-collapse-id": PUSH_ID,
    "apns-priority": "10",
    "apns-push-type": "alert",
    "apns-topic": TOPIC,
  });
  // An appointment: its own category, and quiet when Life says so.
  expect(
    payload({ kind: "calendar.added", level: "passive", pushId: PUSH_ID })
  ).toEqual({
    aps: {
      alert: { body: "Added to your calendar", title: "Life" },
      category: "life.calendar",
      "interruption-level": "passive",
      "mutable-content": 1,
    },
    kind: "calendar.added",
    pushId: PUSH_ID,
  });
  // A spoken ask: heard, then answered or not, the same id replacing the one before.
  expect(payload({ kind: "thread.heard", pushId: PUSH_ID })).toEqual({
    aps: {
      alert: { body: "On it.", title: "Life heard you" },
      category: "life.thread",
      "mutable-content": 1,
      sound: "default",
      "thread-id": "life-thread",
    },
    kind: "thread.heard",
    pushId: PUSH_ID,
  });
  expect(payload({ kind: "thread.answered", pushId: PUSH_ID })).toEqual({
    aps: {
      alert: { body: "Tap to read the answer.", title: "Life answered you" },
      category: "life.thread",
      "content-available": 1,
      "mutable-content": 1,
      sound: "default",
      "thread-id": "life-thread",
    },
    kind: "thread.answered",
    pushId: PUSH_ID,
  });
  expect(payload({ kind: "thread.failed", pushId: PUSH_ID })).toEqual({
    aps: {
      alert: {
        body: "Open Life to see what happened.",
        title: "Life couldn't finish this",
      },
      category: "life.thread",
      "mutable-content": 1,
      sound: "default",
      "thread-id": "life-thread",
    },
    kind: "thread.failed",
    pushId: PUSH_ID,
  });
  expect(
    payload({ kind: "exactAlert.matched", pushId: PUSH_ID })
  ).toStrictEqual({
    aps: {
      alert: { body: "Open Life to see what matched.", title: "Life alert" },
      "mutable-content": 1,
      sound: "default",
    },
    kind: "exactAlert.matched",
    pushId: PUSH_ID,
  });
  // No id: a phone that doesn't know this kind would open one as a card.
  expect(payload({ kind: "hostUpdate.available" })).toEqual({
    aps: {
      alert: {
        body: "Tap to see what's new and update your computer.",
        title: "Life update ready",
      },
      "mutable-content": 1,
      sound: "default",
    },
    kind: "hostUpdate.available",
  });
  expect(payload({ kind: "notifications.test" })).toEqual({
    aps: {
      alert: {
        body: "This is how Life reaches you.",
        title: "Notifications work",
      },
      "mutable-content": 1,
      sound: "default",
    },
    kind: "notifications.test",
  });
  // Local wording needs the kind, never an id for this alert.
  expect(payload({ kind: "voice.waiting" })).toEqual({
    aps: {
      alert: {
        body: "Your Pendant has audio waiting to sync.",
        title: "Open Life",
      },
      "mutable-content": 1,
      sound: "default",
    },
    kind: "voice.waiting",
  });
  expect(headers({ kind: "voice.waiting" })).toEqual({
    "apns-priority": "10",
    "apns-push-type": "alert",
    "apns-topic": TOPIC,
  });
  // Background: the ids of what is no longer open, or that what waits is ready.
  expect(
    payload({ kind: "requestsForOwner.removed", removed: [PUSH_ID] })
  ).toEqual({
    aps: { "content-available": 1 },
    removed: [PUSH_ID],
  });
  expect(payload({ kind: "voice.ready" })).toEqual({
    aps: { "content-available": 1 },
    voice: "processing",
  });
  for (const background of [
    { kind: "requestsForOwner.removed", removed: [PUSH_ID] },
    { kind: "voice.ready" },
  ] as Push[]) {
    expect(headers(background)).toEqual({
      "apns-priority": "5",
      "apns-push-type": "background",
      "apns-topic": TOPIC,
    });
  }
});

test("a phone named in `except` gets nothing; with none left the notice is done", async () => {
  const app = appWith(pusher());
  const other = "c".repeat(64);
  await putToken(app, PUSH_TOKEN);
  await putToken(app, other);
  const notify = async (...tokens: string[]) => {
    const response = await app.request(
      `/notifications?except=${tokens.map(pushTokenDigest).join(",")}`,
      {
        body: JSON.stringify({ kind: "thread.answered", pushId: PUSH_ID }),
        headers: {
          Authorization: "Bearer test-life-token",
          "Content-Type": "application/json",
        },
        method: "POST",
      }
    );
    const body: unknown = await response.json();
    return body;
  };
  expect(await notify(PUSH_TOKEN)).toMatchObject({ sent: true });
  expect(sent.map((s) => s.request.path.endsWith(other))).toEqual([true]);
  expect(await notify(PUSH_TOKEN, other)).toMatchObject({
    reason: "excepted",
    sent: false,
  });
  expect(sent).toHaveLength(1);
});

test("the route takes a kind and its id, and refuses any word or a badge", async () => {
  const app = appWith(pusher());
  // With no phone to reach, the push is stored and said unsent (#2603).
  const unsent = await post(app, {
    kind: "requestForOwner.new",
    pushId: PUSH_ID,
  });
  expect(await unsent.json()).toEqual({
    reason: "no_token",
    sent: false,
    stored: true,
  });
  storePushToken(env.db, PUSH_TOKEN);
  const taken = await post(app, {
    kind: "requestForOwner.new",
    pushId: PUSH_ID,
  });
  expect(taken.status).toBe(200);
  expect(await taken.json()).toEqual({ sent: true, stored: true });
  expect(sentBody()).toMatchObject({
    kind: "requestForOwner.new",
    pushId: PUSH_ID,
  });
  const refused = await Promise.all(
    [
      { body: "It reached its agent.", title: "Orbit heard you" },
      { badge: 1 },
      { kind: "requestForOwner.new", pushId: PUSH_ID, title: "Life" },
      { kind: "requestForOwner.new", pushId: "Kit's card" },
      { kind: "card.added", pushId: PUSH_ID },
      { kind: "voice.waiting", level: "active" },
      { kind: "requestsForOwner.removed", removed: [] },
    ].map(async (bad) => (await post(app, bad)).status)
  );
  expect(refused).toEqual([400, 400, 400, 400, 400, 400, 400]);
  expect(sent).toHaveLength(1);
});

test("the topic defaults to the iPhone app's id, read from project.yml", () => {
  expect(testConfig("http://localhost:1").APNS_TOPIC).toBe(
    "com.ericedouard.life"
  );
});

test("apnsPusher retries transient transport failures up to twice and never retries HTTP 410", async () => {
  const keyPem = privateKey.export({ format: "pem", type: "pkcs8" });
  const delays: number[] = [];
  let attempts = 0;
  const flaky = apnsPusher(
    {
      environment: "production",
      keyId: "KEY1234567",
      privateKey: keyPem,
      teamId: "TEAM123456",
    },
    TOPIC,
    () => {
      attempts += 1;
      if (attempts < 3) {
        return Promise.reject(new Error("APNs timed out"));
      }
      return Promise.resolve({
        apnsId: "apns-retry-ok",
        body: "",
        status: 200,
      });
    },
    (ms) => {
      delays.push(ms);
      return Promise.resolve();
    }
  );
  const ok = await flaky(PUSH_TOKEN, {
    kind: "requestForOwner.new",
    pushId: PUSH_ID,
  });
  expect(ok.status).toBe(200);
  expect(attempts).toBe(3);
  expect(delays).toEqual([250, 750]);

  let goneAttempts = 0;
  const gone = apnsPusher(
    {
      environment: "production",
      keyId: "KEY1234567",
      privateKey: keyPem,
      teamId: "TEAM123456",
    },
    TOPIC,
    () => {
      goneAttempts += 1;
      return Promise.resolve({
        apnsId: "apns-410",
        body: '{"reason":"Unregistered"}',
        status: 410,
      });
    },
    () => Promise.resolve()
  );
  const res = await gone(PUSH_TOKEN, {
    kind: "requestForOwner.new",
    pushId: PUSH_ID,
  });
  expect(res.status).toBe(410);
  expect(goneAttempts).toBe(1);
});

test("http2Post reuses one HTTP/2 session across pushes and reconnects after session close", async () => {
  let sessionsOpened = 0;
  let lastSession: { close: (callback?: () => void) => void } | undefined;
  const server = createServer();
  server.on("session", (s) => {
    sessionsOpened += 1;
    lastSession = s;
  });
  server.on("stream", (stream: ServerHttp2Stream) => {
    stream.respond({ ":status": 200, "apns-id": `id-${sessionsOpened}` });
    stream.end("");
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address();
  if (addr === null || typeof addr === "string") {
    throw new Error("expected tcp address");
  }
  const { port } = addr;
  const origin = `http://127.0.0.1:${port}`;
  try {
    const req: PushRequest = {
      body: "{}",
      headers: { "content-type": "application/json" },
      path: "/3/device/test",
    };
    const first = await http2Post(origin, req);
    const second = await http2Post(origin, req);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(sessionsOpened).toBe(1);

    // Server closes session -> client evicts it (immediately or on GOAWAY) and opens a fresh session on the next push.
    await new Promise<void>((resolve) => {
      if (lastSession) {
        lastSession.close(resolve);
      } else {
        resolve();
      }
    });
    const third = await http2Post(origin, req).catch(() =>
      http2Post(origin, req)
    );
    expect(third.status).toBe(200);
    expect(sessionsOpened).toBe(2);
  } finally {
    lastSession?.close();
    server.close();
  }
});

const extractKindEntry = (row: unknown): [string, unknown][] => {
  if (!(row instanceof Object && "name" in row && "fields" in row)) {
    return [];
  }
  const { fields, name } = row;
  return fields instanceof Object && "kind" in fields
    ? [[String(name), fields.kind]]
    : [];
};

const readLoggedKinds = async (
  pusherFn: Pusher
): Promise<Map<string, unknown>> => {
  const res = await appWith(pusherFn).request(
    "/events?since=2020-01-01T00:00:00Z",
    { headers: { Authorization: `Bearer ${OWNER_TOKEN}` } }
  );
  const raw: unknown = await res.json();
  return new Map(Array.isArray(raw) ? raw.flatMap(extractKindEntry) : []);
};

describe("apns push kind logging", () => {
  it("apns-events-record-push-kind: skipped and failed events include push.kind", async () => {
    const failing: Pusher = () => Promise.reject(new Error("apns down"));
    await phoneNotice(env.db, failing)({ kind: "voice.ready" });
    storePushToken(env.db, PUSH_TOKEN);
    await phoneNotice(env.db, failing)({ kind: "voice.waiting" });
    const kinds = await readLoggedKinds(failing);
    expect([kinds.get("apns.skipped"), kinds.get("apns.failed")]).toStrictEqual(
      ["voice.ready", "voice.waiting"]
    );
  });
});

const HTTP_GONE = 410;
const HTTP_OK = 200;
const INITIAL_CLOCK_MS = 1_000_000;
const COALESCE_WINDOW_MS = 60_000;
const UPLOAD_LAG_S = 360;
const OPEN_LAG_S = 600;

describe("thread notification replacement", (): void => {
  it("thread.heard, thread.answered, and thread.failed share one apns-collapse-id and thread-id so outcomes replace heard", (): void => {
    const heard: ReturnType<typeof apnsRequestOf> = apnsRequestOf(
      { kind: "thread.heard", pushId: PUSH_ID },
      TOPIC
    );
    const answered: ReturnType<typeof apnsRequestOf> = apnsRequestOf(
      { kind: "thread.answered", pushId: PUSH_ID },
      TOPIC
    );
    const failed: ReturnType<typeof apnsRequestOf> = apnsRequestOf(
      { kind: "thread.failed", pushId: PUSH_ID },
      TOPIC
    );
    expect(heard.headers["apns-collapse-id"]).toBe(PUSH_ID);
    expect(answered.headers["apns-collapse-id"]).toBe(PUSH_ID);
    expect(failed.headers["apns-collapse-id"]).toBe(PUSH_ID);
    const ApsThread = z.object({
      aps: z.object({ "thread-id": z.string() }),
    });
    expect(ApsThread.parse(JSON.parse(heard.body)).aps["thread-id"]).toBe(
      "life-thread"
    );
    expect(ApsThread.parse(JSON.parse(answered.body)).aps["thread-id"]).toBe(
      "life-thread"
    );
    expect(ApsThread.parse(JSON.parse(failed.body)).aps["thread-id"]).toBe(
      "life-thread"
    );
  });
});

describe("dropped token feed signal", (): void => {
  it("changes feed reports pushTokenRegistered true while stored and false once APNs drops a dead token", async (): Promise<void> => {
    const deadPusher: Pusher = pusher(HTTP_GONE, '{"reason":"Unregistered"}');
    const app: ReturnType<typeof appWith> = appWith(deadPusher);
    const isPushTokenRegistered = async (): Promise<boolean> => {
      const res: Response = await app.request("/changes?since=0", {
        headers: new Headers([["Authorization", `Bearer ${OWNER_TOKEN}`]]),
      });
      const parsed: unknown = await res.json();
      return (
        typeof parsed === "object" &&
        Boolean(parsed) &&
        parsed !== null &&
        "pushTokenRegistered" in parsed &&
        parsed.pushTokenRegistered === true
      );
    };
    expect(await isPushTokenRegistered()).toBe(false);
    storePushToken(env.db, PUSH_TOKEN);
    expect(await isPushTokenRegistered()).toBe(true);
    await phoneNotice(env.db, deadPusher)({ kind: "voice.ready" });
    expect(await isPushTokenRegistered()).toBe(false);
  });
});

describe("background nudge coalescing", (): void => {
  it("background voice.ready nudges coalesce bursts while voice.waiting alerts fire immediately", async (): Promise<void> => {
    storePushToken(env.db, PUSH_TOKEN);
    let clockMs: number = INITIAL_CLOCK_MS;
    let scheduled: { fn: () => void; ms: number } | undefined;
    const delivered: RelayPush[] = [];
    const fakePusher: Pusher = (_token, push) => {
      delivered.push(push);
      return Promise.resolve({ body: "", status: HTTP_OK });
    };
    const nudge: ReturnType<typeof phoneNudger> = phoneNudger(
      env.db,
      fakePusher,
      {
        coalesceMs: COALESCE_WINDOW_MS,
        now: (): number => clockMs,
        schedule: (fn, ms): (() => void) => {
          scheduled = { fn, ms };
          return (): void => {
            scheduled = undefined;
          };
        },
      }
    );
    await Promise.all([
      nudge("transcript", { job: "j1" }),
      nudge("transcript", { job: "j2" }),
      nudge("summary", { conversation: "c1" }),
      nudge("upload", { behindSeconds: UPLOAD_LAG_S }),
      nudge("check_in"),
      nudge("resumed"),
    ]);
    expect(delivered).toStrictEqual([{ kind: "voice.ready" }]);
    expect(scheduled).toBeDefined();
    await nudge("open", { behindSeconds: OPEN_LAG_S });
    expect(delivered).toStrictEqual([
      { kind: "voice.ready" },
      { kind: "voice.waiting" },
    ]);
    clockMs += COALESCE_WINDOW_MS;
    scheduled?.fn();
    await Promise.resolve();
    expect(delivered).toStrictEqual([
      { kind: "voice.ready" },
      { kind: "voice.waiting" },
      { kind: "voice.ready" },
    ]);
  });

  it("fans out pushes to multiple paired phones and drops only a dead token", async (): Promise<void> => {
    const phoneA = "aa".repeat(32);
    const phoneB = "bb".repeat(32);
    storePushToken(env.db, phoneA);
    storePushToken(env.db, phoneB);
    storePushToken(env.db, phoneA);
    expect(listPushTokens(env.db).sort()).toStrictEqual([phoneA, phoneB]);

    const targets: string[] = [];
    const multiPusher: Pusher = (token) => {
      targets.push(token);
      if (token === phoneB) {
        return Promise.resolve({
          body: JSON.stringify({ reason: "Unregistered" }),
          status: 410,
        });
      }
      return Promise.resolve({ body: "", status: HTTP_OK });
    };
    const result = await phoneNotice(
      env.db,
      multiPusher
    )({ kind: "thread.heard", level: "active", pushId: PUSH_ID });
    expect(result).toStrictEqual({ sent: true });
    expect(targets.sort()).toStrictEqual([phoneA, phoneB]);
    expect(listPushTokens(env.db)).toStrictEqual([phoneA]);
  });

  it("DELETE /notifications/push-tokens removes Apple and Android tokens by list or all-except-keep, LIFE token only", async (): Promise<void> => {
    const phoneA = "aa".repeat(32);
    const phoneB = "fcmDeviceB1234567890:APA91bExampleTokenForAndroid123456";
    const legacy = "cc".repeat(32);
    storePushToken(env.db, phoneA);
    storePushToken(env.db, phoneB);
    storePushToken(env.db, legacy);

    const app = appWith(() => Promise.resolve({ body: "", status: HTTP_OK }));
    const deleteReq = (token: string, body: object) =>
      app.request("/notifications/push-tokens", {
        body: JSON.stringify(body),
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        method: "DELETE",
      });

    // DEVICE token is refused (403) and unknown token is rejected (401).
    expect((await deleteReq(OWNER_TOKEN, { all: true })).status).toBe(403);
    expect((await deleteReq("unknown-token", { all: true })).status).toBe(401);

    // Deleting one specific Apple token leaves Android and legacy tokens intact.
    const one = await deleteReq("test-life-token", { tokens: [phoneA] });
    expect(one.status).toBe(200);
    expect(await one.json()).toEqual({ cleared: true, deleted: 1 });
    expect(listPushTokens(env.db).sort()).toStrictEqual(
      [phoneB, legacy].sort()
    );

    // Deleting all except `keep` removes legacy while preserving phoneB.
    const keepB = await deleteReq("test-life-token", {
      all: true,
      keep: [phoneB],
    });
    expect(keepB.status).toBe(200);
    expect(await keepB.json()).toEqual({ cleared: true, deleted: 1 });
    expect(listPushTokens(env.db)).toStrictEqual([phoneB]);

    // Deleting all removes Android token too.
    const clearAll = await deleteReq("test-life-token", { all: true });
    expect(clearAll.status).toBe(200);
    expect(await clearAll.json()).toEqual({ cleared: true, deleted: 1 });
    expect(listPushTokens(env.db)).toStrictEqual([]);
  });
});
