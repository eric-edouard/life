import { expect, spyOn, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
// biome-ignore lint/performance/noNamespaceImport: a test stops the clock
import * as clockModule from "../../core/clock";
import { expectWire } from "../../test-data/connector/wire-fixture";
import type { Verify } from "./auth";
import { admittedPort } from "./auth";
import { createStatusReads, setupLines } from "./status-reads";
import {
  certificateRetryMsOf,
  certificateStateOf,
  isPickOverdueOf,
  isSignUpDueOf,
  originToWriteOf,
  publicKeyShaOf,
  randomNameOf,
  readWebAddressState,
  strangersOf,
  webAddressRoutes,
} from "./web-address";

const DAY = 86_400_000;

test("the web address becomes the origin only when none is set: never over his own, a tunnel's, or a connector turned off", () => {
  const web = "https://k7p2m9x4qa.hostedbyme.app";
  expect(originToWriteOf(undefined, web)).toBe(web);
  expect(originToWriteOf({}, web)).toBe(web);
  expect(
    originToWriteOf({ off: true, origin: "https://life.example.com" }, web)
  ).toBeNull();
  expect(
    originToWriteOf({ origin: "https://life.example.com" }, web)
  ).toBeNull();
  expect(originToWriteOf({ off: true }, web)).toBeNull();
});

test("a certificate is due at two thirds of its life, and a warning within 10 days of its end", () => {
  const notBefore = new Date("2026-12-01T00:00:00Z");
  const notAfter = new Date(notBefore.getTime() + 90 * DAY);
  const at = (days: number) => new Date(notBefore.getTime() + days * DAY);
  expect(certificateStateOf({ notAfter, notBefore }, at(59))).toEqual({
    isDue: false,
    isEnding: false,
  });
  expect(certificateStateOf({ notAfter, notBefore }, at(60)).isDue).toBe(true);
  expect(certificateStateOf({ notAfter, notBefore }, at(81)).isEnding).toBe(
    true
  );
});

test("the transparency watch names only the certificates whose key isn't this Mac's", () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ours = publicKeyShaOf(
    privateKey.export({ format: "pem", type: "pkcs8" }).toString()
  );
  expect(ours).toHaveLength(64);
  expect(
    strangersOf(
      [
        { id: "1", not_before: "2026-12-02T00:00:00Z", pubkey_sha256: ours },
        {
          id: "2",
          not_before: "2026-12-02T00:00:00Z",
          pubkey_sha256: "0".repeat(64),
        },
        // His own domain's older certificate, from before he added it: not a stranger.
        {
          id: "3",
          not_before: "2026-01-01T00:00:00Z",
          pubkey_sha256: "0".repeat(64),
        },
      ],
      ours,
      Date.parse("2026-12-01T00:00:00Z")
    )
  ).toEqual(["2"]);
});

test("the phone's proof route takes his app's token only, never an agent's or none", async () => {
  const verify = ((token: string) =>
    Promise.resolve(
      token === "agent"
        ? { extra: { agent: "agent_1" } }
        : { refusal: "unauthorized" }
    )) as unknown as Verify;
  const app = admittedPort(webAddressRoutes(), verify);
  const ask = (authorization?: string) =>
    app.request("/web-address/proof", {
      headers: authorization ? { authorization } : {},
      method: "POST",
    });
  expect((await ask()).status).toBe(401);
  expect((await ask("Bearer agent")).status).toBe(403);
});

test("setup's asks are read strictly on the local port: an unknown op or a long name is 400 before the relay is asked", async () => {
  const app = createStatusReads(() => Promise.resolve(null), 46_201);
  for (const body of [
    { op: "release" },
    { name: "x".repeat(65), op: "check" },
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: one case at a time
    const res = await app.request("http://127.0.0.1:46201/web-address", {
      body: JSON.stringify(body),
      headers: { host: "127.0.0.1:46201" },
      method: "POST",
    });
    expect(res.status).toBe(400);
  }
});

test("a setup caller that hangs up mid-answer stops only the lines: nothing is left to throw unhandled", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    // A check, with no Mac link started here: the ask fails after the caller left.
    const res = setupLines({ name: "k7p2m9x4qa", op: "check" });
    await res.body?.cancel();
    // The failed ask's line lands after the cancel; a turn of the event loop lets any rejection surface.
    for (const _turn of [1, 2, 3, 4, 5]) {
      // biome-ignore lint/performance/noAwaitInLoops: a few turns, in order
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("a random name has the relay's shape: 10 of a-z and 2-7", () => {
  expect(randomNameOf(Buffer.from([0, 25, 26, 31, 32, 255, 7, 8, 9, 10]))).toBe(
    "az27a7hijk"
  );
  expect(randomNameOf()).toHaveLength(10);
});

test("a proof waits for setup's pick; with no pick an hour on, the random name is taken", () => {
  const proof = { attestation: "a", challenge: "c", keyId: "k" };
  const at = new Date("2026-12-09T10:00:00Z");
  const later = (minutes: number) => new Date(at.getTime() + minutes * 60_000);
  const state = { proof, proofAt: at.toISOString() };
  expect(isPickOverdueOf(state, later(59))).toBe(false);
  expect(isPickOverdueOf(state, later(60))).toBe(true);
  expect(isPickOverdueOf({ ...state, isPicked: true }, later(120))).toBe(false);
  expect(isPickOverdueOf({ proofAt: at.toISOString() }, later(120))).toBe(
    false
  );
});

// Regression case: web-address-first-proof-time (a phone sending a fresh proof on each open never holds the fallback off).
test("a second proof keeps the first proof's time, so the fallback still comes an hour after the first", async () => {
  const verify = (() => Promise.resolve({ extra: {} })) as unknown as Verify;
  const app = admittedPort(webAddressRoutes(), verify);
  const at = new Date("2026-12-09T10:00:00Z");
  const later = (minutes: number) => new Date(at.getTime() + minutes * 60_000);
  const now = spyOn(clockModule, "clock").mockReturnValue(at);
  const send = () =>
    app.request("/web-address/proof", {
      body: JSON.stringify({ attestation: "a", challenge: "c", keyId: "k" }),
      headers: { authorization: "Bearer his" },
      method: "POST",
    });
  try {
    const first = await (await send()).json();
    expectWire("web_address_proof", first);
    expect(first).toEqual({ waiting: "setup's pick of a name" });
    now.mockReturnValue(later(59));
    await send();
    expect(isPickOverdueOf(readWebAddressState(), later(60))).toBe(true);
  } finally {
    now.mockRestore();
  }
});

// Regression case: web-address-certificate-soon (a failed first certificate waited an hour, while setup said it finishes by itself).
test("a first certificate that failed is tried again within minutes, doubling, then left to the hourly check", () => {
  expect([0, 1, 2, 3, 4, 5].map(certificateRetryMsOf)).toEqual([
    60_000,
    120_000,
    240_000,
    480_000,
    960_000,
    null,
  ]);
});

// Regression case: web-address-signup-retry (a picked name whose sign-up failed waited for the phone's next proof).
test("a picked name with its proof and no address is signed up again by the hourly check", () => {
  const proof = { attestation: "a", challenge: "c", keyId: "k" };
  expect(isSignUpDueOf({ isPicked: true, proof })).toBe(true);
  expect(isSignUpDueOf({ isPicked: false, proof })).toBe(false);
  expect(isSignUpDueOf({ isPicked: true })).toBe(false);
  expect(
    isSignUpDueOf({
      address: "k7p2m9x4qa.hostedbyme.app",
      isPicked: true,
      proof,
    })
  ).toBe(false);
});
