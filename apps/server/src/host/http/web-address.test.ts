import { describe, expect, it, setSystemTime, spyOn, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { Client } from "acme-client";
import { z } from "zod";

import * as clockModule from "../../core/clock";
import { parseJsonlLine } from "../../core/jsonl";
import { SECRET_DIRS, writePrivate } from "../../core/secret";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { SCOPE } from "../connector/oauth";
import { readWebAddressState } from "../connector/web-address-state";
import { readReachStep } from "../setup/shared-setup-facts";
import type { Verify } from "./auth";
import { admittedPort } from "./auth";
import { createStatusReads } from "./status-reads";
import { setupLines } from "./status-reads-paired";
import {
  answerSetupAsk,
  claimPendingTransfer,
  hourly,
  randomNameOf,
  startWebAddress,
  webAddressRoutes,
  webAddressStatus,
} from "./web-address";

test("the phone's proof route takes his phone's token only, never an agent's, a plain app's, or none", async () => {
  const verify: Verify = (token) => {
    if (token === "agent") {
      return Promise.resolve({
        clientId: "agent",
        extra: { agent: "agent_1" },
        scopes: [SCOPE],
      });
    }
    if (token === "plain") {
      return Promise.resolve({
        clientId: "plain",
        scopes: [SCOPE],
      });
    }
    if (token === "mac") {
      return Promise.resolve({
        clientId: "mac",
        extra: { macApp: true },
        scopes: [SCOPE],
      });
    }
    return Promise.resolve({ refusal: "invalid", why: "unauthorized" });
  };
  const app = admittedPort(webAddressRoutes(), verify);
  const ask = (authorization?: string) =>
    app.request("/web-address/proof", {
      headers:
        authorization !== undefined && authorization !== ""
          ? { authorization }
          : {},
      method: "POST",
    });
  expect((await ask()).status).toBe(401);
  expect((await ask("Bearer agent")).status).toBe(403);
  expect((await ask("Bearer plain")).status).toBe(403);
  const macRes = await ask("Bearer mac");
  expect(macRes.status).toBe(403);
  expect(await macRes.text()).toBe("a Mac app cannot prove a phone install");
});

const local = createStatusReads(() => Promise.resolve(null), { port: 46_201 });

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
  const onUnhandled = (e: unknown): void => {
    unhandled.push(e);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    // A check, with no Mac link started here: the ask fails after the caller left.
    const res = setupLines({ name: "k7p2m9x4qa", op: "check" });
    await res.body?.cancel();
    // The failed ask's line lands after the cancel; a turn of the event loop lets any rejection surface.
    for (const _turn of [1, 2, 3, 4, 5]) {
      await new Promise<void>((resolve) => {
        setImmediate(() => {
          resolve();
        });
      });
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

test("a valid phone proof immediately auto-provisions a random address with zero pick wait and stays idempotent", async () => {
  const verify: Verify = () =>
    Promise.resolve({
      clientId: "phone",
      extra: { phone: true },
      scopes: [SCOPE],
    });
  const mod = await import("./web-address");
  using relay = spyOn(mod, "askRelay").mockImplementation(async (req) => {
    if (req.op === "signup" && typeof req.name === "string") {
      return await Promise.resolve({
        address: `${req.name}.hostedbyme.app`,
        name: req.name,
      });
    }
    return await Promise.resolve({ error: "unexpected" });
  });
  using origin = spyOn(
    await import("../../core/settings"),
    "setSettings"
  ).mockImplementation(() => undefined);
  using cert = spyOn(Client.prototype, "auto").mockResolvedValue("test cert");
  using reachable = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response()
  );
  const app = admittedPort(webAddressRoutes(), verify);
  const saved = readWebAddressState();
  const send = () =>
    app.request("/web-address/proof", {
      body: JSON.stringify({ attestation: "a", challenge: "c", keyId: "k" }),
      headers: { authorization: "Bearer his" },
      method: "POST",
    });
  try {
    writePrivate(
      statePath,
      JSON.stringify({ accountUri: "https://example.invalid/account" })
    );
    const first = z
      .strictObject({ done: z.string() })
      .parse(await (await send()).json());
    expect(first.done).toMatch(/^https:\/\/[a-z2-7]{10}\.hostedbyme\.app$/);
    expect(readWebAddressState().isRandomPick).toBe(true);
    expect(readWebAddressState().isPicked).toBe(true);
    expect([
      relay.mock.calls.length,
      origin.mock.calls.length,
      cert.mock.calls.length,
      reachable.mock.calls.length,
    ]).toStrictEqual([1, 1, 1, 1]);
    // Resending proof once provisioned returns done immediately without calling the relay again.
    const second = z
      .strictObject({ done: z.string() })
      .parse(await (await send()).json());
    expect(second).toStrictEqual(first);
    expect(relay.mock.calls.length).toBe(1);
    // Calling pickName on an already-registered Mac is refused; Settings routes renames via `op: "change"`.
    await expect(
      answerSetupAsk({ name: "garden", op: "pick" })
    ).rejects.toThrow("already has");
    // Deterministic wire fixture for POST /web-address/proof once provisioned.
    writePrivate(
      statePath,
      JSON.stringify({
        accountUri: "https://example.invalid/account",
        isRandomPick: true,
        pick: "k7p2m9x4qa",
      })
    );
    const wireReply: unknown = await (await send()).json();
    expectWire("web_address_proof", wireReply);
    expect(wireReply).toEqual({ done: "https://k7p2m9x4qa.hostedbyme.app" });
  } finally {
    await restoreAddress(saved);
  }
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
  it("host-update-web-address-waits: writes and asks nothing before an update's write boundary", async () => {
    using fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response()
    );
    const saved = readWebAddressState();
    try {
      writePrivate(statePath, JSON.stringify({}));
      await hourly(() => true);
      expect(readFileSync(statePath, "utf-8")).toBe("{}");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      writePrivate(statePath, JSON.stringify(saved));
    }
  });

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
    using errSpy = spyOn(process.stderr, "write").mockImplementation(
      () => true
    );
    let timer: ReturnType<typeof startWebAddress> | undefined;
    try {
      writePrivate(statePath, "{ broken json");
      expect(
        readReachStep(new Date(), "https://garden.hostedbyme.app").state
      ).toBe("unknown");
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
    using errSpy = spyOn(process.stderr, "write").mockImplementation(
      () => true
    );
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
  using fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(() => Promise.resolve(new Response("[]")), {
      preconnect: globalThis.fetch.preconnect,
    })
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
    const origin = `https://${original}`;
    expect(readReachStep(new Date(), origin).state).toBe("unknown");
    writePrivate(certPath, makeCert([original, domain]));
    const expiry = new Date(webAddressStatus().expires ?? "");
    expect(readReachStep(new Date(expiry.getTime() - 1), origin).state).toBe(
      "done"
    );
    expect(readReachStep(expiry, origin).state).toBe("broken");
    expect(readReachStep(expiry, "https://tunnel.example")).toEqual({
      isTested: false,
      state: "done",
    });
    expect(readReachStep(expiry, "http://127.0.0.1").state).toBe("needed");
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

test("a cert with a missing TLS key is treated as uncovered so address replacement and renewal recreate the key", async () => {
  const original = "abcdef2345.hostedbyme.app";
  const address = "garden.hostedbyme.app";
  const saved = seedRefusalState({ address: original, pick: "abcdef2345" });
  const mod = await import("./web-address");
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
  using relay = spyOn(mod, "askRelay").mockResolvedValue({
    address,
    name: "garden",
  });
  using fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(() => Promise.resolve(new Response("[]")), {
      preconnect: globalThis.fetch.preconnect,
    })
  );
  using _settingsSpy = spyOn(
    await import("../../core/settings"),
    "setSettings"
  ).mockImplementation(() => undefined);
  using issue = spyOn(Client.prototype, "auto").mockImplementation(() =>
    Promise.resolve(makeCert([original, address]))
  );
  try {
    writePrivate(certPath, "stale cert without key");
    await rm(key, { force: true });
    expect(await answerSetupAsk({ name: "garden", op: "change" })).toEqual({
      done: `https://${address}`,
    });
    expect(issue).toHaveBeenCalledTimes(1);
    expect(relay).toHaveBeenCalledTimes(1);

    await rm(key, { force: true });
    await hourly();
    expect(issue).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls.length).toBeLessThanOrEqual(2);
  } finally {
    await restoreAddress(saved);
  }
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

test("an Android hardware attestation proof provisions an address and drops only the refused Android proof", async () => {
  const androidProof = {
    chain: ["leaf-b64", "intermediate-b64"],
    challenge: "android-challenge",
    kind: "android" as const,
  };
  const verify: Verify = () =>
    Promise.resolve({
      clientId: "phone",
      extra: { phone: true },
      scopes: [SCOPE],
    });
  const mod = await import("./web-address");
  const app = admittedPort(webAddressRoutes(), verify);
  const saved = readWebAddressState();
  try {
    // 1. A refused Android proof is dropped cleanly via isSameProof.
    writePrivate(statePath, JSON.stringify({ accountUri: ACCOUNT_URI }));
    using refuseRelay = spyOn(mod, "askRelay").mockResolvedValue({
      error: "attestation refused: challenge mismatch",
    });
    const refusedRes = await app.request("/web-address/proof", {
      body: JSON.stringify(androidProof),
      headers: { authorization: "Bearer his" },
      method: "POST",
    });
    expect(refusedRes.status).toBe(200);
    expect(await refusedRes.json()).toEqual({
      refused: "attestation refused: challenge mismatch",
    });
    expect(readWebAddressState().proof).toBeUndefined();
    expect(refuseRelay.mock.calls[0]?.[0]).toMatchObject({
      op: "signup",
      ...androidProof,
    });
    refuseRelay.mockRestore();

    // 2. A valid Android proof provisions a random address and clears the stored proof.
    writePrivate(statePath, JSON.stringify({ accountUri: ACCOUNT_URI }));
    using okRelay = spyOn(mod, "askRelay").mockImplementation(async (req) => {
      if (req.op === "signup" && typeof req.name === "string") {
        return await Promise.resolve({
          address: `${req.name}.hostedbyme.app`,
          name: req.name,
        });
      }
      return await Promise.resolve({ error: "unexpected" });
    });
    using _origin = spyOn(
      await import("../../core/settings"),
      "setSettings"
    ).mockImplementation(() => undefined);
    using _cert = spyOn(Client.prototype, "auto").mockResolvedValue(
      "test cert"
    );
    using _reachable = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response()
    );

    const okRes = await app.request("/web-address/proof", {
      body: JSON.stringify(androidProof),
      headers: { authorization: "Bearer his" },
      method: "POST",
    });
    expect(okRes.status).toBe(200);
    const body = z.strictObject({ done: z.string() }).parse(await okRes.json());
    expect(body.done).toMatch(/^https:\/\/[a-z2-7]{10}\.hostedbyme\.app$/);
    expect(readWebAddressState().proof).toBeUndefined();
    expect(okRelay.mock.calls[0]?.[0]).toMatchObject({
      op: "signup",
      ...androidProof,
    });
  } finally {
    await restoreAddress(saved);
  }
});

describe("claimPendingTransfer", () => {
  const sampleVoucher = (
    overrides: Partial<{
      epoch: number;
      fromMacId: string;
      name: string;
    }> = {}
  ) => ({
    epoch: overrides.epoch ?? 0,
    fromMacId: overrides.fromMacId ?? "a".repeat(64),
    issuedAt: Date.now(),
    name: overrides.name ?? "garden",
    nonce: "0123456789abcdef0123456789abcdef",
    signature: "AAAA",
  });

  test("two-hop move persists incremented transferEpoch so Move 2 signs the live relay epoch", async () => {
    const saved = readWebAddressState();
    using _origin = spyOn(
      await import("../../core/settings"),
      "setSettings"
    ).mockImplementation(() => undefined);
    using _cert = spyOn(Client.prototype, "auto").mockResolvedValue(
      "test cert"
    );
    let relayEpoch = 0;
    let relayOwner = "a".repeat(64);
    const macB = "b".repeat(64);
    const macC = "c".repeat(64);
    const statefulRelay =
      (callerMacId: string) =>
      (req: {
        epoch?: number;
        fromMacId?: string;
        name?: string;
        op: string;
      }) => {
        if (req.op !== "transfer") {
          return Promise.resolve({ error: "unexpected" });
        }
        if (req.fromMacId !== relayOwner) {
          return Promise.resolve({ error: "no transferable address" });
        }
        if (req.epoch !== relayEpoch) {
          return Promise.resolve({ error: "transfer cancelled or superseded" });
        }
        relayEpoch += 1;
        relayOwner = callerMacId;
        return Promise.resolve({
          address: `${req.name}.hostedbyme.app`,
          epoch: relayEpoch,
          name: req.name ?? "garden",
        });
      };

    try {
      // Hop 1: Mac A -> Mac B (epoch 0 -> 1)
      writePrivate(
        statePath,
        JSON.stringify({
          accountUri: ACCOUNT_URI,
          pendingTransfer: sampleVoucher({
            epoch: 0,
            fromMacId: "a".repeat(64),
          }),
        })
      );
      expect(await claimPendingTransfer(statefulRelay(macB))).toEqual({
        address: "garden.hostedbyme.app",
      });
      const afterHop1 = readWebAddressState();
      expect(afterHop1.address).toBe("garden.hostedbyme.app");
      expect(afterHop1.transferEpoch).toBe(1);
      expect(afterHop1.pendingTransfer).toBeUndefined();

      // Hop 2: Mac B -> Mac C signs the persisted transferEpoch (1 -> 2)
      writePrivate(
        statePath,
        JSON.stringify({
          accountUri: ACCOUNT_URI,
          pendingTransfer: sampleVoucher({
            epoch: afterHop1.transferEpoch,
            fromMacId: macB,
          }),
        })
      );
      expect(await claimPendingTransfer(statefulRelay(macC))).toEqual({
        address: "garden.hostedbyme.app",
      });
      const afterHop2 = readWebAddressState();
      expect(afterHop2.transferEpoch).toBe(2);
      expect(relayOwner).toBe(macC);
    } finally {
      await restoreAddress(saved);
    }
  });

  test("move-back reclaims relay address even when state.address is already set", async () => {
    const saved = readWebAddressState();
    using _origin = spyOn(
      await import("../../core/settings"),
      "setSettings"
    ).mockImplementation(() => undefined);
    using _cert = spyOn(Client.prototype, "auto").mockResolvedValue(
      "test cert"
    );
    try {
      writePrivate(
        statePath,
        JSON.stringify({
          accountUri: ACCOUNT_URI,
          address: "garden.hostedbyme.app",
          pendingTransfer: sampleVoucher({
            epoch: 1,
            fromMacId: "b".repeat(64),
          }),
          transferEpoch: 0,
        })
      );
      const seen: unknown[] = [];
      const res = await claimPendingTransfer((req) => {
        seen.push(req);
        return Promise.resolve({
          address: "garden.hostedbyme.app",
          name: "garden",
        });
      });
      expect(res).toEqual({ address: "garden.hostedbyme.app" });
      expect(seen).toHaveLength(1);
      const after = readWebAddressState();
      expect(after.pendingTransfer).toBeUndefined();
      // Falls back to voucher.epoch + 1 when relay omits epoch.
      expect(after.transferEpoch).toBe(2);
    } finally {
      await restoreAddress(saved);
    }
  });

  test("malformed request from relay records refused and clears pendingTransfer", async () => {
    const saved = readWebAddressState();
    try {
      writePrivate(
        statePath,
        JSON.stringify({
          accountUri: ACCOUNT_URI,
          pendingTransfer: sampleVoucher(),
        })
      );
      expect(
        await claimPendingTransfer(() =>
          Promise.resolve({ error: "malformed request" })
        )
      ).toEqual({ refused: "malformed request" });
      const after = readWebAddressState();
      expect(after.pendingTransfer).toBeUndefined();
      expect(after.refused).toBe("malformed request");
    } finally {
      await restoreAddress(saved);
    }
  });

  test("definitive relay error records refused and clears pendingTransfer", async () => {
    const saved = readWebAddressState();
    try {
      writePrivate(
        statePath,
        JSON.stringify({
          accountUri: ACCOUNT_URI,
          pendingTransfer: sampleVoucher(),
        })
      );
      expect(
        await claimPendingTransfer(() =>
          Promise.resolve({ error: "transfer cancelled or superseded" })
        )
      ).toEqual({ refused: "transfer cancelled or superseded" });
      const after = readWebAddressState();
      expect(after.pendingTransfer).toBeUndefined();
      expect(after.refused).toBe("transfer cancelled or superseded");
    } finally {
      await restoreAddress(saved);
    }
  });

  test("failed certificate transparency check retries on the next hourly call and waits a day once it succeeds", async () => {
    const saved = seedRefusalState({
      address: "retrytest1.hostedbyme.app",
      pick: "retrytest1",
    });
    const key = join(dir, "tls.key");
    const cert = Bun.spawnSync(
      [
        "openssl",
        "req",
        "-new",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-keyout",
        key,
        "-days",
        "90",
        "-subj",
        "/CN=retrytest1.hostedbyme.app",
        "-addext",
        "subjectAltName=DNS:retrytest1.hostedbyme.app",
      ],
      { stderr: "pipe" }
    );
    writePrivate(certPath, cert.stdout.toString());
    let calls = 0;
    using fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        () => {
          calls += 1;
          if (calls === 1) {
            return Promise.reject(new Error("certspotter down"));
          }
          return Promise.resolve(new Response("[]"));
        },
        { preconnect: globalThis.fetch.preconnect }
      )
    );
    const base = Date.now() + 2 * 86_400_000;
    setSystemTime(new Date(base));
    try {
      await expect(hourly()).rejects.toThrow("certspotter down");
      expect(calls).toBe(1);
      // 1 hour later: retries because the first check failed.
      setSystemTime(new Date(base + 3_600_000));
      await hourly();
      expect(calls).toBe(2);
      // 1 hour after success: skipped until 24 h pass.
      setSystemTime(new Date(base + 2 * 3_600_000));
      await hourly();
      expect(calls).toBe(2);
      // 24 hours after success: runs again.
      setSystemTime(new Date(base + 25 * 3_600_000));
      await hourly();
      expect(calls).toBe(3);
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    } finally {
      setSystemTime();
      await restoreAddress(saved);
    }
  });
});
