import { describe, expect, it, spyOn, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { Client } from "acme-client";
import { z } from "zod";

import * as clockModule from "../../core/clock";
import { parseJsonlLine } from "../../core/jsonl";
import { SECRET_DIRS, writePrivate } from "../../core/secret";
import { expectWire } from "../../test-data/connector/wire-fixture";
import type { Verify } from "./auth";
import { admittedPort, SCOPE } from "./auth";
import { createStatusReads, setupLines } from "./status-reads";
import {
  answerSetupAsk,
  certificateRetryMsOf,
  certificateStateOf,
  hourly,
  isPickOverdueOf,
  isSignUpDueOf,
  originToWriteOf,
  publicKeyShaOf,
  randomNameOf,
  readWebAddressState,
  startWebAddress,
  strangersOf,
  webAddressRoutes,
  webAddressStatus,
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
  const verify: Verify = (token) => {
    if (token === "agent") {
      return Promise.resolve({
        clientId: "agent",
        extra: { agent: "agent_1" },
        scopes: [SCOPE],
      });
    }
    return Promise.resolve({ refusal: "invalid", why: "unauthorized" });
  };
  const app = admittedPort(webAddressRoutes(), verify);
  const ask = (authorization?: string) =>
    app.request("/web-address/proof", {
      headers: authorization ? { authorization } : {},
      method: "POST",
    });
  expect((await ask()).status).toBe(401);
  expect((await ask("Bearer agent")).status).toBe(403);
});

const local = createStatusReads(() => Promise.resolve(null), 46_201);

test("setup's asks are read strictly on the local port: an unknown op or a long name is 400 before the relay is asked", async () => {
  for (const body of [
    { op: "release" },
    { name: "x".repeat(65), op: "check" },
  ]) {
    const res = await local.request("http://127.0.0.1:46201/web-address", {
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
  const verify: Verify = () =>
    Promise.resolve({
      clientId: "phone",
      extra: { phone: true },
      scopes: [SCOPE],
    });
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
    const first: unknown = await (await send()).json();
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

const url = "http://127.0.0.1:46201/web-address";
const headers: HeadersInit = { host: "127.0.0.1:46201" };
const name = "sam-notes";
const dir: string = SECRET_DIRS.webAddress;
const statePath = join(dir, "state.json");

const lines = async (op: "check" | "pick"): Promise<unknown[]> => {
  const res = await local.request(url, {
    body: JSON.stringify({ name, op }),
    headers,
    method: "POST",
  });
  const body = await res.text();
  if (
    !res.ok ||
    res.headers.get("content-type") !== "application/x-ndjson" ||
    !body.endsWith("\n")
  ) {
    throw new Error("Expected a newline-terminated setup stream");
  }
  return body
    .slice(0, -1)
    .split("\n")
    .map((line) => parseJsonlLine(line, z.json()));
};

const restoreAddress = async (
  saved: ReturnType<typeof readWebAddressState>
): Promise<void> => {
  writePrivate(statePath, JSON.stringify(saved));
  await Promise.all(
    ["account.key", "tls.key", "cert.pem"].map((file) =>
      rm(join(dir, file), { force: true })
    )
  );
};
describe("web-address-setup-wire", () => {
  it("serves the Mac's status, check and wait for proof", async () => {
    using relay = spyOn(
      await import("./web-address"),
      "askRelay"
    ).mockResolvedValue({
      status: "free",
    });
    const saved = readWebAddressState();
    try {
      writePrivate(statePath, JSON.stringify({ pick: name }));
      expectWire(
        "web_address_status",
        await (await local.request(url, { headers })).json()
      );
      expectWire("web_address_check", await lines("check"));
      expectWire("web_address_waiting", await lines("pick"));
      expect(relay).toHaveBeenCalledWith({ name, op: "check" });
    } finally {
      await restoreAddress(saved);
    }
  });

  it("streams the pick stages and final address to the Mac", async () => {
    using relay = spyOn(
      await import("./web-address"),
      "askRelay"
    ).mockResolvedValue({
      address: `${name}.hostedbyme.app`,
      name,
    });
    using origin = spyOn(
      await import("../../core/settings"),
      "setSettings"
    ).mockImplementation(() => undefined);
    using certificate = spyOn(Client.prototype, "auto").mockResolvedValue(
      "test certificate"
    );
    using reachable = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response()
    );
    const saved = readWebAddressState();
    try {
      writePrivate(
        statePath,
        JSON.stringify({
          accountUri: "https://example.invalid/account",
          proof: { attestation: "a", challenge: "c", keyId: "k" },
        })
      );
      expectWire("web_address_pick", await lines("pick"));
      expect(
        [relay, certificate, reachable, origin].map(
          (spy) => spy.mock.calls.length
        )
      ).toStrictEqual([1, 1, 1, 1]);
    } finally {
      await restoreAddress(saved);
    }
  });
});

const SAMPLE_PROOF = {
  attestation: "att-1",
  challenge: "chg-1",
  keyId: "key-1",
};
const NEWER_PROOF = {
  attestation: "att-2",
  challenge: "chg-2",
  keyId: "key-2",
};
const PROOF_TIME = "2026-12-09T10:00:00Z";
const ACCOUNT_URI = "https://example.invalid/account";
const SHA_HEX_LEN = 64;
const EXPECTED_REFUSAL_CALLS = 3;
const STRANGER_KEY = "0".repeat(SHA_HEX_LEN);
const STRANGER_BODY = `[{"id":"ct-99","not_before":"2026-12-09T10:00:00Z","pubkey_sha256":"${STRANGER_KEY}"}]`;

const seedRefusalState = (
  extra: Record<string, unknown> = {}
): ReturnType<typeof readWebAddressState> => {
  const saved = readWebAddressState();
  writePrivate(
    statePath,
    JSON.stringify({
      accountUri: ACCOUNT_URI,
      isRandomPick: true,
      pick: "k7p2m9x4qa",
      proof: SAMPLE_PROOF,
      proofAt: PROOF_TIME,
      ...extra,
    })
  );
  return saved;
};

const writeNewerProofDuringSignup = (): void => {
  writePrivate(
    statePath,
    JSON.stringify({
      ...readWebAddressState(),
      proof: NEWER_PROOF,
      proofAt: PROOF_TIME,
    })
  );
};

const pickAndRead = async (): Promise<
  ReturnType<typeof readWebAddressState>
> => {
  await answerSetupAsk({ op: "pick" });
  return readWebAddressState();
};

describe("web-address-refusal-regressions", () => {
  it("web-address-refusal-retains-proof-and-name: keeps proof on non-proof refusals and rotates random pick only on name not free", async () => {
    const mod = await import("./web-address");
    using relay = spyOn(mod, "askRelay")
      .mockResolvedValueOnce({ error: "signups paused" })
      .mockResolvedValueOnce({ error: "name not free" })
      .mockResolvedValueOnce({ error: "challenge unknown or expired" });
    const saved = seedRefusalState();
    try {
      const [afterPaused, afterTaken, afterExpired] = [
        await pickAndRead(),
        await pickAndRead(),
        await pickAndRead(),
      ];
      expect([
        relay.mock.calls.length,
        afterPaused.proof?.challenge,
        afterPaused.pick,
        afterTaken.proof?.challenge,
        afterTaken.pick !== "k7p2m9x4qa" && afterTaken.isRandomPick === true,
        afterExpired.proof,
      ]).toStrictEqual([
        EXPECTED_REFUSAL_CALLS,
        "chg-1",
        "k7p2m9x4qa",
        "chg-1",
        true,
        undefined,
      ]);
    } finally {
      await restoreAddress(saved);
    }
  });

  it("keeps a newer proof arriving mid-flight during refusal", async () => {
    const mod = await import("./web-address");
    using relay = spyOn(mod, "askRelay").mockImplementation(async () => {
      writeNewerProofDuringSignup();
      return await Promise.resolve({ error: "attestation refused: bad" });
    });
    const saved = seedRefusalState();
    try {
      const after = await pickAndRead();
      expect([relay.mock.calls.length, after.proof]).toStrictEqual([
        1,
        NEWER_PROOF,
      ]);
    } finally {
      await restoreAddress(saved);
    }
  });
});

describe("web-address-status-and-hourly-regressions", () => {
  it("keeps a newer proof arriving mid-flight during success", async () => {
    const mod = await import("./web-address");
    using relay = spyOn(mod, "askRelay").mockImplementation(async () => {
      writeNewerProofDuringSignup();
      return await Promise.resolve({
        address: `${name}.hostedbyme.app`,
        name,
      });
    });
    using origin = spyOn(
      await import("../../core/settings"),
      "setSettings"
    ).mockImplementation(() => undefined);
    using cert = spyOn(Client.prototype, "auto").mockResolvedValue("test cert");
    using fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response()
    );
    const saved = seedRefusalState();
    try {
      const after = await pickAndRead();
      expect([
        relay.mock.calls.length,
        origin.mock.calls.length,
        cert.mock.calls.length,
        fetchSpy.mock.calls.length,
        after.proof,
      ]).toStrictEqual([1, 1, 1, 1, NEWER_PROOF]);
    } finally {
      await restoreAddress(saved);
    }
  });

  it("web-address-status-read-only: GET webAddressStatus never writes state.json", async () => {
    const saved = readWebAddressState();
    try {
      await rm(statePath, { force: true });
      const status = webAddressStatus();
      expect([
        typeof status.name === "string",
        await Bun.file(statePath).exists(),
      ]).toStrictEqual([false, false]);
    } finally {
      await restoreAddress(saved);
    }
  });
});

const FIRST_WATCH_TIME = new Date("2026-12-18T10:00:00Z");

describe("web-address-hourly-regressions", () => {
  it("web-address-hourly-runs-cert-spotter-on-renew-error: runs Cert Spotter even when renewal fails", async () => {
    using now = spyOn(clockModule, "clock").mockReturnValue(FIRST_WATCH_TIME);
    using cert = spyOn(Client.prototype, "auto").mockRejectedValue(
      new Error("acme down")
    );
    using fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(STRANGER_BODY, {
        headers: { "content-type": "application/json" },
      })
    );
    const saved = readWebAddressState();
    try {
      writePrivate(
        statePath,
        JSON.stringify({
          accountUri: ACCOUNT_URI,
          address: `${name}.hostedbyme.app`,
        })
      );
      await expect(hourly()).rejects.toThrow("acme down");
      expect([
        now.mock.calls.length > 0,
        cert.mock.calls.length,
        fetchSpy.mock.calls.length,
        fetchSpy.mock.calls[0]?.[1]?.signal instanceof AbortSignal,
        readWebAddressState().strangers,
      ]).toStrictEqual([true, 1, 1, true, ["ct-99"]]);
    } finally {
      await restoreAddress(saved);
    }
  });
});

const NEXT_WATCH_TIME = new Date("2026-12-20T10:00:00Z");

describe("web-address-signup-and-startup-regressions", () => {
  it("runs Cert Spotter when hourly signup persists an address before initial renewal fails", async () => {
    const mod = await import("./web-address");
    using now = spyOn(clockModule, "clock").mockReturnValue(NEXT_WATCH_TIME);
    using relay = spyOn(mod, "askRelay").mockResolvedValue({
      address: `${name}.hostedbyme.app`,
      name,
    });
    using cert = spyOn(Client.prototype, "auto").mockRejectedValue(
      new Error("first cert failed")
    );
    using fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(STRANGER_BODY, {
        headers: { "content-type": "application/json" },
      })
    );
    const saved = seedRefusalState({ isPicked: true });
    try {
      await expect(hourly()).rejects.toThrow("first cert failed");
      expect([
        now.mock.calls.length > 0,
        relay.mock.calls.length,
        cert.mock.calls.length,
        fetchSpy.mock.calls.length,
        readWebAddressState().strangers,
      ]).toStrictEqual([true, 1, 1, 1, ["ct-99"]]);
    } finally {
      await restoreAddress(saved);
    }
  });

  it("startWebAddress does not throw synchronously when state.json is malformed and still installs the hourly timer", async () => {
    const saved = readWebAddressState();
    using errSpy = spyOn(console, "error").mockImplementation(() => undefined);
    let timer: ReturnType<typeof startWebAddress> | undefined;
    try {
      writePrivate(statePath, "{ broken json");
      timer = startWebAddress(() => undefined);
      await Promise.resolve();
      expect(errSpy.mock.calls.length).toBeGreaterThan(0);
    } finally {
      clearInterval(timer);
      await restoreAddress(saved);
    }
  });
});

const SIMULTANEOUS_WATCH_TIME = new Date("2026-12-22T10:00:00Z");
const CORRUPT_CERT_WATCH_TIME = new Date("2026-12-24T10:00:00Z");
const certPath = join(dir, "cert.pem");

describe("web-address-simultaneous-failure-regressions", () => {
  it("preserves the original renewal error and logs the secondary Cert Spotter failure when both reject", async () => {
    using now = spyOn(clockModule, "clock").mockReturnValue(
      SIMULTANEOUS_WATCH_TIME
    );
    using cert = spyOn(Client.prototype, "auto").mockRejectedValue(
      new Error("renew primary error")
    );
    using fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("cert spotter offline")
    );
    using logSpy = spyOn(await import("../../core/log"), "log");
    const saved = readWebAddressState();
    try {
      writePrivate(
        statePath,
        JSON.stringify({
          accountUri: ACCOUNT_URI,
          address: `${name}.hostedbyme.app`,
        })
      );
      await expect(hourly()).rejects.toThrow("renew primary error");
      expect([
        now.mock.calls.length > 0,
        cert.mock.calls.length,
        fetchSpy.mock.calls.length,
        logSpy.mock.calls.some(
          ([event, fields]) =>
            event === "run.error" &&
            fields?.step === "web-address.transparency" &&
            typeof fields.error === "string" &&
            fields.error.includes("cert spotter offline")
        ),
      ]).toStrictEqual([true, 1, 1, true]);
    } finally {
      await restoreAddress(saved);
    }
  });
});

describe("web-address-corrupt-cert-and-startup-regressions", () => {
  it("runs Cert Spotter and propagates the PEM error when cert.pem is malformed", async () => {
    using now = spyOn(clockModule, "clock").mockReturnValue(
      CORRUPT_CERT_WATCH_TIME
    );
    using fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(STRANGER_BODY, {
        headers: { "content-type": "application/json" },
      })
    );
    const saved = readWebAddressState();
    try {
      writePrivate(
        statePath,
        JSON.stringify({
          accountUri: ACCOUNT_URI,
          address: `${name}.hostedbyme.app`,
        })
      );
      writePrivate(certPath, "not a pem certificate");
      await expect(hourly()).rejects.toThrow();
      expect([
        now.mock.calls.length > 0,
        fetchSpy.mock.calls.length,
        readWebAddressState().strangers,
      ]).toStrictEqual([true, 1, ["ct-99"]]);
    } finally {
      await restoreAddress(saved);
    }
  });

  it("startWebAddress does not throw synchronously when cert.pem exists and state.json is malformed", async () => {
    const saved = readWebAddressState();
    using errSpy = spyOn(console, "error").mockImplementation(() => undefined);
    writePrivate(statePath, "{ broken json");
    writePrivate(certPath, "not a pem certificate");
    const timer = startWebAddress(() => undefined);
    try {
      await Promise.resolve();
      expect([Boolean(timer), errSpy.mock.calls.length > 0]).toStrictEqual([
        true,
        true,
      ]);
    } finally {
      clearInterval(timer);
      await restoreAddress(saved);
    }
  });
});

test("web-address-change: replay a lost reservation, repair a healthy single-name cert, then resume after installation without reissuing", async () => {
  const original = "abcdef2345.hostedbyme.app";
  const address = "garden.hostedbyme.app";
  const domain = "home.example.org";
  const saved = seedRefusalState({
    address: original,
    pick: "abcdef2345",
    domain,
  });
  const mod = await import("./web-address");
  const change = () => answerSetupAsk({ op: "change", name: "garden" });
  using relay = spyOn(mod, "askRelay").mockImplementation(() => {
    expect(readWebAddressState().pendingName).toBe("garden");
    return Promise.resolve({ name: "garden", address });
  });
  using fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response("[]")
  );
  using settingsSpy = spyOn(
    await import("../../core/settings"),
    "setSettings"
  ).mockImplementation(() => undefined);
  using issue = spyOn(Client.prototype, "auto").mockRejectedValue(
    new Error("offline")
  );
  try {
    const key = join(dir, "tls.key");
    const makeCert = (names: string[]) => {
      const result = Bun.spawnSync(
        [
          "openssl",
          "req",
          "-new",
          "-x509",
          "-key",
          key,
          "-days",
          "90",
          "-subj",
          `/CN=${original}`,
          "-addext",
          `subjectAltName=${names.map((n) => `DNS:${n}`).join(",")}`,
        ],
        { stderr: "pipe" }
      );
      if (result.exitCode !== 0) {
        throw new Error(result.stderr.toString());
      }
      return result.stdout.toString();
    };
    writePrivate(
      key,
      generateKeyPairSync("ec", { namedCurve: "P-256" })
        .privateKey.export({ format: "pem", type: "pkcs8" })
        .toString()
    );
    writePrivate(certPath, makeCert([original, domain]));
    relay.mockResolvedValueOnce({ error: "malformed request" });
    expect(await change()).toEqual({ refused: "malformed request" });
    expect(readWebAddressState().pendingName).toBeUndefined();
    relay.mockRejectedValueOnce(new Error("lost reply"));
    await expect(change()).rejects.toThrow("lost reply");
    // A pending change must not strand the original address past certificate expiry.
    await rm(certPath);
    relay.mockRejectedValueOnce(new Error("still unavailable"));
    issue.mockResolvedValueOnce(makeCert([original, domain]));
    await expect(hourly()).rejects.toThrow("still unavailable");
    expect(issue).toHaveBeenCalledTimes(1);
    expect(readWebAddressState().pendingName).toBe("garden");
    issue.mockClear();
    expect(settingsSpy).toHaveBeenCalledTimes(1);
    settingsSpy.mockClear();
    await expect(hourly()).rejects.toThrow("offline");
    expect(readWebAddressState()).toMatchObject({
      pendingName: "garden",
      address: original,
      proof: SAMPLE_PROOF,
    });
    expect(settingsSpy).not.toHaveBeenCalled();
    issue.mockResolvedValueOnce(makeCert([original, address]));
    await expect(hourly()).rejects.toThrow("cover all addresses");
    issue.mockResolvedValueOnce(makeCert([original, address, domain]));
    settingsSpy.mockImplementationOnce(() => {
      throw new Error("interrupted");
    });
    await expect(hourly()).rejects.toThrow("interrupted");
    expect(readWebAddressState().pendingName).toBe("garden");
    await hourly();
    expect(issue).toHaveBeenCalledTimes(3);
    expect(readWebAddressState()).toMatchObject({
      address,
      originalAddress: original,
      domain,
      proof: SAMPLE_PROOF,
    });
    expect(readWebAddressState().pendingName).toBeUndefined();
    expect(relay).toHaveBeenLastCalledWith({
      op: "alias",
      name: "garden",
      original: "abcdef2345",
    });
    await expect(change()).rejects.toThrow("once");
    expect(fetchSpy.mock.calls.length).toBeLessThanOrEqual(3);
  } finally {
    await restoreAddress(saved);
  }
});

test("only replace the managed connector origin", () => {
  const next = "https://new.example.org";
  const old = "https://old.example.org";
  expect(originToWriteOf({ origin: old }, next, old)).toBe(next);
  expect(originToWriteOf({ origin: old, off: true }, next, old)).toBeNull();
  expect(
    originToWriteOf({ origin: "https://personal.example.org" }, next, old)
  ).toBeNull();
});

test("pre-pair custom choice stays local and a conflict leaves the proof for the next pick", async () => {
  const saved = readWebAddressState();
  using relay = spyOn(
    await import("./web-address"),
    "askRelay"
  ).mockResolvedValue({ error: "name not free" });
  try {
    writePrivate(
      statePath,
      JSON.stringify({
        accountUri: ACCOUNT_URI,
        isRandomPick: true,
        pick: "abcdef2345",
      })
    );
    expect(await answerSetupAsk({ op: "pick", name: "garden" })).toHaveProperty(
      "waiting"
    );
    expect(relay).not.toHaveBeenCalled();
    expect(webAddressStatus()).toHaveProperty("customPick", "garden");
    writePrivate(
      statePath,
      JSON.stringify({ ...readWebAddressState(), proof: SAMPLE_PROOF })
    );
    await hourly();
    expect(webAddressStatus().refused).toBe("name not free");
    await answerSetupAsk({ op: "pick" });
    const signup = z
      .object({
        attestation: z.string(),
        challenge: z.string(),
        keyId: z.string(),
        name: z.string().regex(/^[a-z2-7]{10}$/),
      })
      .parse(relay.mock.calls.at(-1)?.[0]);
    expect(signup).toMatchObject(SAMPLE_PROOF);
  } finally {
    await restoreAddress(saved);
  }
});
