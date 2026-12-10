import { expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { setSettings, settings } from "../../core/settings";
import {
  connector,
  connectorOrigin,
  OWN_PORT,
  PUBLIC_PORT,
  portOf,
} from "../connector/connector-http";
import { pair } from "./oauth";
import { listenWithRetry, publicPortRoutes } from "./server";

// The issuer as served opens /mcp: its keys and its owner are the ones the connector checks.
test("an app paired on the public port reads /mcp with the token it gets", async () => {
  const app = publicPortRoutes();
  const at = (path: string, init?: RequestInit) =>
    app.request(`https://life.example.test${path}`, init);
  const form = (fields: Record<string, string>) => ({
    body: new URLSearchParams(fields),
    method: "POST",
  });
  const callback = "https://claude.ai/api/mcp/auth_callback";
  const { client_id } = (await (
    await at("/auth/oauth2/register", {
      body: JSON.stringify({ redirect_uris: [callback] }),
      method: "POST",
    })
  ).json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const resource = "https://life.example.test/mcp";
  const back = await at(
    "/auth/oauth2/authorize",
    form({
      client_id,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      pairing: pair(),
      redirect_uri: callback,
      resource,
      response_type: "code",
    })
  );
  const code = new URL(back.headers.get("location") ?? "").searchParams.get(
    "code"
  );
  const { access_token } = (await (
    await at(
      "/auth/oauth2/token",
      form({
        client_id,
        code: code ?? "",
        code_verifier: verifier,
        grant_type: "authorization_code",
        redirect_uri: callback,
      })
    )
  ).json()) as { access_token: string };
  const mcp = await at("/mcp", {
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/list" }),
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${access_token}`,
      "content-type": "application/json",
    },
    method: "POST",
  });
  expect(mcp.status).toBe(200);
});

// The public port's app as served, its parts mounted in order: nothing of his before a token, and no route but theirs.
test("the public port refuses /mcp without a token, serves Life's brand to anyone, and answers 404 for anything else", async () => {
  const app = publicPortRoutes();
  const get = (path: string, init?: RequestInit) =>
    app.request(`https://life.example.test${path}`, init);
  expect((await get("/mcp")).status).toBe(401);
  expect((await get("/auth/oauth2/token")).status).toBe(404);
  const css = await get("/assets/brand/tokens.css");
  expect([css.status, (await css.text()).includes("--fg")]).toEqual([
    200,
    true,
  ]);
  expect((await get("/docs/brand.md")).status).toBe(200);
  expect((await get("/docs/glossary.md")).status).toBe(404);
  const none = await get("/nope");
  expect([none.status, await none.text()]).toEqual([404, "not found"]);
});

test("the connector's origin is the one a tunnel set, else this Mac's loopback, never written; off, none", () => {
  const set = settings().connector;
  try {
    setSettings({ connector: null });
    expect(connector()).toEqual({
      hasTunnel: false,
      metadata: `http://127.0.0.1:${PUBLIC_PORT}/.well-known/oauth-protected-resource/mcp`,
      origin: `http://127.0.0.1:${PUBLIC_PORT}`,
      resource: `http://127.0.0.1:${PUBLIC_PORT}/mcp`,
    });
    expect(settings().connector).toBeUndefined();
    setSettings({ connector: { origin: "https://life.example.test" } });
    expect(connector()).toMatchObject({
      hasTunnel: true,
      resource: "https://life.example.test/mcp",
    });
    setSettings({ connector: false });
    expect(connectorOrigin()).toBeUndefined();
    expect(() => connector()).toThrow("Connector is off");
  } finally {
    setSettings({ connector: set ?? null });
  }
});

test("LIFE_PORT: Life's own port unset, a whole port for a second Life, never another port with his own data", () => {
  expect(portOf(undefined, true)).toBe(OWN_PORT);
  expect(portOf("46500", false)).toBe(46_500);
  for (const bad of ["", "x", "46500.5", "80", "65533"]) {
    expect(() => portOf(bad, false)).toThrow("not a port");
  }
  expect(() => portOf("46500", true)).toThrow("second Life");
});

test("listenWithRetry binds once an occupied port frees up, and stop() cancels pending retries", async () => {
  const blocker = Bun.serve({
    fetch: () => new Response("blocker"),
    hostname: "127.0.0.1",
    port: 0,
  });
  const { port } = blocker;
  if (!port) {
    blocker.stop(true);
    throw new Error("blocker bound no port");
  }
  const app = new Hono().get("/ok", (c) => c.text("recovered"));
  const local = listenWithRetry(port, app, {
    maxDelayMs: 40,
    startDelayMs: 10,
  });
  try {
    expect(local.server()).toBeUndefined();
    expect(await (await fetch(`http://127.0.0.1:${port}/ok`)).text()).toBe(
      "blocker"
    );
    blocker.stop(true);
    for (let i = 0; i < 100 && !local.server(); i += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: polling for the retry timer to bind the freed port
      await Bun.sleep(10);
    }
    expect(local.server()?.port).toBe(port);
    const res = await fetch(`http://127.0.0.1:${port}/ok`);
    expect([res.status, await res.text()]).toEqual([200, "recovered"]);
  } finally {
    blocker.stop(true);
    local.stop();
  }

  // Cancelling before the port frees up leaves no retry behind.
  const blocker2 = Bun.serve({
    fetch: () => new Response("blocker2"),
    hostname: "127.0.0.1",
    port: 0,
  });
  const { port: port2 } = blocker2;
  if (!port2) {
    blocker2.stop(true);
    throw new Error("blocker2 bound no port");
  }
  const cancelled = listenWithRetry(port2, app, {
    maxDelayMs: 20,
    startDelayMs: 10,
  });
  try {
    expect(cancelled.server()).toBeUndefined();
    cancelled.stop();
    blocker2.stop(true);
    await Bun.sleep(60);
    expect(cancelled.server()).toBeUndefined();
  } finally {
    blocker2.stop(true);
    cancelled.stop();
  }
});

test("settings-switches-preserve-config: a running gateway refuses paused connector requests and resumes with the same issuer", async () => {
  const before = settings().connector;
  const origin = connectorOrigin();
  const app = publicPortRoutes();
  try {
    setSettings({ connector: { ...before, off: true } });
    expect((await app.request("http://localhost/mcp")).status).toBe(503);
    expect(connectorOrigin()).toBeUndefined();
    const { off: _off, ...rest } = settings().connector ?? {};
    setSettings({ connector: rest });
    expect(connectorOrigin()).toBe(origin);
    expect(
      (
        await app.request(
          "http://localhost/.well-known/oauth-authorization-server"
        )
      ).status
    ).not.toBe(503);
  } finally {
    setSettings({ connector: before ?? null });
  }
});
