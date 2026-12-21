import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";

import { z } from "zod";

import {
  activityIdOf,
  activityWordsOf,
  apnsPusher,
  heyLifeActivityPushOf,
} from "./apns-request";

const APP_TOPIC = "com.example.app";

const TOKEN = "ab".repeat(32);
const SANDBOX = "https://api.sandbox.push.apple.com";
const PRODUCTION = "https://api.push.apple.com";
const BAD_TOKEN = '{"reason":"BadDeviceToken"}';
const PUSH = {
  kind: "requestForOwner.new",
  pushId: "0123456789abcdef",
} as const;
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
  const state = {
    id: "0b8f6a52-5d0e-4c1a-9e1f-1c3a2b4d5e6f",
    joinsUntil: 819_000_030,
    phase: { listening: {} },
    wakes: [{ end: 819_000_010, start: 819_000_000 }],
  };
  await pusher(TOKEN, {
    event: "start",
    kind: "heyLife.activity",
    staleAt: 1_798_000_000,
    state,
  });
  await pusher(TOKEN, {
    event: "end",
    kind: "heyLife.activity",
    state: {
      ...state,
      phase: { answered: { entry: 7, firstLine: "Lunch with Sam at noon." } },
    },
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
    "attributes-type": "HeyLifeActivityAttributes",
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

test("nonterminal answered push stays an APNs update with no dismissal-date and no new outbound fields", async () => {
  const sent: {
    body: string;
    headers: Record<string, string>;
    path: string;
  }[] = [];
  const pusher = pusherOn("production", (_origin, request) => {
    sent.push(request);
    return Promise.resolve({ body: "", status: 200 });
  });
  const wake = { end: 1_798_000_002_000, start: 1_798_000_000_000 };
  const push = heyLifeActivityPushOf({
    asked: "Check my flight",
    isTerminal: false,
    joinsUntil: wake.end + 15_000,
    now: wake.start + 4000,
    phase: { answered: { entry: 10, firstLine: "Flight at 9." } },
    wake,
  });
  expect(push.event).toBe("update");
  expect(Object.keys(push).toSorted()).toStrictEqual([
    "event",
    "kind",
    "state",
  ]);
  expect(Object.keys(push.state).toSorted()).toStrictEqual([
    "asked",
    "id",
    "joinsUntil",
    "phase",
    "wakes",
  ]);
  await pusher(TOKEN, push);
  const parsed = z
    .object({
      aps: z
        .object({
          "dismissal-date": z.number().optional(),
          event: z.string(),
        })
        .loose(),
    })
    .parse(JSON.parse(sent[0]?.body ?? "{}"));
  expect(parsed.aps.event).toBe("update");
  expect(parsed.aps["dismissal-date"]).toBeUndefined();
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
