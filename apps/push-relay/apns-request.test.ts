import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { apnsPusher } from "./apns-request";

const APP_TOPIC = "com.example.app";

const TOKEN = "ab".repeat(32);

// The owner's server sent to sandbox while his phone ran an Ad Hoc build with a production token: every card's
// push was refused as BadDeviceToken and the token dropped, so he heard of none of them (8 Dec 2026).
test("a token the configured host calls bad is tried once on the other host", async () => {
  const privateKey = generateKeyPairSync("ec", { namedCurve: "P-256" })
    .privateKey.export({ format: "pem", type: "pkcs8" })
    .toString();
  const origins: string[] = [];
  const pusherAnswering = (good: string) =>
    apnsPusher(
      {
        environment: "sandbox",
        keyId: "KEY1234567",
        privateKey,
        teamId: "TEAM123456",
      },
      APP_TOPIC,
      (origin) => {
        origins.push(origin);
        return Promise.resolve(
          origin === good
            ? { body: "", status: 200 }
            : { body: '{"reason":"BadDeviceToken"}', status: 400 }
        );
      }
    );
  const push = { kind: "decision.new", pushId: "0123456789abcdef" } as const;
  expect(
    (await pusherAnswering("https://api.push.apple.com")(TOKEN, push)).status
  ).toBe(200);
  expect(origins).toEqual([
    "https://api.sandbox.push.apple.com",
    "https://api.push.apple.com",
  ]);
  origins.length = 0;
  expect(
    (await pusherAnswering("https://api.sandbox.push.apple.com")(TOKEN, push))
      .status
  ).toBe(200);
  expect(origins).toEqual(["https://api.sandbox.push.apple.com"]);
  origins.length = 0;
  // A passing outage on the other host is its answer, so the token is kept for the next push.
  const outage = apnsPusher(
    {
      environment: "sandbox",
      keyId: "KEY1234567",
      privateKey,
      teamId: "TEAM123456",
    },
    APP_TOPIC,
    (origin) =>
      Promise.resolve(
        origin === "https://api.push.apple.com"
          ? { body: "", status: 503 }
          : { body: '{"reason":"BadDeviceToken"}', status: 400 }
      )
  );
  expect((await outage(TOKEN, push)).status).toBe(503);
  const refused = await pusherAnswering("nowhere")(TOKEN, push);
  expect(refused).toEqual({ body: '{"reason":"BadDeviceToken"}', status: 400 });
  expect(origins).toHaveLength(2);
});
