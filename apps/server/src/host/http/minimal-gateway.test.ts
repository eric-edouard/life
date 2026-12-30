import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";
import { importJWK, SignJWT } from "jose";
import { z } from "zod";

import { LIFE_STATE_DIR } from "../../core/paths";
import { connector } from "../connector/connector-http";
import {
  createIssuer,
  createIssuerState,
  pair,
  provePairing,
  SCOPE,
} from "../connector/oauth";
import { readOAuthState } from "../connector/oauth-store";
import { bootGateway } from "../gateway";
import { hasGatewayStartFailed } from "../health/gateway-start";
import {
  isUpdateChecksAllowed,
  readUpdateChecksPermission,
  writeConnectorOriginPolicy,
  writeUpdateChecksPolicy,
} from "../health/update-checks-policy";
import { appAnswer } from "../status/app-answer";
import { requestHostUpdate } from "../updates/host-update-status";
import {
  readMigrationProgress,
  requestWriteBoundary,
  startMigrationHeartbeat,
  writeMigrationProgress,
} from "../updates/recovery-handshake";
import { checkForUpdate } from "../windows/update";
import {
  connectorOriginSafe,
  createPromotableGateway,
  minimalGatewayRoutes,
} from "./minimal-gateway";
import { publicPortRoutes, serve } from "./server";
import { createStatusReads } from "./status-reads";

const dirs: string[] = [];
const mk = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-min-gw-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

async function signPairedPhoneToken(
  origin: string,
  clientId = "phone-test-client"
): Promise<string> {
  const issuer = createIssuer(origin, `${origin}/mcp`);
  await issuer.app.request("/auth/jwks");
  const oauth = readOAuthState();
  const rawKey = z
    .looseObject({
      crv: z.string(),
      d: z.string(),
      kid: z.string().optional(),
      kty: z.string(),
      x: z.string(),
    })
    .parse(oauth.key);
  const key = await importJWK(rawKey, "EdDSA");
  return await new SignJWT({
    client_id: clientId,
    phone: true,
    scope: SCOPE,
  })
    .setProtectedHeader({
      alg: "EdDSA",
      ...(rawKey.kid === undefined ? {} : { kid: rawKey.kid }),
    })
    .setIssuer(issuer.issuer)
    .setSubject(issuer.owner)
    .setAudience(`${origin}/mcp`)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(key);
}

describe("update-checks fail-closed permission policy", () => {
  test("fresh install defaults enabled, explicit opt-out disables, and corrupt settings without mirror fails closed as unknown", () => {
    const dir = mk();
    expect(readUpdateChecksPermission(dir)).toBe("enabled");
    expect(isUpdateChecksAllowed(dir)).toBe(true);

    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({ updateChecks: false })
    );
    expect(readUpdateChecksPermission(dir)).toBe("disabled");
    expect(isUpdateChecksAllowed(dir)).toBe(false);

    const corruptDir = mk();
    writeFileSync(join(corruptDir, "settings.json"), "{ not valid json");
    expect(readUpdateChecksPermission(corruptDir)).toBe("unknown");
    expect(isUpdateChecksAllowed(corruptDir)).toBe(false);

    writeUpdateChecksPolicy(false, corruptDir, 1000);
    expect(readUpdateChecksPermission(corruptDir)).toBe("disabled");
    expect(isUpdateChecksAllowed(corruptDir)).toBe(false);

    writeUpdateChecksPolicy(true, corruptDir, 2000);
    expect(readUpdateChecksPermission(corruptDir)).toBe("enabled");
    expect(isUpdateChecksAllowed(corruptDir)).toBe(true);
  });

  test("disabled opt-out mirror with missing settings.json disables /host-update, checkForUpdate, appAnswer, and requestHostUpdate consistently", async () => {
    const settingsPath = join(LIFE_STATE_DIR, "settings.json");
    const policyPath = join(
      LIFE_STATE_DIR,
      "host-update",
      "update-checks-policy.json"
    );
    const prevSettings = await Bun.file(settingsPath)
      .text()
      .catch(() => undefined);
    const prevPolicy = await Bun.file(policyPath)
      .text()
      .catch(() => undefined);
    try {
      rmSync(settingsPath, { force: true });
      writeUpdateChecksPolicy(false, LIFE_STATE_DIR, Date.now());
      expect(isUpdateChecksAllowed(LIFE_STATE_DIR)).toBe(false);
      expect(appAnswer().updateChecks).toBe(false);
      let feedRead = false;
      const checked = await checkForUpdate({
        read: () => {
          feedRead = true;
          return Promise.resolve([]);
        },
        root: "/fake/velopack",
        source: "/fake/feed",
      });
      expect(checked).toBeUndefined();
      expect(feedRead).toBe(false);
      expect(requestHostUpdate()).toEqual({
        error: "Update checks are turned off on this computer.",
      });
    } finally {
      if (prevSettings === undefined) {
        rmSync(settingsPath, { force: true });
      } else {
        writeFileSync(settingsPath, prevSettings);
      }
      if (prevPolicy === undefined) {
        rmSync(policyPath, { force: true });
      } else {
        writeFileSync(policyPath, prevPolicy);
      }
    }
  });
});

describe("continuous minimal gateway & production serve() promotion", () => {
  test("preserves mirrored external connector origin when settings.json is corrupt so already-issued remote phone tokens still authenticate", async () => {
    const dir = mk();
    const externalOrigin = "https://life.example.test";
    writeConnectorOriginPolicy(
      { off: false, origin: externalOrigin },
      dir,
      1000
    );
    writeUpdateChecksPolicy(true, dir, 1000);
    // Corrupt settings.json (simulating a failed migration) — MUST NOT fall back to loopback!
    writeFileSync(join(dir, "settings.json"), "{broken-json");
    expect(connectorOriginSafe(dir, 46_200)).toBe(externalOrigin);

    const hostUpdateDir = join(dir, "host-update");
    mkdirSync(hostUpdateDir, { recursive: true });
    writeFileSync(
      join(hostUpdateDir, "status.json"),
      JSON.stringify({
        at: Date.now(),
        current: "0.14.0",
        phase: "checking",
        platform: "mac",
        target: "0.15.0",
      })
    );

    const externalToken = await signPairedPhoneToken(externalOrigin);
    // Notice: NO `origin` override passed! minimalGatewayRoutes resolves the mirrored external origin itself.
    const app = minimalGatewayRoutes({
      hostUpdateDir,
      isPaired: (id) => id === "phone-test-client",
      stateDir: dir,
    });
    const res = await app.request("/host-update", {
      headers: { authorization: `Bearer ${externalToken}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Life-Protocol")).toBe("1-1");
    expect(await res.json()).toMatchObject({
      phase: "checking",
      target: "0.15.0",
    });

    // When the mirror explicitly records connector off, corrupt settings stay off.
    writeConnectorOriginPolicy({ off: true }, dir, 2000);
    expect(connectorOriginSafe(dir, 46_200)).toBeUndefined();
  });

  test("production serve() serves authenticated /host-update during migration, stays alive on failure, and promotes atomically on success with zero port drop", async () => {
    const dir = mk();
    const hostUpdateDir = join(dir, "host-update");
    mkdirSync(hostUpdateDir, { recursive: true });
    writeUpdateChecksPolicy(true, dir, Date.now());
    writeFileSync(
      join(hostUpdateDir, "status.json"),
      JSON.stringify({
        at: Date.now(),
        current: "0.14.0",
        phase: "checking",
        platform: "mac",
        target: "0.15.0",
      })
    );
    const externalOrigin = "https://life.example.test";
    writeConnectorOriginPolicy(
      { off: false, origin: externalOrigin },
      dir,
      Date.now()
    );
    writeFileSync(join(dir, "settings.json"), "{unmigrated-or-corrupt");
    const token = await signPairedPhoneToken(externalOrigin);

    // 1. Live admission -> authenticated /host-update reachable BEFORE promotion -> atomic promotion -> /mcp reachable on same port.
    let releaseAdmission!: () => void;
    const admissionGate = new Promise<void>((resolve) => {
      releaseAdmission = resolve;
    });
    const served = serve({
      beforePromote: () => admissionGate,
      buildFullRoutes: () =>
        new Hono().get("/mcp", () => new Response("promoted-mcp")),
      localPort: 0,
      minimalOptions: {
        hostUpdateDir,
        isPaired: (id) => id === "phone-test-client",
      },
      publicPort: 0,
      startBackground: false,
      stateDir: dir,
    });
    expect(served?.publicPort).toBeDefined();
    try {
      const base = `http://127.0.0.1:${served?.publicPort}`;
      const duringMigration = await fetch(`${base}/host-update`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(duringMigration.status).toBe(200);
      expect(await duringMigration.json()).toMatchObject({
        phase: "checking",
        target: "0.15.0",
      });
      // /mcp is not mounted yet during migration (404 after auth, 401 unauth).
      expect(
        (
          await fetch(`${base}/mcp`, {
            headers: { authorization: `Bearer ${token}` },
          })
        ).status
      ).toBe(404);

      releaseAdmission();
      expect(await served?.promoted).toBe(true);
      const afterPromote = await fetch(`${base}/mcp`);
      expect(afterPromote.status).toBe(200);
      expect(await afterPromote.text()).toBe("promoted-mcp");
    } finally {
      served?.stop();
    }

    // 2. Real bootGateway() with corrupt settings / failed promotion stays alive in diagnostic mode and NEVER runs strict checks().
    let probeCalls = 0;
    const failed = await bootGateway(
      () => undefined,
      {
        beforePromote: () => Promise.reject(new Error("migration failed")),
        localPort: 0,
        minimalOptions: {
          hostUpdateDir,
          isPaired: (id) => id === "phone-test-client",
        },
        publicPort: 0,
        startBackground: false,
        stateDir: dir,
      },
      () => {
        probeCalls += 1;
        return Promise.reject(new Error("strict settings() must not run"));
      }
    );
    try {
      expect(await failed?.promoted).toBe(false);
      expect(probeCalls).toBe(0);
      const base = `http://127.0.0.1:${failed?.publicPort}`;
      const diag = await fetch(`${base}/host-update`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(diag.status).toBe(200);
      expect(await diag.json()).toMatchObject({ phase: "checking" });
    } finally {
      failed?.stop();
    }

    // 3. Even after successful promotion, a rejecting action probe is handled cleanly instead of crashing the gateway.
    let handledProbeCalls = 0;
    const promotedWithBadProbe = await bootGateway(
      () => undefined,
      {
        buildFullRoutes: () =>
          new Hono().get("/mcp", () => new Response("ok-after-probe-err")),
        localPort: 0,
        minimalOptions: {
          hostUpdateDir,
          isPaired: (id) => id === "phone-test-client",
        },
        publicPort: 0,
        startBackground: false,
        stateDir: dir,
      },
      () => {
        handledProbeCalls += 1;
        return Promise.reject(new Error("transient todo backend error"));
      }
    );
    try {
      expect(await promotedWithBadProbe?.promoted).toBe(true);
      expect(handledProbeCalls).toBe(1);
      const res = await fetch(
        `http://127.0.0.1:${promotedWithBadProbe?.publicPort}/mcp`
      );
      expect(res.status).toBe(200);
    } finally {
      promotedWithBadProbe?.stop();
    }
  });

  test("authenticated paired phone fails closed when settings.json is corrupt and updateChecks mirror is absent", async () => {
    const dir = mk();
    writeFileSync(join(dir, "settings.json"), "{corrupt-settings");
    const hostUpdateDir = join(dir, "host-update");
    mkdirSync(hostUpdateDir, { recursive: true });
    writeFileSync(
      join(hostUpdateDir, "status.json"),
      JSON.stringify({
        at: Date.now(),
        current: "0.14.0",
        offerId: "f57d44f6-5520-4556-b03b-b9f21cfe2b93",
        phase: "available",
        platform: "mac",
        target: "0.15.0",
      })
    );
    const origin = "http://127.0.0.1:46200";
    const phoneToken = await signPairedPhoneToken(origin);
    const app = minimalGatewayRoutes({
      hostUpdateDir,
      isPaired: (id) => id === "phone-test-client",
      origin,
      stateDir: dir,
    });
    const getUnknown = await app.request("/host-update", {
      headers: { authorization: `Bearer ${phoneToken}` },
    });
    expect(getUnknown.status).toBe(204);
    expect(getUnknown.headers.get("Life-Protocol")).toBe("1-1");
    const postUnknown = await app.request("/host-update", {
      body: JSON.stringify({
        action: "update",
        offerId: "f57d44f6-5520-4556-b03b-b9f21cfe2b93",
      }),
      headers: {
        authorization: `Bearer ${phoneToken}`,
        "content-type": "application/json",
      },
      method: "POST",
    });
    expect(postUnknown.status).toBe(403);
  });

  test("preserves pending OAuth registrations and auth codes across minimal-to-full serve() promotion and rejects unknown clients", async () => {
    const { origin, resource } = connector();
    const redirect = "http://localhost/callback";
    const postAuthorize = (
      url: string,
      clientId: string,
      challenge: string,
      pairing: string
    ) =>
      fetch(url, {
        body: new URLSearchParams({
          client_id: clientId,
          code_challenge: challenge,
          code_challenge_method: "S256",
          pairing,
          redirect_uri: redirect,
          resource,
          response_type: "code",
          state: "s1",
        }),
        method: "POST",
        redirect: "manual",
      });
    const exchangeCode = (
      url: string,
      clientId: string,
      code: string,
      verifier: string
    ) =>
      fetch(url, {
        body: new URLSearchParams({
          client_id: clientId,
          code,
          code_verifier: verifier,
          grant_type: "authorization_code",
          redirect_uri: redirect,
          resource,
        }),
        method: "POST",
      });

    let releaseAdmission!: () => void;
    const admissionGate = new Promise<void>((resolve) => {
      releaseAdmission = resolve;
    });
    const served = serve({
      beforePromote: () => admissionGate,
      localPort: 0,
      minimalOptions: { origin },
      publicPort: 0,
      startBackground: false,
      stateDir: LIFE_STATE_DIR,
    });
    expect(served?.publicPort).toBeDefined();
    try {
      const base = `http://127.0.0.1:${served?.publicPort}`;
      // Still in minimal mode: brand routes from publicPortRoutes() are not mounted yet.
      expect((await fetch(`${base}/docs/brand.md`)).status).toBe(404);

      // Client 1: register during minimal mode, authorize + exchange AFTER promotion (the exact Windows race).
      const reg1 = await fetch(`${base}/auth/oauth2/register`, {
        body: JSON.stringify({
          client_name: "Race client 1",
          redirect_uris: [redirect],
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(reg1.status).toBe(201);
      const { client_id: client1 } = z
        .object({ client_id: z.string().min(1) })
        .parse(await reg1.json());

      // Client 2: register AND authorize during minimal mode, exchange code AFTER promotion.
      const reg2 = await fetch(`${base}/auth/oauth2/register`, {
        body: JSON.stringify({
          client_name: "Race client 2",
          redirect_uris: [redirect],
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(reg2.status).toBe(201);
      const { client_id: client2 } = z
        .object({ client_id: z.string().min(1) })
        .parse(await reg2.json());
      const verifier2 = randomBytes(32).toString("base64url");
      const challenge2 = createHash("sha256")
        .update(verifier2)
        .digest("base64url");
      const auth2 = await postAuthorize(
        `${base}/auth/oauth2/authorize`,
        client2,
        challenge2,
        pair()
      );
      expect(auth2.status).toBe(302);
      const code2 =
        new URL(auth2.headers.get("location") ?? "").searchParams.get("code") ??
        "";
      expect(code2.length).toBeGreaterThan(0);

      // Promote atomically to real publicPortRoutes().
      releaseAdmission();
      expect(await served?.promoted).toBe(true);
      // Confirm full publicPortRoutes() are now live (/docs/brand.md returns 200, not minimal's 404).
      expect((await fetch(`${base}/docs/brand.md`)).status).toBe(200);

      // Client 1's pending registration survived promotion.
      const verifier1 = randomBytes(32).toString("base64url");
      const challenge1 = createHash("sha256")
        .update(verifier1)
        .digest("base64url");
      const auth1 = await postAuthorize(
        `${base}/auth/oauth2/authorize`,
        client1,
        challenge1,
        pair()
      );
      expect(auth1.status).toBe(302);
      const code1 =
        new URL(auth1.headers.get("location") ?? "").searchParams.get("code") ??
        "";
      const token1 = await exchangeCode(
        `${base}/auth/oauth2/token`,
        client1,
        code1,
        verifier1
      );
      expect(token1.status).toBe(200);
      const token1Body = z
        .object({
          access_token: z.string().min(1),
          refresh_token: z.string().min(1),
        })
        .parse(await token1.json());
      expect(token1Body.access_token.length).toBeGreaterThan(0);
      expect(token1Body.refresh_token.length).toBeGreaterThan(0);

      // Client 2's pre-promotion auth code survived promotion.
      const token2 = await exchangeCode(
        `${base}/auth/oauth2/token`,
        client2,
        code2,
        verifier2
      );
      expect(token2.status).toBe(200);
      const token2Body = z
        .object({
          access_token: z.string().min(1),
          refresh_token: z.string().min(1),
        })
        .parse(await token2.json());
      expect(token2Body.access_token.length).toBeGreaterThan(0);
      expect(token2Body.refresh_token.length).toBeGreaterThan(0);

      // Rejection path: unknown client_id still returns 400.
      const unknown = await postAuthorize(
        `${base}/auth/oauth2/authorize`,
        "unknown-client-id",
        challenge1,
        pair()
      );
      expect(unknown.status).toBe(400);
      expect(await unknown.text()).toBe("Unknown app or return address.");
    } finally {
      served?.stop();
    }

    // onPhonePaired still fires on promoted publicPortRoutes when exchanging a phone code issued in minimal mode.
    const issuerState = createIssuerState();
    const minApp = minimalGatewayRoutes({ issuerState, origin });
    let phonePairedCalls = 0;
    const fullApp = publicPortRoutes(
      undefined,
      () => {
        phonePairedCalls += 1;
      },
      issuerState
    );
    const phoneReg = await minApp.request(`${origin}/auth/oauth2/register`, {
      body: JSON.stringify({
        client_name: "Phone",
        redirect_uris: [redirect],
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    const { client_id: phoneClient } = z
      .object({ client_id: z.string().min(1) })
      .parse(await phoneReg.json());
    const phoneProof = "q".repeat(43);
    const phoneCode = pair(undefined, undefined, phoneProof);
    expect(
      provePairing(
        phoneCode,
        [createHash("sha256").update("promote-phone").digest("hex")],
        undefined,
        phoneProof
      )
    ).toBe(true);
    const phoneVerifier = randomBytes(32).toString("base64url");
    const phoneChallenge = createHash("sha256")
      .update(phoneVerifier)
      .digest("base64url");
    const phoneAuth = await minApp.request(`${origin}/auth/oauth2/authorize`, {
      body: new URLSearchParams({
        client_id: phoneClient,
        code_challenge: phoneChallenge,
        code_challenge_method: "S256",
        pairing: phoneCode,
        phoneProof,
        redirect_uri: redirect,
        resource,
        response_type: "code",
      }),
      method: "POST",
    });
    expect(phoneAuth.status).toBe(302);
    const authCode =
      new URL(phoneAuth.headers.get("location") ?? "").searchParams.get(
        "code"
      ) ?? "";
    expect(phonePairedCalls).toBe(0);
    const phoneToken = await fullApp.request(`${origin}/auth/oauth2/token`, {
      body: new URLSearchParams({
        client_id: phoneClient,
        code: authCode,
        code_verifier: phoneVerifier,
        grant_type: "authorization_code",
        redirect_uri: redirect,
        resource,
      }),
      method: "POST",
    });
    expect(phoneToken.status).toBe(200);
    expect(phonePairedCalls).toBe(1);
  });

  test("createPromotableGateway swaps handlers atomically and local /status/migration reports progress", async () => {
    const gw = createPromotableGateway(
      new Hono().get("/probe", () => new Response("before")),
      0
    );
    try {
      expect(
        await (await fetch(`http://127.0.0.1:${gw.port}/probe`)).text()
      ).toBe("before");
      gw.promote(new Hono().get("/probe", () => new Response("after")));
      expect(
        await (await fetch(`http://127.0.0.1:${gw.port}/probe`)).text()
      ).toBe("after");
    } finally {
      gw.stop();
    }

    const statusApp = createStatusReads(() => Promise.resolve(null), {
      port: 46_201,
    });
    const res = await statusApp.request(
      "http://127.0.0.1:46201/status/migration",
      {
        headers: { host: "127.0.0.1:46201" },
      }
    );
    expect(res.status).toBe(200);
  });
});

describe("recovery write-boundary handshake & heartbeat", () => {
  test("requests write-boundary ack for active protocol v2 transaction, waits for watcher ack, and keeps heartbeat fresh", async () => {
    const dir = mk();
    const attemptId = crypto.randomUUID();
    const hostUpdateDir = join(dir, "host-update");
    mkdirSync(join(hostUpdateDir, attemptId), { recursive: true });
    writeFileSync(
      join(hostUpdateDir, "transaction.json"),
      JSON.stringify({
        id: attemptId,
        old: "0.14.0",
        phase: "preflight",
        recoveryProtocol: 2,
        target: "0.15.0",
      })
    );

    // Simulate watcher acknowledging shortly after migration.json requests the write boundary.
    setTimeout(() => {
      writeFileSync(
        join(hostUpdateDir, attemptId, "write-boundary.ack"),
        JSON.stringify(attemptId)
      );
    }, 30);

    const ack = await requestWriteBoundary({
      pollMs: 10,
      stateDir: dir,
      step: 1,
      timeoutMs: 2000,
      total: 3,
      version: "0.15.0",
    });
    expect(ack).toEqual({
      acknowledged: true,
      attemptId,
      coordinated: true,
    });
    const read = readMigrationProgress(dir);
    expect(read.active?.id).toBe(attemptId);
    expect(read.progress?.requestWriteBoundary).toBe(true);
    expect(read.progress?.stage).toBe("migrating");

    // Heartbeat updates step and timestamp in place.
    let fakeNow = 5_000_000;
    const beat = startMigrationHeartbeat(
      {
        attempt: attemptId,
        requestWriteBoundary: true,
        stage: "migrating",
        step: 1,
        total: 3,
        version: "0.15.0",
      },
      { intervalMs: 60_000, now: () => fakeNow, stateDir: dir }
    );
    try {
      fakeNow += 5000;
      beat.update({ stage: "verifying", step: 3 });
      const latest = readMigrationProgress(dir);
      expect(latest.progress?.stage).toBe("verifying");
      expect(latest.progress?.step).toBe(3);
      expect(latest.progress?.at).toBe(5_005_000);
    } finally {
      beat.stop();
    }

    // Without watcher acknowledgement, requestWriteBoundary refuses rather than proceeding unsafely.
    const unackedDir = mk();
    mkdirSync(join(unackedDir, "host-update", attemptId), { recursive: true });
    writeFileSync(
      join(unackedDir, "host-update", "transaction.json"),
      JSON.stringify({
        id: attemptId,
        old: "0.14.0",
        phase: "preflight",
        recoveryProtocol: 2,
        target: "0.15.0",
      })
    );
    await expect(
      requestWriteBoundary({
        pollMs: 10,
        stateDir: unackedDir,
        timeoutMs: 50,
        version: "0.15.0",
      })
    ).rejects.toThrow("write boundary");

    // Direct writeMigrationProgress round-trip works for diagnostic reporting too.
    writeMigrationProgress(
      {
        at: 9_000_000,
        attempt: attemptId,
        error: "step failed",
        requestWriteBoundary: true,
        stage: "failed",
        version: "0.15.0",
      },
      unackedDir
    );
    expect(readMigrationProgress(unackedDir).progress?.error).toBe(
      "step failed"
    );
  });
});

test("half-started-shown: refused full routes are flagged until a retry promotes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-half-start-"));
  let isRefused = true;
  const served = serve({
    buildFullRoutes: () => {
      if (isRefused) {
        throw new Error("no admission row for GET /x");
      }
      return new Hono();
    },
    localPort: 0,
    publicPort: 0,
    retryPromotionMs: 0,
    startBackground: false,
    stateDir: dir,
  });
  try {
    expect(await served?.promoted).toBe(false);
    expect(hasGatewayStartFailed()).toBe(true);
    isRefused = false;
    expect(await served?.retryPromotion()).toBe(true);
    expect(hasGatewayStartFailed()).toBe(false);
  } finally {
    served?.stop();
    rmSync(dir, { force: true, recursive: true });
  }
});
