import { describe, expect, it, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";

import { z } from "zod";

import type { PushRequest, PushResponse } from "./apns-request";
import { apnsPusher, packedActivityToken, PUSH_TOKEN } from "./apns-request";
import { LifeActivityPush, Push, RelayPush } from "./push";
import { callerKeyOf, hourlyCounter, pushRelayOf } from "./relay";
import { sealedActivity } from "./test-support/activity-fixture";

const APP_TOPIC = "com.example.app";

const PUSH_ID = "9f2c41d07ab35e68";
const TOKEN = "ab".repeat(80);
const IP = "203.0.113.7";

interface Sent {
  push: RelayPush;
  token: string;
}

/** A relay whose pusher keeps what it was asked to send, and answers as APNs would. */
const relayOf = (
  answer: PushResponse = { apnsId: "apns-1", body: "", status: 200 }
) => {
  const sent: Sent[] = [];
  const fetch = pushRelayOf({}, (token, push) => {
    sent.push({ push, token });
    return Promise.resolve(answer);
  });
  return { fetch, sent };
};

const pushTo =
  (fetch: (request: Request) => Promise<Response>) =>
  (body: unknown, { ip = IP }: { ip?: string } = {}) =>
    fetch(
      new Request("https://life-push.fly.dev/push", {
        body: typeof body === "string" ? body : JSON.stringify(body),
        headers: { "fly-client-ip": ip },
        method: "POST",
      })
    );

const JSON_BLOCK = /```json\n([^`]+)```/;

test("push-relay-not-found: health is a 200, and nothing else is served", async () => {
  const { fetch } = relayOf();
  const url = new URL("https://life-push.fly.dev/health");
  expect((await fetch(new Request(url))).status).toBe(200);
  for (const [path, method] of [
    ["/push", "GET"],
    ["/health", "POST"],
    ["/", "POST"],
    ["/push/", "POST"],
  ]) {
    const answer = await fetch(
      new Request(new URL(`https://life-push.fly.dev${path}`), { method })
    );
    expect(answer.status).toBe(404);
  }
});

test("push-relay-ids-only: any word, a badge, an unknown kind or a bad body is refused", async () => {
  const { fetch, sent } = relayOf();
  const push = pushTo(fetch);
  const card = { kind: "requestForOwner.new", pushId: PUSH_ID, token: TOKEN };
  const refused = await Promise.all(
    [
      {
        push: { body: "It reached its agent.", title: "Orbit heard you" },
        token: TOKEN,
      },
      {
        push: { badge: 1, kind: "requestForOwner.new", pushId: PUSH_ID },
        token: TOKEN,
      },
      {
        push: {
          kind: "requestForOwner.new",
          level: "critical",
          pushId: PUSH_ID,
        },
        token: TOKEN,
      },
      { push: { kind: "card.added", pushId: PUSH_ID }, token: TOKEN },
      {
        push: { kind: "requestForOwner.new", pushId: "Kit's card" },
        token: TOKEN,
      },
      { push: { kind: "requestsForOwner.removed", removed: [] }, token: TOKEN },
      { push: { kind: "voice.ready" }, token: "not hex" },
      // 640 characters: past the longest token the server stores.
      { push: { kind: "voice.ready" }, token: TOKEN.repeat(4) },
      // The caller never picks the topic: any third key is refused.
      { ...card, extra: 1 },
      { push: { kind: "voice.ready" } },
      ["not", "an", "object"],
      "not json at all",
    ].map(async (bad) => (await push(bad)).status)
  );
  expect(refused).toEqual([
    400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400,
  ]);
  expect(sent).toHaveLength(0);
  // A push is small: past 4 KB it is turned away unread.
  expect((await push("x".repeat(5000))).status).toBe(413);
});

test("push-relay-unstamped-caller: a request Fly did not stamp with a caller's address is refused, nothing sent", async () => {
  const { fetch, sent } = relayOf();
  const answers = await Promise.all(
    ([{}, { "fly-client-ip": "" }] as Record<string, string>[]).map((headers) =>
      fetch(
        new Request("https://life-push.fly.dev/push", {
          body: JSON.stringify({ push: { kind: "voice.ready" }, token: TOKEN }),
          headers,
          method: "POST",
        })
      )
    )
  );
  expect(answers.map((answer) => answer.status)).toEqual([400, 400]);
  expect(sent).toHaveLength(0);
});

/**
 * What a computer on each public version sends, written out by hand: the relay is deployed for all of them at once, so a
 * line goes only when no install runs that version. On 23 Dec 2026 it stopped taking `heyLife.activity`.
 */
const PUBLIC_PUSHES = {
  "0.9.0": [
    ...[
      "requestForOwner.new",
      "calendar.added",
      "exactAlert.matched",
      "thread.heard",
      "thread.answered",
      "thread.failed",
    ].flatMap((kind) => [
      { kind, pushId: PUSH_ID },
      ...["passive", "active", "time-sensitive"].map((level) => ({
        kind,
        level,
        pushId: PUSH_ID,
      })),
    ]),
    { kind: "voice.waiting" },
    { kind: "voice.ready" },
    { kind: "requestsForOwner.removed", removed: [PUSH_ID] },
  ],
  "0.15.0": [
    { listening: {} },
    { transcribing: {} },
    { answering: { entry: 12 } },
    { answering: { entry: 12, step: "Checking your calendar" } },
    { answered: { entry: 12 } },
    { answered: { entry: 12, firstLine: "Lunch is at noon." } },
    { entryEnded: { canContinue: true, entry: 12, line: "It was stopped." } },
  ].flatMap((phase) =>
    // The words are missing until Life has them, and the stale date once nothing may still change.
    [
      { event: "start", staleAt: 1_798_000_000 },
      { event: "update", staleAt: 1_798_000_000 },
      { event: "update" },
      { event: "end" },
    ].map((push) => ({
      ...push,
      kind: "heyLife.activity",
      state: {
        ...(push.event === "start" ? {} : { asked: "When is lunch" }),
        id: "0b8f6a52-5d0e-4c1a-9e1f-1c3a2b4d5e6f",
        joinsUntil: 819_000_015.5,
        phase,
        wakes: [{ end: 819_000_002.25, start: 819_000_000 }],
      },
    }))
  ),
  "0.17.0": [{ kind: "hostUpdate.available" }],
};

test("push-relay-public-versions: only the old readable activity pushes are refused", async () => {
  const { fetch, sent } = relayOf();
  const push = pushTo(fetch);
  const accepted = Object.values(PUBLIC_PUSHES)
    .flat()
    .filter((push) => push.kind !== "heyLife.activity");
  for (const old of accepted) {
    expect((await push({ push: old, token: TOKEN })).status).toBe(200);
  }
  for (const old of PUBLIC_PUSHES["0.15.0"]) {
    expect((await push({ push: old, token: TOKEN })).status).toBe(400);
  }
  expect(sent).toHaveLength(accepted.length);
});

test("every kind is forwarded as it came, and APNs' answer and id come back as they are", async () => {
  const pushes: Push[] = [
    { kind: "requestForOwner.new", level: "time-sensitive", pushId: PUSH_ID },
    { kind: "calendar.added", level: "passive", pushId: PUSH_ID },
    { kind: "chat.message", level: "active", pushId: PUSH_ID },
    { kind: "chat.messages.removed", removed: [PUSH_ID] },
    { kind: "thread.heard", pushId: PUSH_ID },
    { kind: "thread.answered", pushId: PUSH_ID },
    { kind: "thread.failed", pushId: PUSH_ID },
    { kind: "voice.waiting" },
    { kind: "requestsForOwner.removed", removed: [PUSH_ID] },
    { kind: "voice.ready" },
  ];
  for (const push of pushes) {
    const { fetch, sent } = relayOf();
    const answer = await pushTo(fetch)({ push, token: TOKEN });
    expect(sent).toEqual([{ push, token: TOKEN }]);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("apns-id")).toBe("apns-1");
  }
  // APNs' refusal comes back as it is, body and all.
  const { fetch } = relayOf({
    body: JSON.stringify({ reason: "BadDeviceToken" }),
    status: 410,
  });
  const answer = await pushTo(fetch)({
    push: { kind: "voice.ready" },
    token: TOKEN,
  });
  expect(answer.status).toBe(410);
  expect(await answer.json()).toEqual({ reason: "BadDeviceToken" });
});

test("the relay's own pusher sends to APNs production, for the app's own topic", async () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const wire: { origin: string; request: PushRequest }[] = [];
  const keyId = "KEY1234567";
  const teamId = "TEAM123456";
  const privateKeyPem = privateKey.export({
    format: "pem",
    type: "pkcs8",
  });
  const account = {
    client_email: "sender@made-up.example",
    private_key: generateKeyPairSync("rsa", {
      modulusLength: 2048,
    }).privateKey.export({ format: "pem", type: "pkcs8" }),
    project_id: "made-up",
  };
  const env: Record<string, string> = {
    FCM_SERVICE_ACCOUNT: Buffer.from(JSON.stringify(account)).toString(
      "base64"
    ),
    APNS_KEY_ID: keyId,
    APNS_PRIVATE_KEY: privateKeyPem,
    APNS_TEAM_ID: teamId,
    APNS_TOPIC: APP_TOPIC,
  };
  const request = { kind: "requestForOwner.new", pushId: PUSH_ID } as const;
  const fetch = pushRelayOf(
    env,
    apnsPusher(
      {
        environment: "production",
        keyId,
        privateKey: privateKeyPem,
        teamId,
      },
      APP_TOPIC,
      (origin, sent) => {
        wire.push({ origin, request: sent });
        return Promise.resolve({ body: "", status: 200 });
      }
    )
  );
  expect((await pushTo(fetch)({ push: request, token: TOKEN })).status).toBe(
    200
  );
  expect(wire).toHaveLength(1);
  expect(wire[0]?.origin).toBe("https://api.push.apple.com");
  expect(wire[0]?.request.path).toBe(`/3/device/${TOKEN}`);
  expect(wire[0]?.request.headers["apns-topic"]).toBe(APP_TOPIC);
  expect(JSON.parse(wire[0]?.request.body ?? "")).toEqual({
    aps: {
      alert: {
        body: "Tap to see what it asks.",
        title: "Life needs your answer",
      },
      category: "life.requestForOwner",
      "content-available": 1,
      "mutable-content": 1,
      sound: "default",
      "thread-id": "life-requests-for-owner",
    },
    kind: "requestForOwner.new",
    pushId: PUSH_ID,
  });
  // No key in its env: it refuses to start, rather than holding a relay that sends nothing.
  expect(() => pushRelayOf({})).toThrow("APNS_KEY_ID");
  // Nor without its topic, the app's bundle id (fly.toml's `APNS_TOPIC`).
  const { APNS_TOPIC: _, ...keysOnly } = env;
  expect(() => pushRelayOf(keysOnly)).toThrow("APNS_TOPIC");
  // Nor without Google's: an Android phone would get nothing, and nobody would know.
  const { FCM_SERVICE_ACCOUNT: __, ...appleOnly } = env;
  expect(() => pushRelayOf(appleOnly)).toThrow("FCM_SERVICE_ACCOUNT");
  expect(() => pushRelayOf(env)).not.toThrow();
});

test("push-relay-hourly-limits: a phone is held to 1000 pushes an hour, and a caller to 6000", async () => {
  const { fetch, sent } = relayOf();
  const push = pushTo(fetch);
  const tokenOf = (n: number) => n.toString(16).padStart(64, "0");
  const once = { kind: "voice.ready" };
  const token = tokenOf(1);
  for (let n = 0; n < 1000; n += 1) {
    expect((await push({ push: once, token })).status).toBe(200);
  }
  expect((await push({ push: once, token })).status).toBe(429);
  // Another phone from the same caller is not the first one's fault.
  expect((await push({ push: once, token: tokenOf(2) })).status).toBe(200);
  expect(sent).toHaveLength(1001);
  // A caller's own hour: 6000 phones over one IP, the next refused, another IP free.
  const many = relayOf();
  const fromIp = pushTo(many.fetch);
  for (let n = 1; n <= 6000; n += 1) {
    expect((await fromIp({ push: once, token: tokenOf(n) })).status).toBe(200);
  }
  expect((await fromIp({ push: once, token: tokenOf(7000) })).status).toBe(429);
  expect(
    (await fromIp({ push: once, token: tokenOf(7001) }, { ip: "198.51.100.9" }))
      .status
  ).toBe(200);
});

describe("push-relay-ipv6-per-64", () => {
  it("addresses rotated within one /64 share a caller's count; another /64 or IPv4 does not", () => {
    const same = [
      "2001:db8:0:1::1",
      "2001:DB8:0:1:ffff:ffff:ffff:ffff",
      "2001:0db8:0000:0001:a:b:c:d",
    ].map(callerKeyOf);
    expect(new Set(same)).toStrictEqual(new Set(["2001:db8:0:1::/64"]));
    expect(callerKeyOf("2001:db8:0:2::1")).toBe("2001:db8:0:2::/64");
    expect(callerKeyOf("::1")).toBe("0:0:0:0::/64");
    expect(callerKeyOf("198.51.100.9")).toBe("198.51.100.9");
    expect(callerKeyOf("::ffff:198.51.100.9")).toBe("198.51.100.9");
  });
});

// push-relay-token-flood-keeps-ip-limit (10 Dec 2026): the counters were one map; made-up tokens past its size could
// crowd a caller's count out. Each counter now has its own bounded map.
test("push-relay-token-flood-keeps-ip-limit: a counter stays bounded, and a flood of keys never resets another counter", () => {
  const callers = hourlyCounter(3);
  const phones = hourlyCounter(3);
  expect(callers.isOver(IP, 1, 0)).toBe(false);
  for (const n of Array.from({ length: 100 }, (_, i) => i)) {
    phones.isOver(`token-${n}`, 1, 1);
  }
  expect(phones.size).toBe(3);
  // The caller's count survived the flood: its second push this hour is over a limit of 1.
  expect(callers.isOver(IP, 1, 2)).toBe(true);
  // At saturation the oldest window goes first; the newest keys keep their counts.
  expect(phones.isOver("token-99", 1, 3)).toBe(true);
  expect(phones.isOver("token-0", 1, 3)).toBe(false);
  // An hour later the passed windows are dropped before any live one.
  const later = hourlyCounter(2);
  later.isOver("old", 5, 0);
  later.isOver("live", 5, 3_000_000);
  later.isOver("new", 5, 3_700_000);
  expect(later.isOver("live", 0, 3_700_001)).toBe(true);
});

test("push-relay-wire-examples-parse: the WIRE.md body example is exactly {token, push}, of their shapes", async () => {
  const text = await Bun.file(`${import.meta.dir}/WIRE.md`).text();
  const blocks = [...text.matchAll(new RegExp(JSON_BLOCK, "g"))];
  expect(blocks).toHaveLength(2);
  for (const [, json = ""] of blocks) {
    const { push, token } = z
      .strictObject({ push: RelayPush, token: z.string() })
      .parse(JSON.parse(json));
    expect(RelayPush.safeParse(push).success).toBe(true);
    expect((await pushTo(relayOf().fetch)({ push, token })).status).toBe(200);
    expect(RelayPush.safeParse({ ...push, words: "hi" }).success).toBe(false);
  }
});

const GOOGLE = `${"c".repeat(22)}:APA91b${"x-_".repeat(40)}`;

const ACTIVITY_STATE = {
  agentCount: 1,
  agents: [
    {
      doing: "Comparing three quotes",
      done: 3,
      isSilent: false,
      provider: "claudeAgent",
      title: "Bike repair",
      total: 5,
    },
  ],
  agentsLead: false,
  at: 819_000_012,
  id: "0b8f6a52-5d0e-4c1a-9e1f-1c3a2b4d5e6f",
  lead: {
    asked: {
      state: {
        asked: "What is on tomorrow",
        phase: { answering: { entry: 4127, step: "Reading the calendar" } },
      },
    },
  },
};
const HEARD_STATE = {
  id: ACTIVITY_STATE.id,
  joinsUntil: 819_000_030,
  phase: { listening: {} },
  wakes: [{ end: 819_000_010, start: 819_000_000 }],
};
const ACTIVITY = {
  event: "update",
  kind: "liveActivity",
  priority: 10,
  staleAt: 1_798_000_000,
  state: ACTIVITY_STATE,
};

test("push-relay-ids-only: only a sealed activity goes through unchanged", async () => {
  const { fetch, sent } = relayOf();
  const push = pushTo(fetch);
  const withLead = (lead: unknown) => ({
    ...ACTIVITY,
    state: { ...ACTIVITY_STATE, lead },
  });
  const typed = (state: unknown) => withLead({ asked: { state } });
  const heard = (state: unknown) => withLead({ heyLife: { state } });
  const statuses = (pushes: unknown[]) =>
    Promise.all(
      pushes.map(
        async (p) =>
          (await push({ push: p, token: packedActivityToken(TOKEN) })).status
      )
    );
  const good = sealedActivity("update");
  const encrypted = [sealedActivity("start"), good, sealedActivity("end")];
  expect(await statuses(encrypted)).toEqual([200, 200, 200]);
  expect(sent).toEqual(
    encrypted.map((packet) => ({ push: packet, token: TOKEN }))
  );
  const clear = [ACTIVITY, heard(HEARD_STATE)];
  for (const packet of clear) {
    expect(LifeActivityPush.safeParse(packet).success).toBe(true);
  }
  expect(await statuses(clear)).toEqual([400, 400]);
  const invalid = [
    { ...good, event: "end" },
    { ...good, words: "private" },
    ...[
      { v: 1 },
      { sequence: 0 },
      { generation: -1 },
      { box: "invalid" },
      { asked: "private" },
    ].map((part) => ({ ...good, state: { ...good.state, ...part } })),
  ];
  expect(await statuses(invalid)).toEqual(invalid.map(() => 400));
  const oversized = {
    ...good,
    state: { ...good.state, box: Buffer.alloc(3072).toString("base64") },
  };
  expect(await statuses([oversized])).toEqual([413]);
  const refused = [
    { ...ACTIVITY, event: "pause" },
    { ...ACTIVITY, extra: 1 },
    { ...ACTIVITY, priority: 1 },
    { ...ACTIVITY, state: { ...ACTIVITY_STATE, name: "Kit" } },
    {
      ...ACTIVITY,
      state: {
        ...ACTIVITY_STATE,
        agents: [{ doing: "x".repeat(81), isSilent: false }],
      },
    },
    typed({ asked: "x".repeat(301), phase: { answering: { entry: 1 } } }),
    // What only a phone knows is never pushed: its own waiting, and a Hey Life end of its own.
    typed({ phase: { sending: {} } }),
    typed({ phase: { waiting: { count: 1 } } }),
    withLead({ send: { state: { phase: { sending: {} } } } }),
    heard({ ...HEARD_STATE, phase: { ended: { _0: "noNews" } } }),
    // Only an ask by voice is heard before Life takes it.
    typed({ phase: { listening: {} } }),
    heard({ ...HEARD_STATE, wakes: [] }),
  ];
  for (const packet of refused) {
    expect(LifeActivityPush.safeParse(packet).success).toBe(false);
  }
  expect(await statuses(refused)).toEqual(refused.map(() => 400));
  expect(sent).toHaveLength(encrypted.length);
});

test("push-relay-google-ids-only: a push to an Android phone never carries a Live Activity's words, nor wakes it to sync", async () => {
  const { fetch, sent } = relayOf();
  const push = pushTo(fetch);
  const card = { kind: "requestForOwner.new", pushId: PUSH_ID } as const;
  const oldActivity = PUBLIC_PUSHES["0.15.0"][0];
  for (const [refused, token] of [
    [ACTIVITY, GOOGLE],
    [sealedActivity("update"), GOOGLE],
    [oldActivity, GOOGLE],
    [{ kind: "voice.ready" }, GOOGLE],
    [card, "c:short"],
    [card, `${GOOGLE} `],
  ]) {
    expect((await push({ push: refused, token })).status).toBe(400);
  }
  expect(sent).toHaveLength(0);
  expect((await push({ push: card, token: GOOGLE })).status).toBe(200);
  expect(sent).toEqual([{ push: card, token: GOOGLE }]);
  // Never one of Apple's by mistake.
  expect(PUSH_TOKEN.test(GOOGLE)).toBe(false);
});

test("a Live Activity is the relay's alone: the ids-only push Life sends never carries one", () => {
  const packet = sealedActivity("update");
  expect(RelayPush.safeParse(packet).success).toBe(true);
  expect(Push.safeParse(packet).success).toBe(false);
  expect(Push.safeParse(ACTIVITY).success).toBe(false);
});

test("activity token packing is canonical at both limits and across odd lengths", async () => {
  const { fetch, sent } = relayOf();
  const push = sealedActivity("start");
  for (const length of [16, 17, 511, 512]) {
    const token = "f".repeat(length);
    expect(
      (await pushTo(fetch)({ push, token: packedActivityToken(token) })).status
    ).toBe(200);
    expect(sent.at(-1)?.token).toBe(token);
  }
  for (const token of [TOKEN, "1.///////////=", "0.invalid", "2.AA=="])
    expect((await pushTo(fetch)({ push, token })).status).toBe(400);
});
