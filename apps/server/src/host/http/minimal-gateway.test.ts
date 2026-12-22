import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";
import { importJWK, SignJWT } from "jose";
import { z } from "zod";

import { readOAuthState } from "../connector/oauth-store";
import {
  isUpdateChecksAllowed,
  readUpdateChecksPermission,
  writeUpdateChecksPolicy,
} from "../status/update-checks-policy";
import { SCOPE } from "./auth";
import {
  connectorOriginSafe,
  createPromotableGateway,
  minimalGatewayRoutes,
} from "./minimal-gateway";
import { createIssuer } from "./oauth";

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

describe("update-checks fail-closed permission policy", () => {
  test("fresh install defaults enabled, explicit opt-out disables, and corrupt settings without mirror fails closed as unknown", () => {
    const dir = mk();
    expect(readUpdateChecksPermission(dir)).toBe("enabled");
    expect(isUpdateChecksAllowed(dir)).toBe(true);

    // Explicit opt-out in settings.json disables even before mirror exists.
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({ updateChecks: false })
    );
    expect(readUpdateChecksPermission(dir)).toBe("disabled");
    expect(isUpdateChecksAllowed(dir)).toBe(false);

    // Corrupt settings.json with no mirror fails closed ("unknown" -> allowed === false).
    const corruptDir = mk();
    writeFileSync(join(corruptDir, "settings.json"), "{ not valid json");
    expect(readUpdateChecksPermission(corruptDir)).toBe("unknown");
    expect(isUpdateChecksAllowed(corruptDir)).toBe(false);

    // Corrupt settings.json WITH explicit opt-out mirror stays disabled; WITH enabled mirror stays enabled.
    writeUpdateChecksPolicy(false, corruptDir, 1000);
    expect(readUpdateChecksPermission(corruptDir)).toBe("disabled");
    expect(isUpdateChecksAllowed(corruptDir)).toBe(false);

    writeUpdateChecksPolicy(true, corruptDir, 2000);
    expect(readUpdateChecksPermission(corruptDir)).toBe("enabled");
    expect(isUpdateChecksAllowed(corruptDir)).toBe(true);
  });
});

describe("continuous minimal gateway", () => {
  test("reads connector origin safely even when settings.json has invalid or unmigrated fields, and respects off", () => {
    const dir = mk();
    expect(connectorOriginSafe(dir, 46_200)).toBe("http://127.0.0.1:46200");

    // Unmigrated unknown key in settings.json must NOT crash origin reading.
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({
        connector: { origin: "https://life.example.test/" },
        legacyUnknownKey: 123,
      })
    );
    expect(connectorOriginSafe(dir, 46_200)).toBe("https://life.example.test");

    // Explicit off disables public routes.
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({ connector: { off: true } })
    );
    expect(connectorOriginSafe(dir, 46_200)).toBeUndefined();

    // Corrupt JSON falls back to loopback so paired local diagnostic check still boots.
    writeFileSync(join(dir, "settings.json"), "{broken");
    expect(connectorOriginSafe(dir, 46_200)).toBe("http://127.0.0.1:46200");
  });

  test("serves OAuth discovery & /host-update without strict settings, refuses /mcp until promoted, and swaps atomically without dropping port", async () => {
    const dir = mk();
    // Corrupt settings.json (simulating a failed settings migration!) must not stop minimal gateway startup.
    writeFileSync(join(dir, "settings.json"), "{broken-settings");
    mkdirSync(join(dir, "host-update"), { recursive: true });
    const minimal = minimalGatewayRoutes({
      origin: "http://127.0.0.1:0",
      stateDir: dir,
    });
    const gw = createPromotableGateway(minimal, 0);
    try {
      const base = `http://127.0.0.1:${gw.port}`;
      // OAuth metadata reachable during migration; unauthenticated /host-update refused (401); /mcp not yet mounted (404).
      const meta = await fetch(
        `${base}/.well-known/oauth-authorization-server`
      );
      expect(meta.status).toBe(200);
      const unauth = await fetch(`${base}/host-update`);
      expect(unauth.status).toBe(401);
      // `/mcp` is admitted behind Bearer auth; unauthenticated probe is refused 401.
      const mcpBefore = await fetch(`${base}/mcp`);
      expect(mcpBefore.status).toBe(401);

      // Atomic promotion swaps routes on the exact same port with zero drop.
      const full = new Hono().get("/mcp", () => new Response("promoted-ok"));
      gw.promote(full);
      const mcpAfter = await fetch(`${base}/mcp`);
      expect(mcpAfter.status).toBe(200);
      expect(await mcpAfter.text()).toBe("promoted-ok");
    } finally {
      gw.stop();
    }
  });

  test("authenticated paired phone reaches /host-update when settings.json is corrupt, failing closed when updateChecks is unknown", async () => {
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
    const kid = rawKey.kid;
    const phoneToken = await new SignJWT({
      client_id: "phone-test-client",
      phone: true,
      scope: SCOPE,
    })
      .setProtectedHeader({
        alg: "EdDSA",
        ...(kid === undefined ? {} : { kid }),
      })
      .setIssuer(issuer.issuer)
      .setSubject(issuer.owner)
      .setAudience(`${origin}/mcp`)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(key);

    const app = minimalGatewayRoutes({
      hostUpdateDir,
      isPaired: (id) => id === "phone-test-client",
      origin,
      stateDir: dir,
    });
    // Corrupt settings + no policy mirror -> permission is "unknown" -> fail closed (204 + Life-Protocol alone, POST 403).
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

    // With explicit enabled policy mirror, paired phone reads live /host-update status even while settings.json is corrupt!
    writeUpdateChecksPolicy(true, dir, Date.now());
    const getAllowed = await app.request("/host-update", {
      headers: { authorization: `Bearer ${phoneToken}` },
    });
    expect(getAllowed.status).toBe(200);
    expect(getAllowed.headers.get("Life-Protocol")).toBe("1-1");
  });
});
