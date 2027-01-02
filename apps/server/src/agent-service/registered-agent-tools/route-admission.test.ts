import { describe, expect, it, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";

import { agentToolUrlsOf } from "../../core/agent-tool-wire";
import {
  LOCAL_PORT,
  MAIN_SESSION_PATH,
} from "../../host/connector/connector-http";
import { keyRefusal } from "../../host/connector/local-key";
import type { Admitted } from "../../host/http/auth";
import { admittedPort, PUBLIC_PORT_ROUTES } from "../../host/http/auth";
import { publicPortRoutes } from "../../host/http/server";
import { createStatusReads } from "../../host/http/status-reads";
import { agentToolPortHandler } from "../agent-tool-port";
import { register } from "../assignments/assignment-writes";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";

// boundary-inventory: every route of Life's three ports answers 401 or 403 to no token and to a wrong one, but the
// short list that is public on purpose (OAuth, the protected-resource metadata, Life's brand and icons, the voice
// server's own routes behind its own tokens). A route added without the port's admission fails here.

const PUBLIC = [
  /^\/\.well-known\//,
  /^\/auth\//,
  /^\/docs\/brand\.md$/,
  /^\/assets\//,
  /^\/icon(?:-512\.png|\.svg)$/,
  // An artifact he published, by its unguessable link (`artifact-publish.test.ts`).
  /^\/p\//u,
];
const REFUSED = new Set([401, 403]);
const PARAM = /:\w+/g;
const REST = /\*$/;
const WRONG = { authorization: "Bearer not-a-token" };

/** Each route of `app` but its middleware's catch-alls, as a request path (`:param` and `*` filled) and a method. */
const routesOf = (app: Hono) => [
  ...new Map(
    app.routes
      .filter((r) => r.path !== "*" && r.path !== "/*")
      .map((r) => {
        const path = r.path.replace(PARAM, "x").replace(REST, "x");
        const method = r.method === "ALL" ? "POST" : r.method;
        return [`${method} ${path}`, { method, path }] as const;
      })
  ).values(),
];

/** The routes of `app` not `isExempt` that answer anything but 401 or 403 with no token or a wrong one. */
async function unguardedOf(
  app: Hono,
  base: string,
  isExempt: (path: string) => boolean
) {
  const open: string[] = [];
  for (const { method, path } of routesOf(app)) {
    if (isExempt(path)) {
      continue;
    }
    for (const headers of [{}, WRONG]) {
      const res = await app.request(`${base}${path}`, { headers, method });
      if (!REFUSED.has(res.status)) {
        open.push(`${method} ${path}: ${res.status}`);
      }
    }
  }
  return open;
}

const isPublic = (path: string) => PUBLIC.some((p) => p.test(path));

test("boundary-inventory: the public port answers nothing of his without a token, its public list aside", async () => {
  const app = publicPortRoutes("http://127.0.0.1:1");
  expect(routesOf(app).length).toBeGreaterThan(5);
  expect(await unguardedOf(app, "https://life.example.test", isPublic)).toEqual(
    []
  );
});

test("boundary-inventory: the local port answers nothing without the local key", async () => {
  const app = createStatusReads(keyRefusal("the-local-key"));
  expect(
    await unguardedOf(app, `http://127.0.0.1:${LOCAL_PORT}`, () => false)
  ).toEqual([]);
});

test("boundary-inventory: the agent tool server answers none of an agent's paths without its key, nor the main session's without the local key", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-admission-"));
  const agentService: AgentService = {
    db: openAgentServiceStore(join(dir, "agent-service.sqlite")),
    runtimes: { fake: fakeRuntime().runtime },
  };
  const id = register(agentService, { brief: "Test brief", runtime: "fake" });
  const fetchAgentTool = agentToolPortHandler(agentService);
  const origin = "http://127.0.0.1";
  const open: string[] = [];
  for (const url of [
    ...Object.values(agentToolUrlsOf(origin, id)),
    `${origin}${MAIN_SESSION_PATH}`,
  ]) {
    for (const headers of [{}, WRONG]) {
      const res = await fetchAgentTool(
        new Request(url, { headers, method: "POST" })
      );
      if (!REFUSED.has(res.status)) {
        open.push(`${url}: ${res.status}`);
      }
    }
  }
  expect(open).toEqual([]);
});

test("boundary-inventory rejects a route added without the admission", async () => {
  const app = new Hono()
    .get("/kept", () => new Response("no", { status: 401 }))
    .get("/mine/:id", (c) => c.text(c.req.param("id")));
  expect(await unguardedOf(app, "http://x", () => false)).toEqual([
    "GET /mine/x: 200",
    "GET /mine/x: 200",
  ]);
});

// One admission layer per port: every route of the public port has its `PUBLIC_PORT_ROUTES` row, the factory refuses to
// start without one, a path with no route stays 404, and no row opens a route that serves his data.
const HIS_DATA = [
  "/mcp",
  "/artifacts/x/revisions/y/manifest",
  "/artifacts/x/revisions/y/preview",
  "/files",
  "/files/x",
  "/chat-files/x",
  "/web-address/proof",
  "/browser-turn",
  "/browser-turn/stream",
  "/sign-in",
  "/sign-in/code",
  "/sign-in/code/1password",
  "/sign-in/approve",
  "/sign-in/matches",
  "/sign-in/1password",
  "/admin/run",
  "/storage/encryption",
  "/code-saves",
  "/vault/items",
  "/vault/items/replace",
  "/vault/1password",
  "/vault/1password/connect",
  "/vault/1password/disconnect",
  "/reporting/phone",
  "/host-update",
  "/requests/:id/continue",
];
const NOT_FOUND = 404;

/** The paths of his data a public row of `PUBLIC_PORT_ROUTES` covers: none. */
const publicDataOf = (): string[] =>
  HIS_DATA.filter((path) =>
    PUBLIC_PORT_ROUTES.public.some((r) =>
      r.endsWith("/*") ? path.startsWith(r.slice(0, -1)) : path === r
    )
  );

describe("one-admission-layer", () => {
  it("refuses to start with a route no row covers", () => {
    const unlisted = new Hono<Admitted>().get("/x", (c) => c.text("his"));
    expect(() =>
      admittedPort(unlisted, () =>
        Promise.resolve({ refusal: "invalid" as const, why: "test" })
      )
    ).toThrow("no admission row for GET /x");
  });

  it("answers 404 to a path with no route, and never makes his data public", async () => {
    const app = publicPortRoutes("http://127.0.0.1:1");
    const res = await app.request("https://life.example.test/no-such-path");
    expect(res.status).toBe(NOT_FOUND);
    expect(publicDataOf()).toStrictEqual([]);
  });
});
