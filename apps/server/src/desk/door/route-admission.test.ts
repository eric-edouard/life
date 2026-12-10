import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { doorUrlsOf } from "../../../../claude-plugin/door-wire";
import {
  LOCAL_PORT,
  MAIN_SESSION_PATH,
} from "../../host/connector/connector-http";
import { keyRefusal } from "../../host/connector/local-key";
import { publicPortRoutes } from "../../host/http/server";
import { createStatusReads } from "../../host/http/status-reads";
import { register } from "../assignments/assignment-writes";
import type { Desk } from "../store/desk-writes";
import { openDesk } from "../store/desk-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { doorFetch } from "./desk-door";

// boundary-inventory: every route of Life's three ports answers 401 or 403 to no token and to a wrong one, but the
// short list that is public on purpose (OAuth, the protected-resource metadata, Life's brand and icons, the voice
// server's own routes behind its own tokens). A route added without the port's admission fails here.

const PUBLIC = [
  /^\/\.well-known\//,
  /^\/auth\//,
  /^\/voice\//,
  /^\/docs\/brand\.md$/,
  /^\/assets\//,
  /^\/icon(?:-512\.png|\.svg)$/,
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
      // biome-ignore lint/performance/noAwaitInLoops: one request at a time keeps each answer its own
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

test("boundary-inventory: the door answers none of an agent's paths without its key, nor the main session's without the local key", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-admission-"));
  const desk: Desk = {
    db: openDesk(join(dir, "desk.sqlite")),
    runtimes: { fake: fakeRuntime().runtime },
  };
  const id = register(desk, { brief: "Test brief", runtime: "fake" });
  const fetchDoor = doorFetch(desk);
  const origin = "http://127.0.0.1";
  const open: string[] = [];
  for (const url of [
    ...Object.values(doorUrlsOf(origin, id)),
    `${origin}${MAIN_SESSION_PATH}`,
  ]) {
    for (const headers of [{}, WRONG]) {
      // biome-ignore lint/performance/noAwaitInLoops: one request at a time keeps each answer its own
      const res = await fetchDoor(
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
