import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DAY, MIN, realTime } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import {
  clearLastFailureOnSuccess,
  markFailureCleared,
  readLastFailure,
  recordTerminalFailure,
} from "../updates/host-update-status";
import { admittedPort } from "./auth";
import type { Verify } from "./auth";
import { hostUpdateRoutes, watchServingConnector } from "./host-update-routes";

const verify: Verify = (token) =>
  Promise.resolve(
    token
      ? {
          clientId: token,
          scopes: ["life:read"],
          extra:
            token === "agent"
              ? { agent: "worker" }
              : token === "generic"
                ? {}
                : token === "desktop"
                  ? { macApp: true }
                  : { phone: true },
        }
      : { refusal: "invalid", why: "no token" }
  );
const fixture = () => {
  const dir = mkdtempSync(join(tmpdir(), "test-host-update-"));
  const at = realTime();
  const host = {
    dir,
    enabled: () => true,
    now: () => at,
    android: (): string | undefined => "1.3.0",
    pilot: (): string | undefined => "20261218.1422",
    paired: (id: string) => id === "phone" || id === "desktop",
  };
  const app = admittedPort(hostUpdateRoutes(host), verify);
  const status = {
    at,
    platform: "windows",
    current: "1.2.3",
    target: "1.3.0",
    notes: "Faster startup",
    phase: "available",
    offerId: crypto.randomUUID(),
  };
  const publish = (fields: object) =>
    writeJson(join(dir, "status.json"), { ...status, ...fields });
  publish({});
  const request = async (token: string, body?: unknown) =>
    await app.request("/host-update", {
      method: body !== undefined ? "POST" : "GET",
      headers: {
        authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const decision = { action: "update", offerId: status.offerId };
  return {
    dir,
    app,
    request,
    host,
    status,
    publish,
    decision,
    [Symbol.dispose]() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
};

test("a host offer is private to the still-paired phone, including after opt-out", async () => {
  using f = fixture();
  for (const token of ["", "generic", "agent", "revoked"]) {
    for (const body of [undefined, f.decision]) {
      const res = await f.request(token, body);
      expect(res.status).toBe(token ? 403 : 401);
      expect(res.headers.has("Life-Protocol")).toBe(false);
    }
  }
  const res = await f.request("phone");
  expect(res.headers.get("Life-Protocol")).toBe("1-1");
  expect(res.headers.get("Life-Pilot-Build")).toBe("20261218.1422");
  expect(res.headers.get("cache-control")).toBe("no-store");
  const { at, ...publicOffer } = f.status;
  expect(await res.json()).toEqual(publicOffer);
  f.host.enabled = () => false;
  f.host.pilot = () => {
    throw new Error("disabled");
  };
  expect((await f.request("phone", f.decision)).status).toBe(403);
  const local = await f.request("phone");
  expect(local.status).toBe(204);
  expect(local.headers.get("Life-Protocol")).toBe("1-1");
  expect(local.headers.has("Life-Pilot-Build")).toBe(false);
  expect(await local.text()).toBe("");
  const revoked = await f.request("revoked");
  expect(revoked.status).toBe(403);
  expect(revoked.headers.has("Life-Protocol")).toBe(false);
  expect(readdirSync(f.dir)).toEqual(["status.json"]);
});

test("no command for a stale, oversized, malformed or desktop-only publication", async () => {
  using f = fixture();
  for (const fields of [
    { at: f.status.at - MIN },
    { at: f.status.at + 1 },
    { phase: "desktop", offerId: undefined },
    { target: f.status.current },
    { notes: "x".repeat(2001) },
    { notes: "x".repeat(17_000) },
    { path: "/tmp/other" },
    { offerId: crypto.randomUUID() },
  ]) {
    f.publish(fields);
    expect((await f.request("phone", f.decision)).status).toBe(409);
  }
  f.publish({});
  for (const fields of [
    { offerId: "../x" },
    { action: "replace" },
    { url: "https://example.invalid" },
    { target: "2.0.0" },
    { at: 1 },
  ]) {
    expect(
      (await f.request("phone", { ...f.decision, ...fields })).status
    ).toBe(400);
  }
  expect(
    (await f.request("phone", { action: "x".repeat(10_000) })).status
  ).toBe(413);
  expect(readdirSync(f.dir)).toEqual(["status.json"]);
});

test("competing taps publish exactly one decision and a receipt never asserts installation", async () => {
  using f = fixture();
  const choices = [f.decision, { ...f.decision, action: "later" }];
  const responses = await Promise.all(
    choices.map((choice) => f.request("phone", choice))
  );
  const codes = responses.map((r) => r.status);
  expect([...codes].toSorted((a, b) => a - b)).toEqual([202, 409]);
  const file = join(f.dir, `decision-${f.status.offerId}.json`);
  expect(readJson(file)).toEqual({
    ...choices[codes.indexOf(202)],
    at: f.status.at,
  });
  expect((await f.request("phone", f.decision)).status).toBe(409);
  expect(readJson(join(f.dir, "status.json"))).toEqual(f.status);
});

test("recovery gets fresh process evidence only through a serving connector", async () => {
  using f = fixture();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: f.app.fetch,
  });
  if (server.port === undefined) {
    throw new Error("missing server port");
  }
  const idle = watchServingConnector(server.port, f.dir);
  clearInterval(idle);
  await Bun.sleep(20);
  expect(readJson(join(f.dir, "serving.json"))).toBeUndefined();
  writeJson(join(f.dir, "transaction.json"), { phase: "validating" });
  const timer = watchServingConnector(server.port, f.dir);
  try {
    const at = join(f.dir, "serving.json");
    let serving = readJson<{ pid: number; at: number }>(at);
    for (let i = 0; i < 100 && serving === undefined; i++) {
      await Bun.sleep(10);
      serving = readJson<{ pid: number; at: number }>(at);
    }
    expect(serving?.pid).toBe(process.pid);
    expect(typeof serving?.at).toBe("number");
  } finally {
    clearInterval(timer);
    await server.stop(true);
  }
});

test("the paired phone learns version support even without a desktop offer or pilot build", async () => {
  using f = fixture();
  f.publish({ at: f.status.at - MIN });
  const reply = await f.request("phone");
  expect(reply.status).toBe(204);
  expect(reply.headers.get("Life-Protocol")).toBe("1-1");
  expect(reply.headers.get("Life-Pilot-Build")).toBe("20261218.1422");
  for (const absent of [undefined, ""]) {
    f.host.pilot = () => absent;
    const noPilot = await f.request("phone");
    expect(noPilot.status).toBe(204);
    expect(noPilot.headers.get("Life-Protocol")).toBe("1-1");
    expect(noPilot.headers.has("Life-Pilot-Build")).toBe(false);
  }
});

test("each phone learns its own newest version, and nothing is looked up for the other", async () => {
  using f = fixture();
  const unasked = () => {
    throw new Error("not this phone's");
  };
  const ask = async () =>
    await f.app.request("/host-update?phone=android", {
      headers: { authorization: "Bearer phone" },
    });
  f.host.pilot = unasked;
  const android = await ask();
  expect(android.status).toBe(200);
  expect(android.headers.get("Life-Android-Version")).toBe("1.3.0");
  expect(android.headers.has("Life-Pilot-Build")).toBe(false);
  f.host.android = () => undefined;
  expect((await ask()).headers.has("Life-Android-Version")).toBe(false);
  f.host.enabled = () => false;
  f.host.android = unasked;
  expect((await ask()).status).toBe(204);
});

test("capability-gated check, retry, and offer-bound skip enforce host capabilities and opaque IDs", async () => {
  using f = fixture();
  // Without advertised capabilities, check and skip are refused (409).
  expect((await f.request("phone", { action: "check" })).status).toBe(409);
  expect(
    (await f.request("phone", { action: "skip", offerId: f.status.offerId }))
      .status
  ).toBe(409);

  // Advertise capabilities + additive protocol/progress refinements.
  f.publish({
    capabilities: ["check", "retry", "skip"],
    lastCheckedAt: f.status.at - 1000,
  });
  const get = await f.request("phone");
  expect(get.status).toBe(200);
  expect(await get.json()).toMatchObject({
    capabilities: ["check", "retry", "skip"],
  });

  // Check queues check.json cleanly.
  expect((await f.request("phone", { action: "check" })).status).toBe(202);
  expect(readJson(join(f.dir, "check.json"))).toBe(f.status.at);

  // Offer-bound skip succeeds once, then conflicts on replay.
  expect(
    (await f.request("phone", { action: "skip", offerId: f.status.offerId }))
      .status
  ).toBe(202);
  expect(
    (await f.request("phone", { action: "skip", offerId: f.status.offerId }))
      .status
  ).toBe(409);

  // Recovery retry binds strictly to host-issued recoveryOfferId on recoverable failure phases.
  const recoveryOfferId = crypto.randomUUID();
  f.publish({
    capabilities: ["check", "retry", "skip"],
    dataState: "restored",
    offerId: undefined,
    phase: "rolledBack",
    recoveryOfferId,
  });
  expect(
    (await f.request("phone", { action: "retry", recoveryOfferId })).status
  ).toBe(202);
  expect(readJson(join(f.dir, `decision-${recoveryOfferId}.json`))).toEqual({
    action: "retry",
    at: f.status.at,
    recoveryOfferId,
  });
  // Phone-supplied target or mismatched recoveryOfferId is rejected (400 / 409).
  expect(
    (
      await f.request("phone", {
        action: "skip",
        recoveryOfferId,
        target: "9.9.9",
      })
    ).status
  ).toBe(400);
});

test("live migration.json stage and step progress override coarse publisher stage during checking", async () => {
  const root = mkdtempSync(join(tmpdir(), "test-host-update-overlay-"));
  const dir = join(root, "host-update");
  try {
    const at = realTime();
    const attemptId = crypto.randomUUID();
    const app = admittedPort(
      hostUpdateRoutes({
        dir,
        enabled: () => true,
        now: () => at,
        android: () => undefined,
        pilot: () => undefined,
        paired: (id) => id === "phone" || id === "desktop",
      }),
      verify
    );
    writeJson(join(dir, "status.json"), {
      at,
      current: "1.2.3",
      phase: "checking",
      platform: "mac",
      progress: { completed: 0, total: 1, unit: "steps" },
      stage: "preparing",
      stageAt: at - 5000,
      target: "1.3.0",
    });
    writeJson(join(dir, "transaction.json"), {
      id: attemptId,
      phase: "migrating",
      recoveryProtocol: 2,
      target: "1.3.0",
    });
    writeJson(join(dir, attemptId, "migration.json"), {
      at: at - 500,
      attempt: attemptId,
      requestWriteBoundary: true,
      stage: "migrating",
      step: 2,
      total: 4,
      version: "1.3.0",
    });
    const res = await app.request("/host-update", {
      headers: { authorization: "Bearer phone" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      attemptId,
      phase: "checking",
      progress: { completed: 2, total: 4, unit: "steps" },
      stage: "migrating",
      stageAt: at - 500,
    });

    // Even when status.json is >60s stale (or absent during long Mac admission), live migration.json keeps the phone informed!
    writeJson(join(dir, "status.json"), {
      at: at - 2 * MIN,
      current: "1.2.3",
      phase: "checking",
      platform: "mac",
      target: "1.3.0",
    });
    const staleStatusRes = await app.request("/host-update", {
      headers: { authorization: "Bearer phone" },
    });
    expect(staleStatusRes.status).toBe(200);
    expect(await staleStatusRes.json()).toMatchObject({
      attemptId,
      phase: "checking",
      progress: { completed: 2, total: 4, unit: "steps" },
      stage: "migrating",
      stageAt: at - 500,
      target: "1.3.0",
    });

    // When transaction.json enters repairNeeded with no fresh status.json, phone receives closed phase "manual" + stage "recovering".
    writeJson(join(dir, "transaction.json"), {
      id: attemptId,
      old: "1.2.3",
      phase: "repairNeeded",
      recoveryProtocol: 2,
      target: "1.3.0",
    });
    const repairRes = await app.request("/host-update", {
      headers: { authorization: "Bearer phone" },
    });
    expect(repairRes.status).toBe(200);
    expect(await repairRes.json()).toMatchObject({
      attemptId,
      current: "1.2.3",
      phase: "manual",
      stage: "recovering",
      target: "1.3.0",
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("exposes Life-Host-Moving header while parked even with updateChecks off, and clears once resumed", async () => {
  const root = mkdtempSync(join(tmpdir(), "test-host-update-moving-"));
  const dir = join(root, "host-update");
  try {
    let parkedAt: string | undefined = "2026-12-26T12:00:00.000Z";
    const app = admittedPort(
      hostUpdateRoutes({
        android: () => undefined,
        dir,
        enabled: () => false,
        now: () => realTime(),
        paired: (id) => id === "phone" || id === "desktop",
        parked: () =>
          parkedAt === undefined
            ? undefined
            : {
                hostId: "11111111-1111-4111-8111-111111111111",
                parkedAt,
                repository: "/tmp/restic",
                version: 1,
              },
        pilot: () => undefined,
      }),
      verify
    );

    const parkedRes = await app.request("/host-update", {
      headers: { authorization: "Bearer phone" },
    });
    expect(parkedRes.status).toBe(204);
    expect(parkedRes.headers.get("Life-Protocol")).toBe("1-1");
    expect(parkedRes.headers.get("Life-Host-Moving")).toBe(
      "2026-12-26T12:00:00.000Z"
    );

    parkedAt = undefined;
    const resumedRes = await app.request("/host-update", {
      headers: { authorization: "Bearer phone" },
    });
    expect(resumedRes.status).toBe(204);
    expect(resumedRes.headers.has("Life-Host-Moving")).toBe(false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("cancel decision is accepted only while waiting or downloading with matching attemptId and cancel capability", async () => {
  using f = fixture();
  const attemptId = crypto.randomUUID();
  const otherId = crypto.randomUUID();

  // Not valid while phase is "available".
  f.publish({
    attemptId,
    capabilities: ["check", "cancel"],
    phase: "available",
  });
  expect(
    (await f.request("phone", { action: "cancel", attemptId })).status
  ).toBe(409);

  // Not valid while "installing".
  f.publish({
    attemptId,
    capabilities: ["check", "cancel"],
    offerId: undefined,
    phase: "installing",
  });
  expect(
    (await f.request("phone", { action: "cancel", attemptId })).status
  ).toBe(409);

  // Not valid without "cancel" capability.
  f.publish({
    attemptId,
    capabilities: ["check"],
    offerId: undefined,
    phase: "waiting",
  });
  expect(
    (await f.request("phone", { action: "cancel", attemptId })).status
  ).toBe(409);

  // Not valid with mismatched attemptId or invalid body.
  f.publish({
    attemptId,
    capabilities: ["check", "cancel"],
    offerId: undefined,
    phase: "waiting",
    reason: "nightly",
    stageAt: f.status.at - 5000,
  });
  expect(
    (await f.request("phone", { action: "cancel", attemptId: otherId })).status
  ).toBe(409);
  expect(
    (await f.request("phone", { action: "cancel", attemptId: "not-a-uuid" }))
      .status
  ).toBe(400);

  // Valid while waiting: atomically writes decision-cancel-<attemptId>.json; replay returns 409.
  expect(
    (await f.request("phone", { action: "cancel", attemptId })).status
  ).toBe(202);
  expect(readJson(join(f.dir, `decision-cancel-${attemptId}.json`))).toEqual({
    action: "cancel",
    at: f.status.at,
    attemptId,
  });
  expect(
    (await f.request("phone", { action: "cancel", attemptId })).status
  ).toBe(409);

  // Also valid while downloading with a fresh attemptId.
  const dlAttemptId = crypto.randomUUID();
  f.publish({
    attemptId: dlAttemptId,
    capabilities: ["check", "cancel"],
    offerId: undefined,
    phase: "downloading",
  });
  expect(
    (await f.request("phone", { action: "cancel", attemptId: dlAttemptId }))
      .status
  ).toBe(202);
  expect(readJson(join(f.dir, `decision-cancel-${dlAttemptId}.json`))).toEqual({
    action: "cancel",
    at: f.status.at,
    attemptId: dlAttemptId,
  });
});

test("omits satellite for 1-Mac users and exposes quiet satellite summary when paired", async () => {
  const root = mkdtempSync(join(tmpdir(), "test-host-update-sat-"));
  const dir = join(root, "host-update");
  try {
    const now = realTime();
    mkdirSync(dir, { recursive: true });
    writeJson(join(dir, "status.json"), {
      at: now,
      capabilities: ["check"],
      current: "1.3.0",
      phase: "current",
      platform: "mac",
    });

    let sat:
      | {
          hostComputer?: { hasScreen?: boolean; shape: "laptop" | "mini" };
          name: string;
          shape?: "laptop" | "mini";
          state:
            | "asleep"
            | "awake"
            | "never_seen"
            | "offline"
            | "paused"
            | "updating";
          updateState?: "available" | "current" | "needsClick" | "updating";
          version?: string;
        }
      | undefined;
    const app = admittedPort(
      hostUpdateRoutes({
        android: () => undefined,
        dir,
        enabled: () => true,
        now: () => now,
        paired: (id) => id === "phone" || id === "desktop",
        parked: () => undefined,
        pilot: () => undefined,
        satellite: () => sat,
      }),
      verify
    );

    const singleMac = await app.request("/host-update", {
      headers: { authorization: "Bearer phone" },
    });
    expect(singleMac.status).toBe(200);
    expect(await singleMac.json()).not.toHaveProperty("satellite");

    sat = {
      hostComputer: { shape: "laptop" },
      name: "MacBook Pro",
      shape: "laptop",
      state: "awake",
      updateState: "current",
      version: "1.3.0",
    };
    const twoComputers = await app.request("/host-update", {
      headers: { authorization: "Bearer phone" },
    });
    expect(twoComputers.status).toBe(200);
    expect(await twoComputers.json()).toMatchObject({
      current: "1.3.0",
      satellite: {
        hostComputer: { shape: "laptop" },
        name: "MacBook Pro",
        shape: "laptop",
        state: "awake",
        updateState: "current",
        version: "1.3.0",
      },
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("pr1-case-15-and-16: durable lastFailure surfaces on non-terminal status, is idempotent, expires at 7d, and never resurrects after skip", async () => {
  using f = fixture();
  const attemptId = crypto.randomUUID();
  const t0 = f.status.at - 10_000;
  recordTerminalFailure(
    {
      at: t0,
      attemptId,
      dataState: "untouched",
      phase: "failed",
      reason: "download",
      target: "1.3.0",
    },
    f.dir
  );
  // Idempotent write: same attemptId never refreshes `at`.
  recordTerminalFailure(
    {
      at: t0 + 5_000,
      attemptId,
      dataState: "untouched",
      phase: "failed",
      reason: "download",
      target: "1.3.0",
    },
    f.dir
  );
  expect(readLastFailure(f.dir, f.status.at)?.at).toBe(t0);

  // Non-terminal live phase ("available") attaches additive lastFailure with zero action capabilities.
  const availRes = await f.request("phone");
  expect(availRes.status).toBe(200);
  const availBody: unknown = await availRes.json();
  expect(availBody).toMatchObject({
    lastFailure: {
      at: t0,
      attemptId,
      dataState: "untouched",
      phase: "failed",
      reason: "download",
      target: "1.3.0",
    },
  });
  expect(availBody).not.toHaveProperty("lastFailure.capabilities");

  // Terminal live phase ("failed") omits duplicate lastFailure.
  f.publish({
    attemptId,
    offerId: undefined,
    phase: "failed",
    reason: "download",
  });
  const failedRes = await f.request("phone");
  expect(failedRes.status).toBe(200);
  expect(await failedRes.json()).not.toHaveProperty("lastFailure");

  // Strict 7-day expiry from original `at`.
  expect(readLastFailure(f.dir, t0 + 7 * DAY - 1)).toBeDefined();
  expect(readLastFailure(f.dir, t0 + 7 * DAY)).toBeUndefined();

  // Explicit skip marks cleared: true and recordTerminalFailure for same attemptId cannot resurrect it.
  markFailureCleared(
    { at: t0, attemptId, phase: "failed", target: "1.3.0" },
    f.dir
  );
  recordTerminalFailure(
    { at: t0 + 60_000, attemptId, phase: "failed", target: "1.3.0" },
    f.dir
  );
  expect(readLastFailure(f.dir, f.status.at)).toBeUndefined();

  // A new attemptId replaces the cleared record cleanly, and updated deletes it.
  const attempt2 = crypto.randomUUID();
  recordTerminalFailure(
    {
      at: f.status.at,
      attemptId: attempt2,
      phase: "rolledBack",
      target: "1.3.1",
    },
    f.dir
  );
  expect(readLastFailure(f.dir, f.status.at)?.attemptId).toBe(attempt2);
  clearLastFailureOnSuccess(f.dir);
  expect(readLastFailure(f.dir, f.status.at)).toBeUndefined();
});

test("pr1-case-18: stale, terminal, or mismatched migration.json is rejected in both overlay and fallback", async () => {
  const root = mkdtempSync(join(tmpdir(), "test-host-update-mig-guard-"));
  const dir = join(root, "host-update");
  try {
    const at = realTime();
    const attemptA = crypto.randomUUID();
    const attemptB = crypto.randomUUID();
    const app = admittedPort(
      hostUpdateRoutes({
        android: () => undefined,
        dir,
        enabled: () => true,
        now: () => at,
        paired: (id) => id === "phone" || id === "desktop",
        pilot: () => undefined,
      }),
      verify
    );
    const get = () =>
      app.request("/host-update", {
        headers: { authorization: "Bearer phone" },
      });

    // 1. Live status.json for attemptA must NOT overlay migration.json belonging to attemptB.
    writeJson(join(dir, "status.json"), {
      at,
      attemptId: attemptA,
      current: "1.2.3",
      phase: "checking",
      platform: "mac",
      stage: "preparing",
      stageAt: at - 1000,
      target: "1.3.0",
    });
    writeJson(join(dir, "transaction.json"), {
      id: attemptB,
      phase: "migrating",
      recoveryProtocol: 2,
      target: "1.3.0",
    });
    writeJson(join(dir, attemptB, "migration.json"), {
      at: at - 500,
      attempt: attemptB,
      requestWriteBoundary: true,
      stage: "migrating",
      step: 3,
      total: 4,
      version: "1.3.0",
    });
    const mismatched: unknown = await (await get()).json();
    expect(mismatched).toMatchObject({ stage: "preparing" });
    expect(mismatched).not.toHaveProperty("progress");

    // 2. Stale migration.json (>= 2m) is rejected in overlay AND fallback.
    writeJson(join(dir, "transaction.json"), {
      id: attemptA,
      old: "1.2.3",
      phase: "migrating",
      recoveryProtocol: 2,
      target: "1.3.0",
    });
    writeJson(join(dir, attemptA, "migration.json"), {
      at: at - 2 * MIN,
      attempt: attemptA,
      requestWriteBoundary: true,
      stage: "migrating",
      step: 2,
      total: 4,
      version: "1.3.0",
    });
    const staleOverlay: unknown = await (await get()).json();
    expect(staleOverlay).toMatchObject({ stage: "preparing" });
    rmSync(join(dir, "status.json"));
    expect((await get()).status).toBe(204);

    // 3. Settled terminal transaction (updated/failed/rolledBack) is rejected in fallback even with fresh migration.json.
    for (const terminalPhase of ["updated", "failed", "rolledBack"]) {
      writeJson(join(dir, "transaction.json"), {
        id: attemptA,
        old: "1.2.3",
        phase: terminalPhase,
        recoveryProtocol: 2,
        target: "1.3.0",
      });
      writeJson(join(dir, attemptA, "migration.json"), {
        at: at - 1000,
        attempt: attemptA,
        requestWriteBoundary: true,
        stage: "migrating",
        step: 2,
        total: 4,
        version: "1.3.0",
      });
      expect((await get()).status).toBe(204);
    }

    // 4. Version mismatch inside migration.json is rejected in fallback.
    writeJson(join(dir, "transaction.json"), {
      id: attemptA,
      old: "1.2.3",
      phase: "migrating",
      recoveryProtocol: 2,
      target: "1.3.0",
    });
    writeJson(join(dir, attemptA, "migration.json"), {
      at: at - 1000,
      attempt: attemptA,
      requestWriteBoundary: true,
      stage: "migrating",
      step: 2,
      total: 4,
      version: "9.9.9",
    });
    expect((await get()).status).toBe(204);

    // 5. Realistic Swift UPPERCASE UUID in transaction.json, folder, and migration.json matches lowercase status.attemptId in BOTH overlay and fallback!
    const swiftUpperId = "DBDADA93-3223-408E-935F-1A9285DEDB4C";
    const lowerId = swiftUpperId.toLowerCase();
    writeJson(join(dir, "status.json"), {
      at,
      attemptId: lowerId,
      current: "1.3.0",
      phase: "checking",
      platform: "mac",
      stage: "preparing",
      stageAt: at - 1000,
      target: "1.4.0",
    });
    writeJson(join(dir, "transaction.json"), {
      id: swiftUpperId,
      old: "1.3.0",
      phase: "migrating",
      recoveryProtocol: 2,
      target: "1.4.0",
    });
    writeJson(join(dir, swiftUpperId, "migration.json"), {
      at: at - 500,
      attempt: swiftUpperId,
      requestWriteBoundary: true,
      stage: "migrating",
      step: 2,
      total: 5,
      version: "1.4.0",
    });
    const upperOverlay: unknown = await (await get()).json();
    expect(upperOverlay).toMatchObject({
      attemptId: lowerId,
      phase: "checking",
      progress: { completed: 2, total: 5, unit: "steps" },
      stage: "migrating",
      stageAt: at - 500,
    });
    // Fallback without status.json also projects canonical lowercase attemptId while reading UPPERCASE folder.
    rmSync(join(dir, "status.json"));
    const upperFallbackRes = await get();
    expect(upperFallbackRes.status).toBe(200);
    expect(await upperFallbackRes.json()).toMatchObject({
      attemptId: lowerId,
      phase: "checking",
      progress: { completed: 2, total: 5, unit: "steps" },
      stage: "migrating",
      stageAt: at - 500,
      target: "1.4.0",
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("pr1-chronological-and-mac-recovery-skip: older outcomes never erase newer failures, and authorized Mac recovery skip writes decision", async () => {
  using f = fixture();
  const olderAt = f.status.at - 60_000;
  const newerAt = f.status.at - 5_000;
  const olderId = crypto.randomUUID();
  const newerId = crypto.randomUUID();

  // Newer pre-arm failure B is recorded.
  recordTerminalFailure(
    {
      at: newerAt,
      attemptId: newerId,
      dataState: "untouched",
      phase: "failed",
      reason: "busy_timeout",
      target: "1.4.0",
    },
    f.dir
  );
  // Older `.updated` transaction A (at < newerAt) must NOT clear newer failure B.
  clearLastFailureOnSuccess(f.dir, olderAt);
  expect(readLastFailure(f.dir, f.status.at)?.attemptId).toBe(newerId);

  // Older `.failed` transaction A (at < newerAt) must NOT replace newer failure B.
  recordTerminalFailure(
    {
      at: olderAt,
      attemptId: olderId,
      dataState: "untouched",
      phase: "failed",
      reason: "download",
      target: "1.3.0",
    },
    f.dir
  );
  expect(readLastFailure(f.dir, f.status.at)?.attemptId).toBe(newerId);

  // Newer `.updated` transaction (at >= newerAt) clears B cleanly.
  clearLastFailureOnSuccess(f.dir, newerAt + 1_000);
  expect(readLastFailure(f.dir, f.status.at)).toBeUndefined();

  // Authorized POST /host-update recovery skip succeeds for Mac failed status advertising ["check", "retry", "skip"].
  const recoveryOfferId = crypto.randomUUID();
  f.publish({
    attemptId: newerId,
    capabilities: ["check", "retry", "skip"],
    dataState: "untouched",
    offerId: undefined,
    phase: "failed",
    platform: "mac",
    reason: "busy_timeout",
    recoveryOfferId,
    target: "1.4.0",
  });
  const res = await f.request("phone", {
    action: "skip",
    recoveryOfferId,
  });
  expect(res.status).toBe(202);
  expect(readJson(join(f.dir, `decision-${recoveryOfferId}.json`))).toEqual({
    action: "skip",
    at: f.status.at,
    recoveryOfferId,
  });
});

test("a Mac can accept a host offer without checking either phone build", async () => {
  using f = fixture();
  f.host.pilot = () => {
    throw new Error("unexpected phone lookup");
  };
  f.host.android = f.host.pilot;
  for (const query of ["", "?phone=android"]) {
    const reply = await f.app.request(`/host-update${query}`, {
      headers: { authorization: "Bearer desktop" },
    });
    expect(reply.status).toBe(200);
    expect(reply.headers.has("Life-Pilot-Build")).toBe(false);
    expect(reply.headers.has("Life-Android-Version")).toBe(false);
  }
  expect((await f.request("desktop", f.decision)).status).toBe(202);
});
