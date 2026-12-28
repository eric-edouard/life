import { expect, test } from "bun:test";
import { generateKeyPairSync, verify } from "node:crypto";

import { z } from "zod";

import { fcmMessageOf, fcmPusher } from "./fcm-request";
import type { RelayPush } from "./push";
import { GOOGLE_TOKEN } from "./push";

const TOKEN = `${"c".repeat(22)}:APA91b${"x-_".repeat(40)}`;
const PUSH_ID = "9f2c41d07ab35e68";
const CARD = {
  kind: "requestForOwner.new",
  level: "active",
  pushId: PUSH_ID,
} as const;
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const ACCOUNT = Buffer.from(
  JSON.stringify({
    client_email: "sender@made-up.example",
    private_key: privateKey.export({ format: "pem", type: "pkcs8" }),
    project_id: "made-up",
    type: "service_account",
  })
).toString("base64");

/** Why the relay says it was refused. */
const Said = z.object({ reason: z.string() });

/** Google's refusal, as it wrote one to a made-up token on 23 Dec 2026. */
const refused = (code: number, status: string, errorCode?: string) =>
  Response.json(
    {
      error: {
        code,
        details:
          typeof errorCode === "string"
            ? [
                {
                  "@type": "type.googleapis.com/google.rpc.BadRequest",
                  fieldViolations: [],
                },
                {
                  "@type":
                    "type.googleapis.com/google.firebase.fcm.v1.FcmError",
                  errorCode,
                },
              ]
            : undefined,
        message: "made up",
        status,
      },
    },
    { status: code }
  );

/** Google, answering each message in turn (the last again), with every request kept. */
const google = (...answers: (() => Promise<Response> | Response)[]) => {
  const signIns: URLSearchParams[] = [];
  const messages: { bearer: string | null; body: unknown; url: string }[] = [];
  const pauses: number[] = [];
  const pusher = fcmPusher(
    ACCOUNT,
    async (url, init) => {
      if (url === "https://oauth2.googleapis.com/token") {
        signIns.push(new URLSearchParams(await new Response(init.body).text()));
        return Response.json({
          access_token: `bearer-${signIns.length}`,
        });
      }
      messages.push({
        bearer: new Headers(init.headers).get("authorization"),
        body: await new Response(init.body).json(),
        url,
      });
      const next = answers.length > 1 ? answers.shift() : answers[0];
      return await (next?.() ?? Response.json({ name: "made-up" }));
    },
    (ms) => {
      pauses.push(ms);
      return Promise.resolve();
    }
  );
  return { messages, pauses, pusher, signIns };
};

test("a push goes to Google as its kind, its level and its ids, and nothing else", async () => {
  const { messages, pusher } = google();
  expect(await pusher(TOKEN, CARD)).toEqual({
    attempts: 1,
    body: "",
    host: "google",
    status: 200,
  });
  expect(messages).toEqual([
    {
      bearer: "Bearer bearer-1",
      body: {
        message: {
          android: { priority: "HIGH", ttl: "86400s" },
          data: {
            kind: "requestForOwner.new",
            level: "active",
            pushId: PUSH_ID,
          },
          token: TOKEN,
        },
      },
      url: "https://fcm.googleapis.com/v1/projects/made-up/messages:send",
    },
  ]);
  expect(GOOGLE_TOKEN.test(TOKEN)).toBe(true);
});

test("only what the phone shows wakes it at once, and what was removed goes as its ids", () => {
  const said = (push: Parameters<typeof fcmMessageOf>[0]) => {
    const { android, data } = fcmMessageOf(push, TOKEN).message;
    return [android.priority, data];
  };
  expect(said({ ...CARD, level: "passive" })[0]).toBe("NORMAL");
  expect(said({ kind: "hostUpdate.available" })).toEqual([
    "HIGH",
    { kind: "hostUpdate.available" },
  ]);
  expect(
    said({
      kind: "requestsForOwner.removed",
      removed: [PUSH_ID, "0123456789abcdef"],
    })
  ).toEqual([
    "NORMAL",
    {
      kind: "requestsForOwner.removed",
      removed: `${PUSH_ID},0123456789abcdef`,
    },
  ]);
  expect(
    said({ kind: "chat.message", level: "active", pushId: PUSH_ID })
  ).toEqual([
    "HIGH",
    { kind: "chat.message", level: "active", pushId: PUSH_ID },
  ]);
  expect(
    said({ kind: "chat.message", level: "passive", pushId: PUSH_ID })[0]
  ).toBe("NORMAL");
  expect(
    said({
      kind: "chat.messages.removed",
      removed: [PUSH_ID, "0123456789abcdef"],
    })
  ).toEqual([
    "NORMAL",
    {
      kind: "chat.messages.removed",
      removed: `${PUSH_ID},0123456789abcdef`,
    },
  ]);
});

test("it signs in once for pushes that come together, with a claim Google can check", async () => {
  const { messages, pusher, signIns } = google();
  await Promise.all([pusher(TOKEN, CARD), pusher(TOKEN, CARD)]);
  expect(signIns).toHaveLength(1);
  expect(messages.map((m) => m.bearer)).toEqual([
    "Bearer bearer-1",
    "Bearer bearer-1",
  ]);
  const [header = "", claims = "", signature = ""] = (
    signIns[0]?.get("assertion") ?? ""
  ).split(".");
  expect(
    verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      publicKey,
      Buffer.from(signature, "base64url")
    )
  ).toBe(true);
  expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toMatchObject(
    {
      aud: "https://oauth2.googleapis.com/token",
      iss: "sender@made-up.example",
      scope: "https://www.googleapis.com/auth/firebase.messaging",
    }
  );
});

test("a token Google calls gone is answered as Apple's 410, and any other refusal keeps it", async () => {
  const answerTo = async (refusal: Response) => {
    const { body, status } = await google(() => refusal).pusher(TOKEN, CARD);
    return [status, Said.parse(JSON.parse(body)).reason];
  };
  expect(await answerTo(refused(404, "NOT_FOUND", "UNREGISTERED"))).toEqual([
    410,
    "Unregistered",
  ]);
  expect(
    await answerTo(refused(403, "PERMISSION_DENIED", "SENDER_ID_MISMATCH"))
  ).toEqual([403, "SENDER_ID_MISMATCH"]);
  expect(await answerTo(refused(403, "PERMISSION_DENIED"))).toEqual([
    403,
    "PERMISSION_DENIED",
  ]);
  expect(
    await answerTo(refused(400, "INVALID_ARGUMENT", "INVALID_ARGUMENT"))
  ).toEqual([400, "INVALID_ARGUMENT"]);
  expect(
    await answerTo(refused(429, "RESOURCE_EXHAUSTED", "QUOTA_EXCEEDED"))
  ).toEqual([429, "QUOTA_EXCEEDED"]);
  expect(await answerTo(new Response("<html>", { status: 404 }))).toEqual([
    404,
    "Refused",
  ]);
});

test("a try cut off, Google down or a refused sign-in is tried once more, the last with a new sign-in", async () => {
  const ok = () => Response.json({ name: "made-up" });
  const cut = google(() => Promise.reject(new Error("reset")), ok);
  expect(await cut.pusher(TOKEN, CARD)).toMatchObject({
    attempts: 2,
    status: 200,
  });
  expect(cut.pauses).toEqual([1000]);
  const down = google(() => refused(503, "UNAVAILABLE", "UNAVAILABLE"));
  expect(await down.pusher(TOKEN, CARD)).toMatchObject({
    attempts: 2,
    status: 503,
  });
  expect(down.messages).toHaveLength(2);
  const stale = google(() => refused(401, "UNAUTHENTICATED"), ok);
  expect(await stale.pusher(TOKEN, CARD)).toMatchObject({
    attempts: 2,
    status: 200,
  });
  expect(stale.messages.map((m) => m.bearer)).toEqual([
    "Bearer bearer-1",
    "Bearer bearer-2",
  ]);
  const refusing = google(() => refused(401, "UNAUTHENTICATED"));
  expect((await refusing.pusher(TOKEN, CARD)).status).toBe(401);
  expect(refusing.messages).toHaveLength(2);
});

test("words never go to Google, whoever asks: a Live Activity is refused before anything is sent", async () => {
  const { messages, pusher, signIns } = google();
  const activity: RelayPush = {
    event: "update",
    kind: "liveActivity",
    priority: 10,
    state: {
      agentCount: 0,
      agents: [],
      agentsLead: false,
      at: 819_000_000,
      id: "4f7b1c1e-6a55-4d0e-9d43-0d5b1f3c9a10",
      lead: {
        heyLife: {
          state: {
            asked: "Where did I park?",
            id: "4f7b1c1e-6a55-4d0e-9d43-0d5b1f3c9a10",
            joinsUntil: 819_000_010,
            phase: { listening: {} },
            wakes: [{ end: 819_000_001, start: 819_000_000 }],
          },
        },
      },
    },
  };
  await expect(pusher(TOKEN, activity)).rejects.toThrow("never goes to Google");
  expect(messages.length + signIns.length).toBe(0);
});
