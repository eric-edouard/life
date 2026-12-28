import { describe, expect, it } from "bun:test";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { PushSubscriptionJson } from "./ota-push";
import {
  base64UrlOf,
  bytesOfBase64Url,
  isPushSubscription,
  pushRequestOf,
} from "./ota-push";
import type { OtaBuild, PushSend } from "./ota-server";
import { otaHandlerOf, otaPushOf } from "./ota-server";

const SALT_END = 16;
const HEADER_END = 21;
const POINT_BYTES = 65;
const AUTH_BYTES = 16;
const KEY_BITS = 128;
const NONCE_BITS = 96;
const IKM_BITS = 256;
const HTTP_GONE = 410;
const HTTP_CREATED = 201;
const OWNER_ONLY = 0o600;

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
/** A P-256 point in base64url: 65 bytes. */
const PUBLIC_KEY_CHARS = 87;
/** The permission bits of a file's mode lie below this. */
const PERMISSION_RANGE = 0o1000;

const text = new TextEncoder();
const concat = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> =>
  new Uint8Array(parts.flatMap((p: Uint8Array): number[] => [...p]));

/** A phone's side of Web Push: its subscription, and the decryption a browser does (RFC 8291). */
interface Phone {
  decrypt: (body: Uint8Array) => Promise<string>;
  subscription: PushSubscriptionJson;
}

const derive = async (
  salt: Uint8Array,
  ikm: Uint8Array,
  info: string | Uint8Array,
  bits: number
): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        hash: "SHA-256",
        info:
          typeof info === "string" ? text.encode(info) : new Uint8Array(info),
        name: "HKDF",
        salt: new Uint8Array(salt),
      },
      await crypto.subtle.importKey("raw", new Uint8Array(ikm), "HKDF", false, [
        "deriveBits",
      ]),
      bits
    )
  );

/** The phone's input keying material for one message: its ECDH secret with the server's key, bound to its auth. */
const phoneIkmOf = async (
  phone: { auth: Uint8Array; pair: CryptoKeyPair; publicRaw: Uint8Array },
  serverPublic: Uint8Array<ArrayBuffer>
): Promise<Uint8Array<ArrayBuffer>> => {
  const serverKey = await crypto.subtle.importKey(
    "raw",
    serverPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: serverKey },
      phone.pair.privateKey,
      IKM_BITS
    )
  );
  return await derive(
    phone.auth,
    shared,
    concat(text.encode("WebPush: info\0"), phone.publicRaw, serverPublic),
    IKM_BITS
  );
};

const decryptFor = async (
  phone: { auth: Uint8Array; pair: CryptoKeyPair; publicRaw: Uint8Array },
  body: Uint8Array
): Promise<string> => {
  const salt = body.slice(0, SALT_END);
  const ikm = await phoneIkmOf(
    phone,
    body.slice(HEADER_END, HEADER_END + POINT_BYTES)
  );
  const cek = await derive(
    salt,
    ikm,
    "Content-Encoding: aes128gcm\0",
    KEY_BITS
  );
  const nonce = await derive(
    salt,
    ikm,
    "Content-Encoding: nonce\0",
    NONCE_BITS
  );
  const plain = new Uint8Array(
    await crypto.subtle.decrypt(
      { iv: nonce, name: "AES-GCM" },
      await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]),
      body.slice(HEADER_END + POINT_BYTES)
    )
  );
  return new TextDecoder().decode(plain.slice(0, -1));
};

const makePhone = async (
  endpoint = "https://web.push.apple.com/abc"
): Promise<Phone> => {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );
  const publicRaw = new Uint8Array(
    await crypto.subtle.exportKey("raw", pair.publicKey)
  );
  const auth = crypto.getRandomValues(new Uint8Array(AUTH_BYTES));
  return {
    decrypt: (body: Uint8Array): Promise<string> =>
      decryptFor({ auth, pair, publicRaw }, body),
    subscription: {
      endpoint,
      keys: { auth: base64UrlOf(auth), p256dh: base64UrlOf(publicRaw) },
    },
  };
};

interface PushFixture {
  dir: string;
  push: ReturnType<typeof otaPushOf>;
  req: (path: string, body?: unknown) => Promise<Response>;
  sent: { body: Uint8Array; endpoint: string }[];
}

const setup = async (status = HTTP_CREATED): Promise<PushFixture> => {
  const dir = await mkdtemp(join(tmpdir(), "ota-push-"));
  const sent: { body: Uint8Array; endpoint: string }[] = [];
  const send: PushSend = (
    endpoint: string,
    init: { body: Uint8Array }
  ): Promise<{ status: number }> => {
    sent.push({ body: init.body, endpoint });
    return Promise.resolve({ status });
  };
  const config = {
    eventsPath: join(dir, "events.jsonl"),
    ipaPrefix: "Life",
    port: 0,
    publicDir: dir,
    pushDir: dir,
    title: "Life",
  };
  const push = otaPushOf(config, send);
  const handle = otaHandlerOf(config, push, (): Promise<never[]> =>
    Promise.resolve([])
  );
  const req = (path: string, body?: unknown): Promise<Response> =>
    handle(
      new Request(
        `http://127.0.0.1${path}`,
        body === undefined ? {} : { body: JSON.stringify(body), method: "POST" }
      )
    );
  return { dir, push, req, sent };
};

const FIRST_BUILD = "20261216.0900";
const NEXT_BUILD = "20261216.1100";

const build = (number: string): OtaBuild => ({
  build: number,
  builtAt: "",
  bytes: 1,
  changes: [
    { at: "2026-12-16T10:00:00Z", sha: "b", subject: "newer" },
    { at: "2026-12-16T08:00:00Z", sha: "a", subject: "older" },
  ],
  commit: "a",
  installUrl: "",
});

const permissionsOf = async (path: string): Promise<number> =>
  (await stat(path)).mode % PERMISSION_RANGE;

const BAD_ENDPOINTS = [
  "https://127.0.0.1/abc",
  "https://web.push.apple.com.example.invalid/abc",
  "https://fcm.googleapis.com/abc",
];

const FIXTURE_NOW_MS = Date.parse("2026-12-16T12:00:00Z");

describe("ota-push: one encrypted message his phone can read", () => {
  it("encrypts for the phone's keys and signs a VAPID token for its service", async () => {
    const phone = await makePhone();
    const keys = await (await import("./ota-push")).newVapidKeys();
    const req = await pushRequestOf(
      '{"title":"x"}',
      phone.subscription,
      keys,
      "https://mac.example.ts.net",
      FIXTURE_NOW_MS
    );
    expect(await phone.decrypt(req.body)).toBe('{"title":"x"}');
    expect(req.headers["content-encoding"]).toBe("aes128gcm");
    const { authorization = "" } = req.headers;
    const [token, k] = authorization.replace("vapid t=", "").split(", k=");
    expect(k).toBe(keys.publicKey);
    const [head, claims, signature] = (token ?? "").split(".");
    expect(
      JSON.parse(new TextDecoder().decode(bytesOfBase64Url(claims ?? "")))
    ).toMatchObject({
      aud: "https://web.push.apple.com",
      sub: "https://mac.example.ts.net",
    });
    const publicKey = await crypto.subtle.importKey(
      "raw",
      bytesOfBase64Url(keys.publicKey),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
    expect(
      await crypto.subtle.verify(
        { hash: "SHA-256", name: "ECDSA" },
        publicKey,
        bytesOfBase64Url(signature ?? ""),
        text.encode(`${head}.${claims}`)
      )
    ).toBe(true);
  });

  it("refuses a subscription that is not a browser's", async () => {
    const { subscription } = await makePhone();
    expect(isPushSubscription(subscription)).toBe(true);
    expect(
      isPushSubscription({
        endpoint: "http://x",
        keys: { auth: "a", p256dh: "b" },
      })
    ).toBe(false);
    expect(isPushSubscription({ endpoint: "https://x" })).toBe(false);
    // Only Apple's push service: never a tailnet, loopback or LAN address the Mac would post to.
    for (const endpoint of BAD_ENDPOINTS) {
      expect(isPushSubscription({ ...subscription, endpoint })).toBe(false);
    }
  });
});

describe("ota-push: subscriptions and the one announcement per build", () => {
  it("subscribes through the page, announces each new build once, never the first", async () => {
    const { dir, push, req, sent } = await setup();
    const phone = await makePhone();
    expect((await (await req("/push/key")).json()).publicKey).toHaveLength(
      PUBLIC_KEY_CHARS
    );
    expect((await req("/push/subscribe", { endpoint: "nope" })).status).toBe(
      HTTP_BAD_REQUEST
    );
    expect((await req("/push/subscribe", phone.subscription)).status).toBe(
      HTTP_OK
    );
    expect(await permissionsOf(join(dir, "push-subscriptions.json"))).toBe(
      OWNER_ONLY
    );
    expect(await permissionsOf(join(dir, "push-keys.json"))).toBe(OWNER_ONLY);
    expect(await push.announce(build(FIRST_BUILD))).toBe(0);
    expect(await push.announce(build(FIRST_BUILD))).toBe(0);
    expect(await push.announce(build(NEXT_BUILD))).toBe(1);
    expect(await push.announce(build(NEXT_BUILD))).toBe(0);
    expect(
      JSON.parse(await phone.decrypt(sent[0]?.body ?? new Uint8Array()))
    ).toStrictEqual({
      body: `Build ${NEXT_BUILD} is ready to install, with 1 change.`,
      tag: "build",
      title: "New Life build",
    });
    expect(
      (
        await (
          await req("/push/test", { endpoint: phone.subscription.endpoint })
        ).json()
      ).sent
    ).toBe(1);
    expect(
      (
        await req("/push/unsubscribe", {
          endpoint: phone.subscription.endpoint,
        })
      ).status
    ).toBe(HTTP_OK);
    expect(await push.announce(build("3"))).toBe(0);
  });

  it("drops a subscription its service says is gone", async () => {
    const { dir, push, req } = await setup(HTTP_GONE);
    await req("/push/subscribe", (await makePhone()).subscription);
    await push.announce(build("1"));
    expect(await push.announce(build("2"))).toBe(0);
    expect(
      await Bun.file(join(dir, "push-subscriptions.json")).json()
    ).toStrictEqual([]);
  });

  it("holds pushes while the host is too old or unknown, then announces once when it catches up (including across restarts)", async () => {
    const { dir, push, req, sent } = await setup();
    const phone = await makePhone();
    await req("/push/subscribe", phone.subscription);

    // Seed initial build while host is compatible: remembered, not announced.
    expect(await push.announce(build(FIRST_BUILD), "compatible")).toBe(0);

    // New build arrives while host is too old: held, nothing sent.
    expect(await push.announce(build(NEXT_BUILD), "too_old")).toBe(0);
    expect(await push.announce(build(NEXT_BUILD), "unknown")).toBe(0);
    expect(sent).toHaveLength(0);

    // Simulate a server restart: new otaPushOf reading the same dir still holds while too_old.
    const sendAfterRestart: PushSend = (
      endpoint: string,
      init: { body: Uint8Array }
    ): Promise<{ status: number }> => {
      sent.push({ body: init.body, endpoint });
      return Promise.resolve({ status: HTTP_CREATED });
    };
    const restarted = otaPushOf(
      {
        eventsPath: join(dir, "events.jsonl"),
        ipaPrefix: "Life",
        port: 0,
        publicDir: dir,
        pushDir: dir,
        title: "Life",
      },
      sendAfterRestart
    );
    expect(await restarted.announce(build(NEXT_BUILD), "too_old")).toBe(0);
    expect(sent).toHaveLength(0);

    // Host catches up: held announcement goes out exactly once.
    expect(await restarted.announce(build(NEXT_BUILD), "compatible")).toBe(1);
    expect(await restarted.announce(build(NEXT_BUILD), "compatible")).toBe(0);
    expect(sent).toHaveLength(1);
    expect(
      JSON.parse(await phone.decrypt(sent[0]?.body ?? new Uint8Array()))
    ).toStrictEqual({
      body: `Build ${NEXT_BUILD} is ready to install, with 1 change.`,
      tag: "build",
      title: "New Life build",
    });

    // Another server restart after the announcement never re-sends it.
    const restartedAgain = otaPushOf(
      {
        eventsPath: join(dir, "events.jsonl"),
        ipaPrefix: "Life",
        port: 0,
        publicDir: dir,
        pushDir: dir,
        title: "Life",
      },
      sendAfterRestart
    );
    expect(await restartedAgain.announce(build(NEXT_BUILD), "compatible")).toBe(
      0
    );
    expect(sent).toHaveLength(1);
  });

  it("announces a build held on a brand-new server once the host catches up across a restart", async () => {
    const { dir, push, req, sent } = await setup();
    const phone = await makePhone();
    await req("/push/subscribe", phone.subscription);

    expect(await push.announce(build(NEXT_BUILD), "too_old")).toBe(0);
    expect(sent).toHaveLength(0);

    const restarted = otaPushOf(
      {
        eventsPath: join(dir, "events.jsonl"),
        ipaPrefix: "Life",
        port: 0,
        publicDir: dir,
        pushDir: dir,
        title: "Life",
      },
      (endpoint, init) => {
        sent.push({ body: init.body, endpoint });
        return Promise.resolve({ status: HTTP_CREATED });
      }
    );
    expect(await restarted.announce(build(NEXT_BUILD), "compatible")).toBe(1);
    expect(await restarted.announce(build(NEXT_BUILD), "compatible")).toBe(0);
    expect(sent).toHaveLength(1);
  });
});
