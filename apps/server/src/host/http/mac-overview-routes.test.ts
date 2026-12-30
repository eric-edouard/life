import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Hono } from "hono";
import { generateKeyPair, SignJWT } from "jose";

import { clock, DAY } from "../../core/clock";
import { ISSUER, RESOURCE } from "../../test-data/connector/mcp-test-harness";
import type { OverviewAction } from "../../wire/overview";
import { Overview } from "../../wire/overview";
import type { Stored } from "../connector/oauth-store";
import { readOAuthState, updateOAuthState } from "../connector/oauth-store";
import { admittedPort, ownerTokens, PUBLIC_PORT_ROUTES } from "./auth";
import { macOverviewRoutes } from "./mac-overview-routes";

const FIXTURE = Overview.parse(
  JSON.parse(
    readFileSync(
      join(import.meta.dir, "../../../../../fixtures/overview/everything.json"),
      "utf8"
    )
  )
);

const CLIENTS: Stored["clients"] = {
  desktop: { name: "Desk", redirects: [], macApp: true, macAppIds: ["desk"] },
  ios: { name: "iPhone", redirects: [], phone: true },
  ordinary: { name: "Ordinary", redirects: [] },
  worker: { name: "Worker", redirects: [] },
  collector: { name: "Collector", redirects: [], satellite: true },
};

const ALLOWED_ROUTES: readonly {
  body?: unknown;
  method: "GET" | "POST";
  path: string;
  query?: string;
}[] = [
  { method: "GET", path: "/status/overview" },
  { method: "GET", path: "/status/overview/activity" },
  { method: "GET", path: "/status/overview/words", query: "?id=unit_missing" },
  { method: "GET", path: "/overview/screen" },
  { body: { minutes: 15 }, method: "POST", path: "/overview/screen/forget" },
  {
    body: { paused: false },
    method: "POST",
    path: "/overview/satellite/collect",
  },
  { body: {}, method: "POST", path: "/overview/satellite/disconnect" },
  {
    body: { choice: "on", control: "login", kind: "choose" },
    method: "POST",
    path: "/overview/press",
  },
  {
    body: { integration: "source:notes", kind: "turn_on" },
    method: "POST",
    path: "/overview/press",
  },
];

const DISALLOWED_PATHS: readonly { method: "GET" | "POST"; path: string }[] = [
  { method: "GET", path: "/overview" },
  { method: "GET", path: "/overview.js" },
  { method: "GET", path: "/overview/key-unsaved" },
  { method: "GET", path: "/status/settings" },
  { method: "POST", path: "/status/settings" },
  { method: "POST", path: "/overview/export" },
  { method: "POST", path: "/overview/import" },
  { method: "POST", path: "/overview/satellite/pair-link" },
  { method: "POST", path: "/overview/satellite/app-link" },
  { method: "GET", path: "/status/integrations" },
  { method: "GET", path: "/status/activity" },
  { method: "GET", path: "/live-flow" },
];

const DISALLOWED_PRESS_ACTIONS: readonly OverviewAction[] = [
  { kind: "page", page: "ai" },
  { kind: "older_chats" },
  { account: null, kind: "sign_in", with: "google" },
  { account: null, kind: "sign_in", with: "whatsapp" },
  { kind: "retry", part: "chat-sync" },
  { kind: "continue_import", source: "chatgpt" },
  { kind: "activity", layer: "memory" },
  { kind: "import", source: "chatgpt" },
  { kind: "import_recordings" },
  { kind: "permission", permission: "full_disk_access" },
];

test("macOverviewRoutes: enforces macApp-only auth, exact path+method allowlist, press-kind filter and paired computer naming", async () => {
  const previous = readOAuthState();
  const ran: string[][] = [];
  const { privateKey, publicKey } = await generateKeyPair("EdDSA");
  const bearer = (client: string, claims: object) =>
    new SignJWT({
      client_id: client,
      ...(client === "desktop" ? { pairingId: "desk-pair" } : {}),
      scope: "life:read",
      ...claims,
    })
      .setProtectedHeader({ alg: "EdDSA", kid: "test-key" })
      .setIssuer(ISSUER)
      .setAudience(RESOURCE)
      .setSubject("owner")
      .setExpirationTime("5m")
      .sign(privateKey);

  const verify = ownerTokens({
    isPaired: (clientId, claims) => {
      if (clientId === "revoked") return false;
      const client = CLIENTS[clientId];
      if (!client) return false;
      if (claims.macApp === true) return client.macApp === true;
      if (claims.phone === true) return client.phone === true;
      if (claims.satellite === true) return client.satellite === true;
      return true;
    },
    issuer: ISSUER,
    jwks: () => Promise.resolve(publicKey),
    ownerSub: "owner",
    resource: RESOURCE,
  });

  const routes = macOverviewRoutes({
    computerName: () => Promise.resolve("Studio Mac"),
    isBeforeBoundary: () => false,
    readOverview: () => Promise.resolve(FIXTURE),
    run: (args, _input, onLine) => {
      ran.push(args);
      if (args[1] === "today") {
        onLine(
          JSON.stringify({
            apps: [],
            count: 0,
            from: clock().toISOString(),
            marks: [],
          })
        );
      }
      return Promise.resolve({ code: 0 });
    },
  });
  const app = admittedPort(
    routes,
    verify,
    new Hono(),
    PUBLIC_PORT_ROUTES
  ).notFound(() => new Response("not found", { status: 404 }));

  const call = (
    token: string | null,
    method: "GET" | "POST",
    path: string,
    body?: unknown
  ) =>
    app.request(`https://life.example.test${path}`, {
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: {
        ...(token !== null ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      method,
    });

  updateOAuthState((s) => ({
    ...s,
    clients: CLIENTS,
    grants: { desktop: { id: "desk-pair", codeExpires: 0 } },
    refresh: Object.fromEntries(
      Object.keys(CLIENTS).map((client) => [
        client,
        { client, expires: clock().getTime() + DAY },
      ])
    ),
  }));

  try {
    const mac = await bearer("desktop", { macApp: true });
    const phone = await bearer("ios", { phone: true });
    const ordinary = await bearer("ordinary", {});
    const agent = await bearer("worker", { agent: "Orbit" });
    const helper = await bearer("collector", { satellite: true });
    const conflict = await bearer("desktop", { macApp: true, phone: true });
    const revoked = await bearer("revoked", { macApp: true });

    // Every allowed path+method: Mac app gets 200 (or 404 for missing words id), everyone else is refused.
    for (const route of ALLOWED_ROUTES) {
      const fullPath = `${route.path}${route.query ?? ""}`;
      const macRes = await call(mac, route.method, fullPath, route.body);
      const expectedStatus =
        route.path === "/status/overview/words" ? 404 : 200;
      expect(
        macRes.status,
        `mac ${route.method} ${route.path} -> ${macRes.status}`
      ).toBe(expectedStatus);
      expect(macRes.headers.get("cache-control")).toBe("no-store");

      for (const [label, tok, expected] of [
        ["no-token", null, 401],
        ["revoked", revoked, 401],
        ["conflict", conflict, 403],
        ["phone", phone, 403],
        ["ordinary", ordinary, 403],
        ["agent", agent, 403],
        ["helper", helper, 403],
      ] as const) {
        const res = await call(tok, route.method, fullPath, route.body);
        expect(res.status, `${label} ${route.method} ${route.path}`).toBe(
          expected
        );
      }
    }

    // Verify exact helper commands invoked for screen read, forget, choose, and turn_on.
    expect(ran.slice(0, 3)).toEqual([
      ["computer-screen", "today"],
      ["computer-screen", "forget", "15"],
      ["settings", "choose", "login", "on"],
    ]);
    expect(ran[3]?.slice(0, 3)).toEqual(["settings", "set", "sources"]);
    expect(ran[3]?.at(-1)).toBe("--setup");

    // Disallowed paths return 404 even for the Mac app.
    for (const route of DISALLOWED_PATHS) {
      const res = await call(mac, route.method, route.path);
      expect(res.status, `disallowed ${route.method} ${route.path}`).toBe(404);
    }

    // Disallowed press kinds return 403 for the Mac app; invalid body returns 400.
    for (const action of DISALLOWED_PRESS_ACTIONS) {
      const res = await call(mac, "POST", "/overview/press", action);
      expect(res.status, `press ${action.kind}`).toBe(403);
    }
    expect(
      (await call(mac, "POST", "/overview/press", { bad: true })).status
    ).toBe(400);

    // Paired computer name replaces "This Mac" / "this Mac" / "this computer" everywhere in Overview.
    const ovRes = await call(mac, "GET", "/status/overview");
    expect(ovRes.status).toBe(200);
    const ovText = await ovRes.text();
    const ov = Overview.parse(JSON.parse(ovText));
    expect(ov.computer.name).toBe("Studio Mac");
    expect(ovText).not.toMatch(/\b(?:this|the|your) Mac\b/i);
    expect(ovText).not.toMatch(/\b(?:this|the|your) computer\b/i);
    expect(ovText).toContain("Studio Mac");
  } finally {
    updateOAuthState(() => previous);
  }
});
