import { expect, test } from "bun:test";

import { Hono } from "hono";

import { same } from "../../core/secret";
import { LOCAL_PORT, text } from "../connector/connector-http";
import { keyRefusal } from "../connector/local-key";
import type { Admitted } from "./auth";
import { liveActivityRoutes } from "./live-activity-routes";
import { publicPortRoutes } from "./server";
import { createStatusReads } from "./status-reads";

const TOKEN = "ab".repeat(32);
const ASK_ID = "11111111-2222-4333-8444-555555555555";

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
    body: JSON.stringify({ token: TOKEN }),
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
    body: JSON.stringify({ clientId: "spoofed", token: TOKEN }),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
  expect(withBodyClient.status).toBe(400);

  const ok = await phoneApp.request("/live-activity-token", {
    body: JSON.stringify({ askId: ASK_ID, token: TOKEN }),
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
      { method: "DELETE" }
    );
    expect(res.status).toBe(403);
  }
  expect(cleared).toEqual([]);

  const ok = await mountLiveActivity(
    { clientId: "phone-client-2", extra: { phone: true } },
    register,
    clear
  ).request("/live-activity-token", { method: "DELETE" });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ cleared: true });
  expect(cleared).toEqual(["phone-client-2"]);

  const down = await mountLiveActivity(
    { clientId: "phone-client-2", extra: { phone: true } },
    register,
    () => Promise.resolve(false)
  ).request("/live-activity-token", { method: "DELETE" });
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
