import { describe, expect, test as it, spyOn, test } from "bun:test";
import {
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
} from "node:crypto";

import type { NewName } from "./admin";
import {
  DEFAULT_ANDROID_APP_ID,
  DEFAULT_ANDROID_SIGNERS,
} from "./android-attest";
import { clientDataHashOf } from "./app-attest";
import type { Dns } from "./dns";
import * as names from "./names";
import { limitOf, signupDesk } from "./signup";
import { openStore } from "./store";
import { makeAndroidAttestation } from "./test-support/android-attestation";
import { makeAttestation } from "./test-support/attestation";

const appId = "TEAM123456.com.example.life";
const mac = "a".repeat(64);
const RANDOM_NAME = /^[a-z2-7]{10}$/;
const account = "https://acme-v02.api.letsencrypt.org/acme/acct/123";

type Txt = Record<string, string[]> | Dns["txt"];

function fakeDns(txt: Txt = {}) {
  const caa = new Map<string, string>();
  const dns: Dns = {
    setNameRecords: (name, record) => {
      caa.set(name, record);
      return Promise.resolve();
    },
    txt:
      typeof txt === "function"
        ? txt
        : (host) => Promise.resolve(txt[host] ?? []),
  };
  return { caa, dns };
}

function deskWith(
  txt?: Txt,
  onNewName?: (name: NewName) => void,
  closeMac?: (macId: string) => void
) {
  const { caa, dns } = fakeDns(txt);
  const store = openStore(":memory:");
  let root = "";
  // A clock stopped a minute after the signup service's start, moved on by `later`: the made-up certificates, made in that
  // minute to the second, are valid from then.
  const start = new Date();
  let ahead = 60_000;
  const current = () => new Date(start.getTime() + ahead);
  const desk = signupDesk({
    appId,
    closeMac,
    dns,
    now: current,
    onNewName,
    get rootPem() {
      return root;
    },
    secret: Buffer.alloc(32, 1),
    store,
  });
  const later = (ms: number) => {
    ahead += ms;
  };
  /** A sign-up as the phone and Mac make it: a challenge, an attestation over it, the request. */
  const signUp = async (
    macId: string,
    extra: { name?: string; accountUri?: string } = {}
  ) => {
    const accountUri = extra.accountUri ?? account;
    const challengeReply = await desk.answer({ op: "challenge" }, macId);
    if (!("challenge" in challengeReply)) {
      throw new Error("expected challenge");
    }
    const { challenge } = challengeReply;
    const made = makeAttestation(
      appId,
      clientDataHashOf(Buffer.from(challenge, "base64"), macId, accountUri)
    );
    root = made.rootPem;
    return await desk.answer(
      {
        accountUri,
        attestation: made.attestation.toString("base64"),
        challenge,
        keyId: made.keyId.toString("base64"),
        name: extra.name,
        op: "signup",
      },
      macId
    );
  };
  return { caa, current, desk, later, signUp, store };
}

it("relay-signup-random-name-caa: a signed-up Mac gets a random name, its CAA record naming its account, HTTP-01 only", async () => {
  const { caa, signUp, store } = deskWith();
  const answer = await signUp(mac);
  if (!("address" in answer)) {
    throw new Error("expected address answer");
  }
  expect(answer.name).toMatch(RANDOM_NAME);
  expect(answer.address).toBe(`${answer.name}.hostedbyme.app`);
  expect(caa.get(answer.name)).toBe(
    `0 issue "letsencrypt.org; accounturi=${account}; validationmethods=http-01"`
  );
  expect(store.macOfHost(answer.name, answer.address)).toBe(mac);
});

test("relay-signup-name-not-free: a picked name is checked live, then kept; a returning Mac keeps its name without a new proof", async () => {
  const { desk, signUp } = deskWith();
  expect(await desk.answer({ name: "sam-notes", op: "check" }, mac)).toEqual({
    status: "free",
  });
  expect(await signUp(mac, { name: "sam-notes" })).toMatchObject({
    name: "sam-notes",
  });
  const taken = await desk.answer(
    { name: "sam-notes", op: "check" },
    "b".repeat(64)
  );
  if (!("status" in taken) || taken.status !== "taken") {
    throw new Error("expected taken status");
  }
  expect(taken.status).toBe("taken");
  expect(taken.suggestions).toHaveLength(3);
  expect(await signUp("b".repeat(64), { name: "sam-notes" })).toEqual({
    error: "name not free",
  });
  const back = await desk.answer(
    {
      accountUri: account,
      attestation: "",
      challenge: "",
      keyId: "",
      op: "signup",
    },
    mac
  );
  expect(back).toMatchObject({ name: "sam-notes" });
});

describe("new names", (): void => {
  test("relay-signup-new-name-alert: only a newly stored name is announced, with the week's count; paused sign-ups refuse new Macs only", async (): Promise<void> => {
    const alerts: NewName[] = [];
    const { signUp, store } = deskWith(undefined, (name: NewName): void => {
      alerts.push(name);
    });
    await signUp(mac, { name: "sam-notes" });
    // The same Mac reading its address back is no new name.
    await signUp(mac);
    const [kim = "", newcomer = ""] = ["b", "c"].map((c: string): string =>
      c.repeat(mac.length)
    );
    await signUp(kim, { name: "kim-notes" });
    store.setSignupsPaused(true);
    expect(await signUp(newcomer)).toStrictEqual({
      error: "signups paused",
    });
    expect(await signUp(mac)).toMatchObject({ name: "sam-notes" });
    expect(
      alerts.map((a: NewName): string => `${a.name} ${a.count}/${a.cap}`)
    ).toStrictEqual(["sam-notes 1/10", "kim-notes 2/10"]);
  });
});

it("relay-signup-new-account-moves-caa: a returning Mac with a new account proves itself again and its CAA record moves", async () => {
  const { caa, signUp } = deskWith();
  await signUp(mac, { name: "sam-notes" });
  const other = "https://acme-v02.api.letsencrypt.org/acme/acct/999";
  expect(await signUp(mac, { accountUri: other })).toMatchObject({
    name: "sam-notes",
  });
  expect(caa.get("sam-notes")).toContain("acct/999");
});

it("relay-check-name-status: check answers blocked with its reason, malformed, and retired", async () => {
  const { desk, signUp, store } = deskWith();
  expect(await desk.answer({ name: "my-login", op: "check" }, mac)).toEqual({
    reason: "sign-in",
    status: "blocked",
  });
  expect(await desk.answer({ name: "-x", op: "check" }, mac)).toEqual({
    status: "malformed",
  });
  await signUp(mac, { name: "old-sam" });
  store.retire("old-sam");
  expect(
    await desk.answer({ name: "old-sam", op: "check" }, "b".repeat(64))
  ).toEqual({ status: "retired" });
  expect(store.macOfHost("old-sam", "old-sam.hostedbyme.app")).toBeNull();
  expect(await signUp(mac)).toEqual({
    error: "this Mac's address was retired",
  });
});

test("relay-signup-proof: a challenge is one Mac's, holds a day, and outlives nothing it isn't; a bad attestation or account is refused", async () => {
  const { desk, later } = deskWith();
  const challengeReply = await desk.answer({ op: "challenge" }, mac);
  if (!("challenge" in challengeReply)) {
    throw new Error("expected challenge");
  }
  const { challenge } = challengeReply;
  const ask = (over: object, from = mac) =>
    desk.answer(
      {
        accountUri: account,
        attestation: "",
        challenge,
        keyId: "",
        op: "signup",
        ...over,
      },
      from
    );
  expect(await ask({ accountUri: 'https://evil.example/acct/1";x' })).toEqual({
    error: "not a Let's Encrypt account",
  });
  expect(await ask({}, "b".repeat(64))).toEqual({
    error: "challenge unknown or expired",
  });
  expect(await ask({ challenge: "AAAA" })).toEqual({
    error: "challenge unknown or expired",
  });
  later(23 * 3_600_000);
  const badAttest = await ask({});
  if (!("error" in badAttest)) {
    throw new Error("expected error");
  }
  expect(badAttest.error).toStartWith("attestation refused");
  later(2 * 3_600_000);
  expect(await ask({})).toEqual({ error: "challenge unknown or expired" });
  expect(await desk.answer({ op: "nope" }, mac)).toEqual({
    error: "malformed request",
  });
  expect(await desk.answer({ attestation: 1, op: "signup" }, mac)).toEqual({
    error: "malformed request",
  });
});

test("relay-asks-60-per-minute: a limit counts within its window only", () => {
  const limit = limitOf(2, 1000);
  expect([limit.take("k", 0), limit.take("k", 1), limit.take("k", 2)]).toEqual([
    true,
    true,
    false,
  ]);
  expect(limit.take("k", 1001)).toBe(true);
});

test("relay-asks-total-keys: a limit drops keys with nothing left in their window once it holds too many", () => {
  const limit = limitOf(1, 1000, 2);
  limit.take("a", 0);
  limit.take("b", 0);
  // Past the cap, a and b are out of their window: dropped, so a counts afresh.
  expect(limit.take("c", 2000)).toBe(true);
  expect(limit.take("a", 2000)).toBe(true);
  expect(limit.take("a", 2001)).toBe(false);
  // Every key still in its window: the oldest goes, so it never holds more than its cap.
  const full = limitOf(1, 1000, 2);
  full.take("x", 0);
  full.take("y", 0);
  expect(full.take("z", 1)).toBe(true);
  expect(full.take("x", 2)).toBe(true);
});

test("relay-own-domain: an own domain is routed once its TXT record names the Mac; a newer proof moves it", async () => {
  const other = "b".repeat(64);
  const { desk, signUp, store } = deskWith({
    "_hostedbyme.life.example.com": [other],
  });
  expect(
    await desk.answer({ domain: "life.example.com", op: "own-domain" }, mac)
  ).toEqual({ error: "no address yet" });
  await signUp(mac);
  await signUp(other);
  const txtMismatch = await desk.answer(
    { domain: "life.example.com", op: "own-domain" },
    mac
  );
  expect("error" in txtMismatch && txtMismatch.error.includes("TXT")).toBe(
    true
  );
  expect(
    await desk.answer({ domain: "Life.Example.com", op: "own-domain" }, other)
  ).toEqual({ domain: "life.example.com" });
  expect(store.macOfHost(null, "life.example.com")).toBe(other);
  expect(
    await desk.answer({ domain: "x.hostedbyme.app", op: "own-domain" }, other)
  ).toEqual({ error: "not a domain" });
  expect(
    await desk.answer({ domain: "hostedbyme.app", op: "own-domain" }, other)
  ).toEqual({ error: "not a domain" });
});

// Regression case: relay-empty-name-apex (an empty name bypassed statusOf and wrote DNS at the zone apex; weekly cap reset on restart; freshName skipped blocked words).
test("relay-empty-name-apex: empty name is refused without writing DNS, freshName skips blocked words, and weekly cap survives restart", async () => {
  const { caa, current, desk, later, signUp, store } = deskWith();
  expect(await signUp(mac, { name: "" })).toEqual({ error: "name not free" });
  expect(caa.size).toBe(0);
  expect(store.byMac(mac)).toBeNull();

  // A blocked random name is skipped for a clean one.
  const pick = spyOn(names, "randomName")
    .mockReturnValueOnce("myloginabc")
    .mockReturnValueOnce("goodname23");
  try {
    expect(await signUp(mac)).toMatchObject({ name: "goodname23" });
  } finally {
    pick.mockRestore();
  }

  // Weekly cap (10/week) is backed by SQLite created_at, so a fresh signupDesk on the same store enforces it.
  const now = current();
  for (let i = 1; i < 10; i += 1) {
    store.add(
      `name${String(i).padStart(4, "0")}`,
      i.toString(16).padStart(64, "0"),
      account,
      now.toISOString()
    );
  }
  const { dns: dns2 } = fakeDns();
  let root2 = "";
  const restarted = signupDesk({
    appId,
    dns: dns2,
    now: () => now,
    get rootPem() {
      return root2;
    },
    secret: Buffer.alloc(32, 2),
    store,
  });
  const mac11 = "f".repeat(64);
  const challenge11 = await restarted.answer({ op: "challenge" }, mac11);
  if (!("challenge" in challenge11)) {
    throw new Error("expected challenge");
  }
  const { challenge } = challenge11;
  const made = makeAttestation(
    appId,
    clientDataHashOf(Buffer.from(challenge, "base64"), mac11, account)
  );
  root2 = made.rootPem;
  expect(
    await restarted.answer(
      {
        accountUri: account,
        attestation: made.attestation.toString("base64"),
        challenge,
        keyId: made.keyId.toString("base64"),
        op: "signup",
      },
      mac11
    )
  ).toEqual({ error: "too many new addresses, try later" });

  // After 7 days pass, the cap lifts cleanly.
  later(7 * 24 * 3_600_000 + 1000);
  const afterCap = await signUp(mac11);
  expect(
    "address" in afterCap && afterCap.address.endsWith(".hostedbyme.app")
  ).toBe(true);
  expect(desk).toBeDefined();
});

test("relay-asks-lru-refresh: a flood of new keys forgets the least recently used, never a busy Mac's count", () => {
  const limit = limitOf(2, 60_000, 3);
  limit.take("busy", 0);
  limit.take("flood-1", 1);
  limit.take("flood-2", 2);
  // The busy Mac asks again: it is now the most recently used, so the next flood key drops flood-1 instead.
  limit.take("busy", 3);
  limit.take("flood-3", 4);
  expect(limit.take("busy", 5)).toBe(false);
});

test("relay-writes-bounded: a Mac with a sign-up waiting, or one past the writes waiting in all, is answered too many requests", async () => {
  const { dns } = fakeDns();
  let open: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  const store = openStore(":memory:");
  store.add("sam", mac, account);
  const desk = signupDesk({
    appId,
    dns: {
      ...dns,
      txt: async () => {
        await held;
        return [];
      },
    },
    secret: Buffer.alloc(32, 1),
    store,
  });
  const ownDomain = (macId: string) =>
    desk.answer({ domain: "example.com", op: "own-domain" }, macId);
  const first = ownDomain(mac);
  expect(await ownDomain(mac)).toEqual({ error: "too many requests" });
  const many = Array.from({ length: 31 }, (_, i) =>
    ownDomain(i.toString(16).padStart(64, "c"))
  );
  expect(await ownDomain("d".repeat(64))).toEqual({
    error: "too many requests",
  });
  open();
  await Promise.all([first, ...many]);
  // Done waiting, the Mac is heard again.
  expect(await ownDomain("e".repeat(64))).toEqual({ error: "no address yet" });
});

test("relay-signup-dns-outside-turn: a slow TXT lookup for one Mac's domain never holds up another Mac's sign-up", async () => {
  const { desk, signUp, store } = deskWith(
    () =>
      new Promise(() => {
        // Never settles.
      })
  );
  store.add("sam", "b".repeat(64), account);
  void desk.answer({ domain: "example.com", op: "own-domain" }, "b".repeat(64));
  const signed = await signUp(mac);
  expect("name" in signed && typeof signed.name === "string").toBe(true);
});

test("relay-alias: only the authenticated host adds one alias, charged and notified once, including retries after pause", async () => {
  const alerts: NewName[] = [];
  const { desk, store, caa } = deskWith({}, (event) => {
    alerts.push(event);
  });
  const original = "abcdef2345";
  const request = { op: "alias", original, name: "garden-path" };
  const ask = (id = mac) => desk.answer(request, id);
  store.add(original, mac, account);
  store.setOwnDomain(mac, "home.example.org");
  expect(await ask("b".repeat(64))).toHaveProperty("error");
  expect(
    await desk.answer({ ...request, original: "abcdef2346" }, mac)
  ).toHaveProperty("error");
  for (const bad of ["bad--name", "admin", "other", "retired", original]) {
    if (bad === "other" || bad === "retired") {
      store.add(bad, bad, account);
    }
    if (bad === "retired") {
      store.retire(bad);
    }
    expect(await desk.answer({ ...request, name: bad }, mac)).toHaveProperty(
      "error"
    );
  }
  store.setSignupsPaused(true);
  expect(await ask()).toEqual({ error: "signups paused" });
  store.setSignupsPaused(false);
  const reply = await ask();
  expect(reply).toEqual({
    name: request.name,
    address: "garden-path.hostedbyme.app",
  });
  store.setSignupsPaused(true);
  expect(await ask()).toEqual(reply);
  store.setSignupsPaused(false);
  expect(
    await desk.answer({ ...request, name: "second-pick" }, mac)
  ).toHaveProperty("error");
  expect(alerts.map((x) => x.name)).toEqual([request.name]);
  expect(store.countCreatedSince("")).toBe(4);
  expect(caa.get(request.name)).toContain(account);
  expect(store.macOfHost(null, "home.example.org")).toBe(mac);
  for (const label of [original, request.name]) {
    expect(store.macOfHost(label, "")).toBe(mac);
    expect(await desk.answer({ op: "check", name: label }, mac)).toHaveProperty(
      "status",
      "taken"
    );
  }
  store.retire(request.name);
  expect(await ask()).toHaveProperty("error");
  for (const label of [original, request.name]) {
    expect(store.macOfHost(label, "")).toBeNull();
    expect(await desk.answer({ op: "check", name: label }, mac)).toEqual({
      status: "retired",
    });
  }
});
test("relay-alias-cap: an alias cannot bypass the weekly cap", async () => {
  const { desk, store, caa } = deskWith();
  const original = "abcdef2345";
  store.add(original, mac, account);
  for (let i = 1; i < 10; i++) {
    store.add(`seed${i}`, `host${i}`, account);
  }
  expect(
    await desk.answer({ op: "alias", original, name: "garden-path" }, mac)
  ).toEqual({ error: "too many new addresses, try later" });
  expect(caa.size).toBe(0);
});

test("relay-signup-android: Android Key Attestation signs up cleanly and refuses tampered or expired proofs", async () => {
  const { caa, dns } = fakeDns();
  const store = openStore(":memory:");
  let androidRoot = "";
  const desk = signupDesk({
    androidAppId: DEFAULT_ANDROID_APP_ID,
    get androidRootsPem() {
      return androidRoot ? [androidRoot] : undefined;
    },
    androidSigners: DEFAULT_ANDROID_SIGNERS,
    appId,
    dns,
    secret: Buffer.alloc(32, 2),
    store,
  });

  const defaultAndroidSigner = DEFAULT_ANDROID_SIGNERS[0];
  if (!defaultAndroidSigner) {
    throw new Error("expected default Android signer");
  }
  const challengeReply = await desk.answer({ op: "challenge" }, mac);
  if (
    !("challenge" in challengeReply) ||
    typeof challengeReply.challenge !== "string"
  ) {
    throw new Error("expected challenge reply");
  }
  const { challenge } = challengeReply;
  const made = makeAndroidAttestation(
    DEFAULT_ANDROID_APP_ID,
    defaultAndroidSigner,
    clientDataHashOf(Buffer.from(challenge, "base64"), mac, account)
  );
  androidRoot = made.rootPem;

  // Tampered Android proof (unlocked bootloader) is refused before allocating any name.
  const bad = makeAndroidAttestation(
    DEFAULT_ANDROID_APP_ID,
    defaultAndroidSigner,
    clientDataHashOf(Buffer.from(challenge, "base64"), mac, account),
    { deviceLocked: false }
  );
  expect(
    await desk.answer(
      {
        accountUri: account,
        chain: bad.chain,
        challenge,
        kind: "android",
        name: "android-sam",
        op: "signup",
      },
      mac
    )
  ).toEqual({
    error: "attestation refused: device boot not verified and locked",
  });
  expect(caa.size).toBe(0);

  // Valid Android proof allocates name and writes CAA record.
  const ok = await desk.answer(
    {
      accountUri: account,
      chain: made.chain,
      challenge,
      kind: "android",
      name: "android-sam",
      op: "signup",
    },
    mac
  );
  expect(ok).toEqual({
    address: "android-sam.hostedbyme.app",
    name: "android-sam",
  });
  expect(caa.get("android-sam")).toBe(
    `0 issue "letsencrypt.org; accounturi=${account}; validationmethods=http-01"`
  );

  // Mixed Apple/Android shape is rejected as malformed before reaching attestation.
  expect(
    await desk.answer(
      {
        accountUri: account,
        attestation: "a",
        chain: made.chain,
        challenge,
        keyId: "k",
        kind: "android",
        op: "signup",
      },
      "b".repeat(64)
    )
  ).toEqual({ error: "malformed request" });
});

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");

function makeEd25519Mac() {
  const seed = randomBytes(32);
  const privKey = createPrivateKey({
    format: "der",
    key: Buffer.concat([PKCS8_ED25519, seed]),
    type: "pkcs8",
  });
  const pubDer = createPublicKey(privKey).export({
    format: "der",
    type: "spki",
  });
  const macId = pubDer.subarray(-32).toString("hex");
  const signTransfer = (args: {
    epoch: number;
    fromMacId?: string;
    issuedAt: number;
    name: string;
    nonce: string;
  }) =>
    sign(
      null,
      Buffer.from(
        `transfer\n${args.fromMacId ?? macId}\n${args.name}\n${args.epoch}\n${args.issuedAt}\n${args.nonce}`,
        "utf8"
      ),
      privKey
    ).toString("base64");
  return { macId, signTransfer };
}

test("relay-transfer-moves: signed transfer moves primary name, alias, own domain, and CAA, closes old Mac, consumes zero quota/alerts, retries idempotently, and handles move-back", async () => {
  const alerts: NewName[] = [];
  const closed: string[] = [];
  const oldHost = makeEd25519Mac();
  const newHost = makeEd25519Mac();
  const { caa, current, desk, signUp, store } = deskWith(
    { "_hostedbyme.life.example": [oldHost.macId] },
    (n) => {
      alerts.push(n);
    },
    (id) => {
      closed.push(id);
    }
  );
  // Sign up oldHost with a random name, add an alias and an own domain.
  const initial = await signUp(oldHost.macId);
  if (!("name" in initial)) {
    throw new Error("expected initial signup name");
  }
  expect(
    await desk.answer(
      { name: "garden", op: "alias", original: initial.name },
      oldHost.macId
    )
  ).toEqual({ address: "garden.hostedbyme.app", name: "garden" });
  expect(
    await desk.answer(
      { domain: "life.example", op: "own-domain" },
      oldHost.macId
    )
  ).toEqual({ domain: "life.example" });
  // Give newHost a preexisting row to verify safe move-back / displaced-row tombstoning.
  await signUp(newHost.macId, { name: "old-new-host" });
  const alertsBefore = alerts.length;
  const countBefore = store.countCreatedSince(
    new Date(current().getTime() - 7 * 24 * 3_600_000).toISOString()
  );
  const newAccount = "https://acme-v02.api.letsencrypt.org/acme/acct/777";
  const issuedAt = current().getTime();
  const nonce = randomBytes(16).toString("hex");
  const req = {
    accountUri: newAccount,
    epoch: 0,
    fromMacId: oldHost.macId,
    issuedAt,
    name: "garden",
    nonce,
    op: "transfer" as const,
    signature: oldHost.signTransfer({
      epoch: 0,
      issuedAt,
      name: "garden",
      nonce,
    }),
  };

  expect(await desk.answer(req, newHost.macId)).toEqual({
    address: "garden.hostedbyme.app",
    epoch: 1,
    name: "garden",
  });
  expect(closed).toEqual([oldHost.macId]);
  expect(store.macOfHost(initial.name, `${initial.name}.hostedbyme.app`)).toBe(
    newHost.macId
  );
  expect(store.macOfHost("garden", "garden.hostedbyme.app")).toBe(
    newHost.macId
  );
  expect(store.macOfHost(null, "life.example")).toBe(newHost.macId);
  expect(caa.get(initial.name)).toContain("acct/777");
  expect(caa.get("garden")).toContain("acct/777");
  // Displaced name stays retired and never reused.
  expect(
    store.macOfHost("old-new-host", "old-new-host.hostedbyme.app")
  ).toBeNull();
  // Zero weekly signup quota consumed and zero operator alert sent.
  expect(alerts.length).toBe(alertsBefore);
  expect(
    store.countCreatedSince(
      new Date(current().getTime() - 7 * 24 * 3_600_000).toISOString()
    )
  ).toBe(countBefore);
  // Idempotent retry with the same request succeeds without failing replay check and returns live epoch.
  expect(await desk.answer(req, newHost.macId)).toEqual({
    address: "garden.hostedbyme.app",
    epoch: 1,
    name: "garden",
  });
  // Two-hop move (newHost -> thirdHost) using returned epoch 1 succeeds and increments epoch to 2.
  const thirdHost = makeEd25519Mac();
  const hop2Nonce = randomBytes(16).toString("hex");
  const hop2Account = "https://acme-v02.api.letsencrypt.org/acme/acct/778";
  expect(
    await desk.answer(
      {
        accountUri: hop2Account,
        epoch: 1,
        fromMacId: newHost.macId,
        issuedAt,
        name: "garden",
        nonce: hop2Nonce,
        op: "transfer",
        signature: newHost.signTransfer({
          epoch: 1,
          issuedAt,
          name: "garden",
          nonce: hop2Nonce,
        }),
      },
      thirdHost.macId
    )
  ).toEqual({
    address: "garden.hostedbyme.app",
    epoch: 2,
    name: "garden",
  });
  expect(store.macOfHost("garden", "garden.hostedbyme.app")).toBe(
    thirdHost.macId
  );
});

test("relay-transfer-rejections: forged signature, cancelled epoch, expired/future voucher, replayed nonce, retired name, and bad account are rejected", async () => {
  const oldHost = makeEd25519Mac();
  const newHost = makeEd25519Mac();
  const attacker = makeEd25519Mac();
  const { current, desk, later, signUp, store } = deskWith();
  await signUp(oldHost.macId, { name: "sam-move" });
  const newAccount = "https://acme-v02.api.letsencrypt.org/acme/acct/888";

  const makeReq = (
    overrides: Partial<{
      accountUri: string;
      epoch: number;
      fromMacId: string;
      issuedAt: number;
      name: string;
      nonce: string;
      signature: string;
    }> = {}
  ) => {
    const epoch = overrides.epoch ?? 0;
    const issuedAt = overrides.issuedAt ?? current().getTime();
    const name = overrides.name ?? "sam-move";
    const nonce = overrides.nonce ?? randomBytes(16).toString("hex");
    const fromMacId = overrides.fromMacId ?? oldHost.macId;
    return {
      accountUri: overrides.accountUri ?? newAccount,
      epoch,
      fromMacId,
      issuedAt,
      name,
      nonce,
      op: "transfer" as const,
      signature:
        overrides.signature ??
        oldHost.signTransfer({ epoch, fromMacId, issuedAt, name, nonce }),
    };
  };

  // Bad accountUri
  expect(
    await desk.answer(
      makeReq({ accountUri: "https://evil.example/acme/acct/1" }),
      newHost.macId
    )
  ).toEqual({ error: "not a Let's Encrypt account" });

  // Forged signature (signed by attacker key instead of oldHost)
  const forgedNonce = randomBytes(16).toString("hex");
  expect(
    await desk.answer(
      makeReq({
        nonce: forgedNonce,
        signature: attacker.signTransfer({
          epoch: 0,
          fromMacId: oldHost.macId,
          issuedAt: current().getTime(),
          name: "sam-move",
          nonce: forgedNonce,
        }),
      }),
      newHost.macId
    )
  ).toEqual({ error: "invalid transfer signature" });

  // Expired voucher (> 14 days old)
  expect(
    await desk.answer(
      makeReq({ issuedAt: current().getTime() - 15 * 24 * 3_600_000 }),
      newHost.macId
    )
  ).toEqual({ error: "transfer voucher expired" });

  // Absurdly future-dated voucher
  expect(
    await desk.answer(
      makeReq({ issuedAt: current().getTime() + 60 * 60_000 }),
      newHost.macId
    )
  ).toEqual({ error: "transfer voucher expired" });

  // transfer-cancel increments epoch and invalidates earlier epoch-0 voucher
  const epoch0Req = makeReq({ epoch: 0 });
  expect(await desk.answer({ op: "transfer-cancel" }, oldHost.macId)).toEqual({
    epoch: 1,
  });
  expect(await desk.answer(epoch0Req, newHost.macId)).toEqual({
    error: "transfer cancelled or superseded",
  });

  // Valid epoch-1 transfer succeeds, then replaying same nonce from another host fails
  const reusedNonce = randomBytes(16).toString("hex");
  const epoch1Req = makeReq({ epoch: 1, nonce: reusedNonce });
  expect(await desk.answer(epoch1Req, newHost.macId)).toEqual({
    address: "sam-move.hostedbyme.app",
    epoch: 2,
    name: "sam-move",
  });
  // Replay nonce in a new voucher signed by newHost (which now holds epoch 2) -> rejected
  const replayReq = {
    accountUri: newAccount,
    epoch: 2,
    fromMacId: newHost.macId,
    issuedAt: current().getTime(),
    name: "sam-move",
    nonce: reusedNonce,
    op: "transfer" as const,
    signature: newHost.signTransfer({
      epoch: 2,
      issuedAt: current().getTime(),
      name: "sam-move",
      nonce: reusedNonce,
    }),
  };
  expect(await desk.answer(replayReq, attacker.macId)).toEqual({
    error: "transfer voucher already used",
  });

  // Retired name is rejected
  store.retire("sam-move");
  later(1000);
  const retiredNonce = randomBytes(16).toString("hex");
  expect(
    await desk.answer(
      {
        accountUri: newAccount,
        epoch: 2,
        fromMacId: newHost.macId,
        issuedAt: current().getTime(),
        name: "sam-move",
        nonce: retiredNonce,
        op: "transfer",
        signature: newHost.signTransfer({
          epoch: 2,
          issuedAt: current().getTime(),
          name: "sam-move",
          nonce: retiredNonce,
        }),
      },
      attacker.macId
    )
  ).toEqual({ error: "address retired" });
});
