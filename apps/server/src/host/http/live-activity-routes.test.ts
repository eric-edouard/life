import { beforeEach, onTestFinished, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Hono } from "hono";

import { clock, DAY } from "../../core/clock";
import { sha256Hex } from "../../core/hash";
import { same, SECRET_DIRS, writePrivate } from "../../core/secret";
import { LOCAL_PORT, text } from "../connector/connector-http";
import { keyRefusal } from "../connector/local-key";
import * as macLink from "../connector/mac-link";
import { readOAuthState, updateOAuthState } from "../connector/oauth-store";
import type { Admitted } from "./auth";
import { liveActivityRoutes } from "./live-activity-routes";
import { publicPortRoutes } from "./server";
import { createStatusReads } from "./status-reads";

const TOKEN = "ab".repeat(32);
const ASK_ID = "11111111-2222-4333-8444-555555555555";

const KEY = Buffer.alloc(32, 1).toString("base64");
const REGISTER = { activityKey: KEY, generation: 7, token: TOKEN };
const clients = ["phone-client-1", "phone-client-2"];

beforeEach(() => {
  const previous = readOAuthState();
  const link = spyOn(macLink, "isOverMacLink").mockReturnValue(true);
  onTestFinished(() => {
    link.mockRestore();
    updateOAuthState(() => previous);
  });
  updateOAuthState(() => ({
    clients: Object.fromEntries(
      clients.map((id) => [id, { phone: true, name: id, redirects: [] }])
    ),
    refresh: Object.fromEntries(
      clients.map((id) => [
        id,
        { client: id, expires: clock().getTime() + DAY },
      ])
    ),
  }));
});

function mountLiveActivity(
  auth: {
    clientId: string;
    extra?: { agent?: string; macApp?: true; phone?: true };
  },
  register: Parameters<typeof liveActivityRoutes>[0],
  clear?: Parameters<typeof liveActivityRoutes>[1]
) {
  return new Hono<Admitted>()
    .use("*", async (c, next) => {
      c.set("auth", {
        clientId: auth.clientId,
        extra: auth.extra,
        scopes: ["life:read"],
        token: "test",
      });
      return await next();
    })
    .route("/", liveActivityRoutes(register, clear));
}

test("publicPortRoutes assembles cleanly with /live-activity-token admitted in PUBLIC_PORT_ROUTES", () => {
  const routes = publicPortRoutes(undefined);
  expect(routes).toBeDefined();
});

test("PUT /live-activity-token accepts only paired phone tokens, derives clientId from JWT, and rejects clientId in body", async () => {
  const seen: { askId?: string; clientId: string; token: string }[] = [];
  const register = (input: {
    askId?: string;
    clientId: string;
    token: string;
  }) => {
    seen.push(input);
    return Promise.resolve(true);
  };

  // Non-phone OAuth client gets 403.
  const desktopApp = mountLiveActivity({ clientId: "desktop-app" }, register);
  const asDesktop = await desktopApp.request("/live-activity-token", {
    body: JSON.stringify(REGISTER),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
  expect(asDesktop.status).toBe(403);
  expect(seen).toEqual([]);

  // Paired phone OAuth client derives clientId strictly from verified auth context.
  const phoneApp = mountLiveActivity(
    { clientId: "phone-client-1", extra: { phone: true } },
    register
  );
  const withBodyClient = await phoneApp.request("/live-activity-token", {
    body: JSON.stringify({ ...REGISTER, clientId: "spoofed" }),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
  expect(withBodyClient.status).toBe(400);

  const ok = await phoneApp.request("/live-activity-token", {
    body: JSON.stringify({ ...REGISTER, askId: ASK_ID }),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ stored: true });
  expect(seen).toEqual([
    { askId: ASK_ID, clientId: "phone-client-1", token: TOKEN },
  ]);
});

test("DELETE /live-activity-token clears only the authenticated paired phone's tokens and refuses non-phone callers", async () => {
  const cleared: (string | undefined)[] = [];
  const register = () => Promise.resolve(true);
  const clear = (clientId?: string) => {
    cleared.push(clientId);
    return Promise.resolve(true);
  };

  for (const refused of [
    { clientId: "ordinary-assistant" },
    { clientId: "mac-app", extra: { macApp: true as const } },
    { clientId: "paired-agent", extra: { agent: "worker" } },
  ]) {
    const res = await mountLiveActivity(refused, register, clear).request(
      "/live-activity-token",
      { method: "DELETE", body: JSON.stringify({ generation: 7 }) }
    );
    expect(res.status).toBe(403);
  }
  expect(cleared).toEqual([]);

  const ok = await mountLiveActivity(
    { clientId: "phone-client-2", extra: { phone: true } },
    register,
    clear
  ).request("/live-activity-token", {
    method: "DELETE",
    body: JSON.stringify({ generation: 7 }),
  });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ cleared: true });
  expect(cleared).toEqual(["phone-client-2"]);

  const down = await mountLiveActivity(
    { clientId: "phone-client-2", extra: { phone: true } },
    register,
    () => Promise.resolve(false)
  ).request("/live-activity-token", {
    method: "DELETE",
    body: JSON.stringify({ generation: 7 }),
  });
  expect(down.status).toBe(502);
});

test("GET /paired-phones/:clientId enforces loopback host, no Origin, and dedicated pairedPhoneCheckToken disjoint from localKey", async () => {
  const paired = new Set(["phone-a"]);
  const localSecret = "local-key-secret-value";
  const checkSecret = "paired-phone-check-secret";
  const app = createStatusReads(
    keyRefusal(localSecret),
    LOCAL_PORT,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      isPaired: (id) => paired.has(id),
      refusal: (req) => {
        const given =
          req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
        return Promise.resolve(
          same(given, checkSecret) ? null : text("local only", 401)
        );
      },
    }
  );
  const url = (path: string) => `http://127.0.0.1:${LOCAL_PORT}${path}`;

  // Dedicated token reads paired status.
  const resA = await app.request(url("/paired-phones/phone-a"), {
    headers: {
      authorization: `Bearer ${checkSecret}`,
      host: `127.0.0.1:${LOCAL_PORT}`,
    },
  });
  expect(resA.status).toBe(200);
  expect(await resA.json()).toEqual({ paired: true });

  const resRevoked = await app.request(url("/paired-phones/phone-gone"), {
    headers: {
      authorization: `Bearer ${checkSecret}`,
      host: `127.0.0.1:${LOCAL_PORT}`,
    },
  });
  expect(resRevoked.status).toBe(200);
  expect(await resRevoked.json()).toEqual({ paired: false });

  // localKey cannot open /paired-phones/:clientId; pairedPhoneCheckToken cannot open /status/integrations.
  expect(
    (
      await app.request(url("/paired-phones/phone-a"), {
        headers: {
          authorization: `Bearer ${localSecret}`,
          host: `127.0.0.1:${LOCAL_PORT}`,
        },
      })
    ).status
  ).toBe(401);
  expect(
    (
      await app.request(url("/status/integrations"), {
        headers: {
          authorization: `Bearer ${checkSecret}`,
          host: `127.0.0.1:${LOCAL_PORT}`,
        },
      })
    ).status
  ).toBe(401);

  // Browser Origin and non-loopback Host are refused with 403.
  expect(
    (
      await app.request(url("/paired-phones/phone-a"), {
        headers: {
          authorization: `Bearer ${checkSecret}`,
          host: `127.0.0.1:${LOCAL_PORT}`,
          origin: "https://evil.example",
        },
      })
    ).status
  ).toBe(403);
  expect(
    (
      await app.request(url("/paired-phones/phone-a"), {
        headers: {
          authorization: `Bearer ${checkSecret}`,
          host: "evil.example",
        },
      })
    ).status
  ).toBe(403);
});

test("only the current grant and destination authorize dispatch across retry, rotation, disable, and revocation", async () => {
  const secret = "paired-test";
  const host = `127.0.0.1:${LOCAL_PORT}`;
  const local = () =>
    createStatusReads(
      keyRefusal("unrelated"),
      LOCAL_PORT,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { refusal: keyRefusal(secret) }
    );
  const inspect = (
    id: string,
    target: object,
    headers: Record<string, string> = {}
  ) =>
    local().request(`http://${host}/paired-phones/${id}`, {
      method: "POST",
      headers: {
        host,
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(target),
    });
  const id = "phone-client-1";
  let reachable = false;
  const seen: object[] = [];
  let clears = 0;
  const app = mountLiveActivity(
    { clientId: id, extra: { phone: true } },
    (data) => {
      seen.push(data);
      return Promise.resolve(reachable);
    },
    () => {
      clears++;
      return Promise.resolve(true);
    }
  );
  const send = (data: object, method = "PUT") =>
    app.request("/live-activity-token", {
      method,
      body: JSON.stringify(data),
      headers: { "content-type": "application/json" },
    });
  const target = { token: TOKEN };
  const link = spyOn(macLink, "isOverMacLink").mockReturnValue(false);
  expect((await send(REGISTER)).status).toBe(403);
  link.mockReturnValue(true);
  for (const invalid of [
    target,
    { ...REGISTER, generation: 0 },
    { ...REGISTER, activityKey: Buffer.alloc(33).toString("base64") },
  ]) {
    expect((await send(invalid)).status).toBe(400);
  }
  expect(seen).toHaveLength(0);
  expect((await send(REGISTER)).status).toBe(502);
  reachable = true;
  expect((await send(REGISTER)).status).toBe(200);
  expect(seen).toEqual([
    { clientId: id, token: TOKEN },
    { clientId: id, token: TOKEN },
  ]);
  const path = join(SECRET_DIRS.activityBindings, sha256Hex(id));
  expect(readFileSync(path, "utf8")).not.toContain(TOKEN);
  const read = async (data: object = target): Promise<unknown> =>
    await (await inspect(id, data)).json();
  const first = { activityKey: KEY, generation: 7, paired: true };
  expect(await read()).toEqual(first);
  const original = readFileSync(path, "utf8");
  writePrivate(path, original.slice(0, -1));
  const corrupt = await inspect(id, target);
  expect(corrupt.status).toBe(503);
  expect(await corrupt.text()).not.toContain(KEY);
  expect((await send(REGISTER)).status).toBe(502);
  expect(seen).toHaveLength(2);
  writePrivate(path, original);
  expect((await inspect(id, target)).headers.get("cache-control")).toBe(
    "no-store"
  );
  expect(
    (await inspect(id, target, { authorization: "Bearer unrelated" })).status
  ).toBe(401);
  expect(
    (await inspect(id, target, { origin: "https://example.invalid" })).status
  ).toBe(403);
  expect((await inspect(id, target, { host: "example.invalid" })).status).toBe(
    403
  );
  expect(await (await inspect("phone-client-2", target)).json()).toEqual({
    paired: true,
  });
  expect(await read({ ...target, askId: ASK_ID })).toEqual({ paired: true });
  const activity = { token: "cd".repeat(32), askId: ASK_ID };
  expect((await send({ ...REGISTER, ...activity })).status).toBe(200);
  expect(await read(activity)).toEqual(first);
  const updated = { ...activity, token: "ed".repeat(32) };
  expect((await send({ ...REGISTER, ...updated })).status).toBe(200);
  expect((await send({ ...REGISTER, ...activity })).status).toBe(409);
  expect(await read(activity)).toEqual({ paired: true });
  expect(await read(updated)).toEqual(first);
  expect(await read({ token: activity.token })).toEqual({ paired: true });
  const rotated = {
    ...REGISTER,
    generation: 8,
    activityKey: Buffer.alloc(32, 2).toString("base64"),
  };
  expect((await send(rotated)).status).toBe(200);
  expect(await read(activity)).toEqual({ paired: true });
  expect((await send(REGISTER)).status).toBe(409);
  expect((await send({ ...REGISTER, generation: 8 })).status).toBe(409);
  expect((await send({ generation: 7 }, "DELETE")).status).toBe(200);
  expect(clears).toBe(0);
  expect(await read()).toEqual({
    paired: true,
    activityKey: rotated.activityKey,
    generation: 8,
  });
  expect((await send({ generation: 9 }, "DELETE")).status).toBe(200);
  expect(clears).toBe(1);
  expect(await read()).toEqual({ paired: true });
  expect((await send({ ...rotated, generation: 9 })).status).toBe(409);
  expect((await send({ ...rotated, generation: 10 })).status).toBe(200);
  updateOAuthState((s) => ({
    ...s,
    grants: { [id]: { id: "repaired", codeExpires: 0 } },
    refresh: {
      r: {
        client: id,
        expires: clock().getTime() + DAY,
        pairingId: "repaired",
      },
    },
  }));
  expect(await read()).toEqual({ paired: true });
  expect(existsSync(path)).toBe(false);
  expect((await send(REGISTER)).status).toBe(403);
  updateOAuthState(() => ({ clients: {}, refresh: {} }));
  expect(existsSync(path)).toBe(false);
  expect(await read()).toEqual({ paired: false });
  expect((await send(REGISTER)).status).toBe(403);
});

test("revocation during registration removes the key before voice acknowledges and refuses queued writes", async () => {
  const clientId = "phone-client-1";
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const entered = Promise.withResolvers<void>();
  let attempts = 0;
  const app = mountLiveActivity({ clientId, extra: { phone: true } }, () => {
    attempts++;
    entered.resolve();
    return promise;
  });
  const put = () =>
    app.request("/live-activity-token", {
      method: "PUT",
      body: JSON.stringify(REGISTER),
      headers: { "content-type": "application/json" },
    });
  const first = put();
  await entered.promise;
  const second = put();
  const path = join(SECRET_DIRS.activityBindings, sha256Hex(clientId));
  expect(existsSync(path)).toBe(true);
  updateOAuthState(() => ({ clients: {}, refresh: {} }));
  expect(existsSync(path)).toBe(false);
  resolve(true);
  await first;
  expect((await second).status).toBe(403);
  expect(attempts).toBe(1);
  expect(existsSync(path)).toBe(false);
});
