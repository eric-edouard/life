import { afterEach, expect, mock, spyOn, test } from "bun:test";

import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import type { Admitted } from "./auth";
import { admittedPort } from "./auth";
import { pluginChatRoutes } from "./plugin-chat-route";

afterEach(() => {
  mock.restore();
});

test("no plugin chat operation accepts another app, a revoked grant or an agent", async () => {
  const app = admittedPort(pluginChatRoutes(), (token) =>
    Promise.resolve(
      token === "revoked"
        ? { refusal: "invalid" as const, why: "revoked" }
        : {
            clientId: "sample",
            scopes: [],
            extra: token === "agent" ? { agent: "worker", phone: true } : {},
          }
    )
  );
  for (const token of ["agent", "other", "revoked"]) {
    for (const path of [
      "",
      "/stream",
      "/files/att-1",
      "/send",
      "/model",
      "/stop",
      "/delete",
    ]) {
      const res = await app.request(`/plugin-chat${path}`, {
        method:
          path === "" || path === "/stream" || path.startsWith("/files/")
            ? "GET"
            : "POST",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(token === "revoked" ? 401 : 403);
    }
  }
});

test("only /plugin-chat/send gets the larger body cap and forwards raw bytes and content type", async () => {
  const ownerApp = new Hono<Admitted>()
    .route("/", pluginChatRoutes())
    .use(bodyLimit({ maxSize: 256 * 1024 }))
    .post("/plugins/propose-action", () => new Response("ok"));
  const app = admittedPort(ownerApp, () =>
    Promise.resolve({
      clientId: "owner-phone",
      scopes: [],
      extra: { phone: true },
    })
  );

  let seenContentType = "";
  let seenBytes: Uint8Array | undefined;
  const fakeFetch: typeof fetch = Object.assign(
    (_url: URL | RequestInfo, init?: BunFetchRequestInit | RequestInit) => {
      const headers = new Headers(init?.headers);
      seenContentType = headers.get("content-type") ?? "";
      seenBytes =
        init?.body instanceof ArrayBuffer
          ? new Uint8Array(init.body)
          : undefined;
      return Promise.resolve(new Response(null, { status: 202 }));
    },
    { preconnect: globalThis.fetch.preconnect }
  );
  spyOn(globalThis, "fetch").mockImplementation(fakeFetch);

  // 300 KiB raw binary payload with non-UTF-8 bytes (0x89, 0xFF, 0x00) to prove bytes are never mangled by text().
  const big = new Uint8Array(300 * 1024);
  big[0] = 0x89;
  big[1] = 0x50;
  big[2] = 0x00;
  big[3] = 0xff;
  const boundary = "----life-test-boundary";
  const sendRes = await app.request("/plugin-chat/send", {
    method: "POST",
    headers: {
      authorization: "Bearer owner",
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    body: big,
  });
  expect(sendRes.status).toBe(202);
  expect(seenContentType).toBe(`multipart/form-data; boundary=${boundary}`);
  expect(seenBytes?.byteLength).toBe(big.byteLength);
  expect(seenBytes?.[0]).toBe(0x89);
  expect(seenBytes?.[2]).toBe(0x00);
  expect(seenBytes?.[3]).toBe(0xff);

  // Every other plugin-chat POST and every other gateway route keeps the 256 KiB cap.
  for (const path of [
    "/plugin-chat/model",
    "/plugin-chat/stop",
    "/plugin-chat/delete",
    "/plugins/propose-action",
  ]) {
    const refused = await app.request(path, {
      method: "POST",
      headers: {
        authorization: "Bearer owner",
        "content-type": "application/json",
      },
      body: big,
    });
    expect(refused.status).toBe(413);
  }
});
