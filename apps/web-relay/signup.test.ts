import { expect, test } from "bun:test";
import { clientDataHashOf } from "./app-attest";
import type { Dns } from "./dns";
import { limitOf, signupDesk } from "./signup";
import { openStore } from "./store";
import { makeAttestation } from "./test-support/attestation";

const appId = "TEAM123456.com.example.life";
const mac = "a".repeat(64);
const RANDOM_NAME = /^[a-z2-7]{10}$/;
const account = "https://acme-v02.api.letsencrypt.org/acme/acct/123";

function fakeDns(txt: Record<string, string[]> = {}) {
  const caa = new Map<string, string>();
  const dns: Dns = {
    setCaa: (name, record) => {
      caa.set(name, record);
      return Promise.resolve();
    },
    txt: async (host) => txt[host] ?? [],
  };
  return { caa, dns };
}

function deskWith(txt?: Record<string, string[]>) {
  const { caa, dns } = fakeDns(txt);
  const store = openStore(":memory:");
  let root = "";
  const desk = signupDesk({
    appId,
    dns,
    get rootPem() {
      return root;
    },
    store,
  } as never);
  /** A sign-up as the phone and Mac make it: a challenge, an attestation over it, the request. */
  const signUp = async (
    macId: string,
    extra: { name?: string; accountUri?: string } = {}
  ) => {
    const accountUri = extra.accountUri ?? account;
    const { challenge } = (await desk.answer({ op: "challenge" }, macId)) as {
      challenge: string;
    };
    const made = makeAttestation(
      appId,
      clientDataHashOf(Buffer.from(challenge, "base64"), macId, accountUri)
    );
    root = made.rootPem;
    return desk.answer(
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
  return { caa, desk, signUp, store };
}

test("a signed-up Mac gets a random name, its CAA record naming its account, HTTP-01 only", async () => {
  const { caa, signUp, store } = deskWith();
  const answer = (await signUp(mac)) as { address: string; name: string };
  expect(answer.name).toMatch(RANDOM_NAME);
  expect(answer.address).toBe(`${answer.name}.hostedbyme.app`);
  expect(caa.get(answer.name)).toBe(
    `0 issue "letsencrypt.org; accounturi=${account}; validationmethods=http-01"`
  );
  expect(store.macOfHost(answer.name, answer.address)).toBe(mac);
});

test("a picked name is checked live, then kept; a returning Mac keeps its name without a new proof", async () => {
  const { desk, signUp } = deskWith();
  expect(await desk.answer({ name: "sam-notes", op: "check" }, mac)).toEqual({
    status: "free",
  });
  expect(await signUp(mac, { name: "sam-notes" })).toMatchObject({
    name: "sam-notes",
  });
  const taken = (await desk.answer(
    { name: "sam-notes", op: "check" },
    "b".repeat(64)
  )) as {
    status: string;
    suggestions: string[];
  };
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

test("a returning Mac with a new account proves itself again and its CAA record moves", async () => {
  const { caa, signUp } = deskWith();
  await signUp(mac, { name: "sam-notes" });
  const other = "https://acme-v02.api.letsencrypt.org/acme/acct/999";
  expect(await signUp(mac, { accountUri: other })).toMatchObject({
    name: "sam-notes",
  });
  expect(caa.get("sam-notes")).toContain("acct/999");
});

test("check answers blocked with its reason, malformed, and retired", async () => {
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

test("a challenge is one Mac's, used once; a bad attestation or account is refused", async () => {
  const { desk } = deskWith();
  const { challenge } = (await desk.answer({ op: "challenge" }, mac)) as {
    challenge: string;
  };
  const ask = (over: object, from = mac) =>
    desk.answer(
      {
        accountUri: account,
        attestation: "",
        challenge,
        keyId: "",
        op: "signup",
        ...over,
      } as never,
      from
    );
  expect(await ask({ accountUri: 'https://evil.example/acct/1";x' })).toEqual({
    error: "not a Let's Encrypt account",
  });
  expect(await ask({}, "b".repeat(64))).toEqual({
    error: "challenge unknown or expired",
  });
  expect(await ask({})).toEqual({ error: "challenge unknown or expired" });
  const { challenge: second } = (await desk.answer(
    { op: "challenge" },
    mac
  )) as { challenge: string };
  expect(
    ((await ask({ challenge: second })) as { error: string }).error
  ).toStartWith("attestation refused");
  expect(await desk.answer({ op: "nope" }, mac)).toEqual({
    error: "malformed request",
  });
  expect(await desk.answer({ attestation: 1, op: "signup" }, mac)).toEqual({
    error: "malformed request",
  });
});

test("fresh Mac ids can't grow the relay's memory: challenges are capped in all", async () => {
  const { desk } = deskWith();
  const answers = await Promise.all(
    Array.from({ length: 1001 }, (_, i) =>
      desk.answer({ op: "challenge" }, i.toString(16).padStart(64, "0"))
    )
  );
  expect(answers.filter((a) => "challenge" in a)).toHaveLength(1000);
  expect(answers.at(-1)).toEqual({ error: "busy, try again in a minute" });
});

test("a limit counts within its window only", () => {
  const limit = limitOf(2, 1000);
  expect([limit.take("k", 0), limit.take("k", 1), limit.take("k", 2)]).toEqual([
    true,
    true,
    false,
  ]);
  expect(limit.take("k", 1001)).toBe(true);
});

test("a limit drops keys with nothing left in their window once it holds too many", () => {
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

test("an own domain is routed once its TXT record names the Mac; a newer proof moves it", async () => {
  const other = "b".repeat(64);
  const { desk, signUp, store } = deskWith({
    "_hostedbyme.life.example.com": [other],
  });
  expect(
    await desk.answer({ domain: "life.example.com", op: "own-domain" }, mac)
  ).toEqual({ error: "no address yet" });
  await signUp(mac);
  await signUp(other);
  expect(
    await desk.answer({ domain: "life.example.com", op: "own-domain" }, mac)
  ).toMatchObject({ error: expect.stringContaining("TXT") });
  expect(
    await desk.answer({ domain: "Life.Example.com", op: "own-domain" }, other)
  ).toEqual({ domain: "life.example.com" });
  expect(store.macOfHost(null, "life.example.com")).toBe(other);
  expect(
    await desk.answer({ domain: "x.hostedbyme.app", op: "own-domain" }, other)
  ).toEqual({ error: "not a domain" });
});
