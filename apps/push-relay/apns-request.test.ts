import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";

import { apnsPusher } from "./apns-request";

const APP_TOPIC = "com.example.app";

const TOKEN = "ab".repeat(32);
const SANDBOX = "https://api.sandbox.push.apple.com";
const PRODUCTION = "https://api.push.apple.com";
const BAD_TOKEN = '{"reason":"BadDeviceToken"}';
const PUSH = {
  kind: "requestForOwner.new",
  pushId: "0123456789abcdef",
} as const;
const KEY_PEM: string = generateKeyPairSync("ec", { namedCurve: "P-256" })
  .privateKey.export({ format: "pem", type: "pkcs8" })
  .toString();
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
