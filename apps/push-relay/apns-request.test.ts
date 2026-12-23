import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";

import { z } from "zod";

import {
  activityIdOf,
  activityWordsOf,
  apnsPusher,
  lifeActivityPushOf,
} from "./apns-request";
import { RelayPush } from "./push";

const APP_TOPIC = "com.example.app";

const TOKEN = "ab".repeat(32);
const SANDBOX = "https://api.sandbox.push.apple.com";
const PRODUCTION = "https://api.push.apple.com";
const BAD_TOKEN = '{"reason":"BadDeviceToken"}';
const PUSH = {
  kind: "requestForOwner.new",
  pushId: "0123456789abcdef",
} as const;
const WAKE = { end: 1_798_000_002_000, start: 1_798_000_000_000 };
const TYPED = { id: "0b8f6a52-5d0e-4c1a-9e1f-1c3a2b4d5e6f" };
const KEY_PEM: string = generateKeyPairSync("ec", {
  namedCurve: "P-256",
}).privateKey.export({ format: "pem", type: "pkcs8" });
const pusherOn = (
  environment: "production" | "sandbox",
  transport: Parameters<typeof apnsPusher>[2]
): ReturnType<typeof apnsPusher> =>
  apnsPusher(
    {
      environment,
      keyId: "KEY1234567",
      privateKey: KEY_PEM,
      teamId: "TEAM123456",
    },
    APP_TOPIC,
    transport,
    (): Promise<void> => Promise.resolve()
  );

// The owner's server sent to sandbox while his phone ran an Ad Hoc build with a production token: every card's
// push was refused as BadDeviceToken and the token dropped, so he heard of none of them (8 Dec 2026).
test("a token the configured host calls bad is tried once on the other host", async () => {
  const origins: string[] = [];
  const pusherAnswering = (good: string): ReturnType<typeof apnsPusher> =>
    pusherOn("sandbox", (origin) => {
      origins.push(origin);
      return Promise.resolve(
        origin === good
          ? { body: "", status: 200 }
          : { body: BAD_TOKEN, status: 400 }
      );
    });
  expect((await pusherAnswering(PRODUCTION)(TOKEN, PUSH)).status).toBe(200);
  expect(origins).toStrictEqual([SANDBOX, PRODUCTION]);
  origins.length = 0;
  expect((await pusherAnswering(SANDBOX)(TOKEN, PUSH)).status).toBe(200);
  expect(origins).toStrictEqual([SANDBOX]);
  origins.length = 0;
  // A passing outage on the other host is its answer, so the token is kept for the next push.
  const outage = pusherOn("sandbox", (origin) =>
    Promise.resolve(
      origin === PRODUCTION
        ? { body: "", status: 503 }
        : { body: BAD_TOKEN, status: 400 }
    )
  );
  expect((await outage(TOKEN, PUSH)).status).toBe(503);
  const refused = await pusherAnswering("nowhere")(TOKEN, PUSH);
  expect(refused).toStrictEqual({
    attempts: 2,
    body: BAD_TOKEN,
    host: "production",
    status: 400,
  });
  expect(origins).toHaveLength(2);
});

// 17 Dec 2026: every push to the owner's production token went to sandbox first, a wasted round trip each time.
describe("the host that accepted a token", () => {
  test("is tried first for it next time, and the other host stays its fallback", async () => {
    const origins: string[] = [];
    let good = PRODUCTION;
    const pusher = pusherOn("sandbox", (origin) => {
      origins.push(origin);
      return Promise.resolve(
        origin === good
          ? { body: "", status: 200 }
          : { body: BAD_TOKEN, status: 400 }
      );
    });
    expect(await pusher(TOKEN, PUSH)).toMatchObject({
      attempts: 2,
      host: "production",
      status: 200,
    });
    origins.length = 0;
    expect(await pusher(TOKEN, PUSH)).toMatchObject({
      attempts: 1,
      host: "production",
      status: 200,
    });
    expect(origins).toStrictEqual([PRODUCTION]);
    // Another token still starts on the configured host.
    origins.length = 0;
    await pusher(TOKEN.replaceAll("ab", "cd"), PUSH);
    expect(origins[0]).toBe(SANDBOX);
    // The phone moves to an Xcode build (a sandbox token under the same hex): the remembered host refuses, the other takes it, and is remembered.
    good = SANDBOX;
    origins.length = 0;
    expect(await pusher(TOKEN, PUSH)).toMatchObject({
      attempts: 2,
      host: "sandbox",
      status: 200,
    });
    expect(origins).toStrictEqual([PRODUCTION, SANDBOX]);
    origins.length = 0;
    await pusher(TOKEN, PUSH);
    expect(origins).toStrictEqual([SANDBOX]);
  });

  test("counts transport retries as attempts", async () => {
    let calls = 0;
    const pusher = pusherOn("production", () => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new Error("reset"))
        : Promise.resolve({ body: "", status: 200 });
    });
    expect(await pusher(TOKEN, PUSH)).toMatchObject({
      attempts: 2,
      host: "production",
      status: 200,
    });
  });
});

test("a Hey Life activity push goes as a Live Activity: its own push type and topic, priority 10, the alert only on start", async () => {
  const sent: {
    body: string;
    headers: Record<string, string>;
    path: string;
  }[] = [];
  const pusher = pusherOn("production", (_origin, request) => {
    sent.push(request);
    return Promise.resolve({ body: "", status: 200 });
  });
  const { state } = lifeActivityPushOf({
    ask: { ...TYPED, wake: WAKE },
    event: "start",
    now: WAKE.end,
    phase: { listening: {} },
  });
  await pusher(TOKEN, {
    event: "start",
    kind: "liveActivity",
    priority: 10,
    staleAt: 1_798_000_000,
    state,
  });
  await pusher(TOKEN, {
    event: "end",
    kind: "liveActivity",
    priority: 10,
    state,
    stays: 300,
  });
  const LiveActivityBody = z.object({
    aps: z
      .object({
        alert: z.unknown().optional(),
        "dismissal-date": z.number().optional(),
        event: z.string(),
        timestamp: z.number(),
      })
      .loose(),
  });
  const [start, end] = sent.map((request) => {
    const parsed: unknown = JSON.parse(request.body);
    return {
      aps: LiveActivityBody.parse(parsed).aps,
      headers: request.headers,
    };
  });
  for (const request of [start, end]) {
    expect(request?.headers["apns-push-type"]).toBe("liveactivity");
    expect(request?.headers["apns-topic"]).toBe(
      `${APP_TOPIC}.push-type.liveactivity`
    );
    expect(request?.headers["apns-priority"]).toBe("10");
  }
  expect(start?.aps).toMatchObject({
    alert: { body: "Life is listening…", title: "Hey Life request heard" },
    "attributes-type": "LifeActivityAttributes",
    "content-state": state,
    event: "start",
    "input-push-token": 1,
    "stale-date": 1_798_000_000,
  });
  expect(end?.aps.alert).toBeUndefined();
  expect(end?.aps.event).toBe("end");
  expect(
    end?.aps["dismissal-date"] === undefined
      ? undefined
      : end.aps["dismissal-date"] - end.aps.timestamp
  ).toBe(300);
});

test("an answer that may still move stays an update that turns stale; an end stays up 5 minutes, a reason 15", () => {
  const answered = { answered: { entry: 10, firstLine: "Flight at 9." } };
  const moving = lifeActivityPushOf({
    ask: { ...TYPED, joinsUntil: WAKE.end + 15_000, wake: WAKE },
    asked: "Check my flight",
    event: "update",
    now: WAKE.start,
    phase: answered,
  });
  expect(moving).toMatchObject({ priority: 10, staleAt: 1_798_000_660 });
  expect(moving.stays).toBeUndefined();
  const end = (phase: Parameters<typeof lifeActivityPushOf>[0]["phase"]) =>
    lifeActivityPushOf({ ask: TYPED, event: "end", now: WAKE.start, phase });
  expect(end(answered)).toMatchObject({ priority: 10, stays: 300 });
  expect(end(answered).staleAt).toBeUndefined();
  expect(
    end({ entryEnded: { canContinue: false, entry: 10, line: "No." } }).stays
  ).toBe(900);
});

test("agents alone cost no budget, and go before the ask's own words when a state is too heavy", () => {
  const agents = Array.from({ length: 3 }, () => ({
    doing: "ก".repeat(80),
    isSilent: false,
    provider: "claudeAgent",
    title: "ข".repeat(80),
  }));
  const around = { agentCount: 7, agents, agentsLead: false };
  const push = (words: string) =>
    lifeActivityPushOf({
      around,
      ask: TYPED,
      asked: words,
      event: "update",
      isNews: false,
      now: WAKE.start,
      phase: { answering: { entry: 10, step: words } },
    });
  expect(push("Check my flight").priority).toBe(5);
  expect(push("Check my flight").state.agents).toHaveLength(3);
  const heavy = push("ค".repeat(300));
  expect(heavy.state).toMatchObject({ agentCount: 7, agents: [] });
  // The largest state in Thai fits the relay's own limit, its token included.
  expect(
    Buffer.byteLength(JSON.stringify({ push: heavy, token: "ab".repeat(80) }))
  ).toBeLessThan(4096);
  expect(RelayPush.safeParse(heavy).success).toBe(true);
});

test("words are cut on a grapheme, never inside an emoji, within the schema's 300 units", () => {
  expect(activityIdOf(1_798_000_000_000)).toBe(
    "59357cc1-6eb5-438d-88c2-85fc9484d6c0"
  );
  const words = activityWordsOf("👋🏽".repeat(200));
  expect(words?.length).toBeLessThanOrEqual(300);
  expect(words?.endsWith("👋🏽…")).toBe(true);
  expect(activityWordsOf(`${"a ".repeat(140)}${"b".repeat(100)}`)).toBe(
    `${"a ".repeat(139)}a…`
  );
  expect(activityWordsOf("  ")).toBeUndefined();
});
