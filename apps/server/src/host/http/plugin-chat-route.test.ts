import { afterEach, expect, mock, spyOn, test } from "bun:test";

import * as auth from "./auth";
import { admittedPort } from "./auth";
import { pluginChatRoutes } from "./plugin-chat-route";
import { publicPortRoutes } from "./server";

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

test("publicPortRoutes gives only /plugin-chat/send the larger cap, checks owner app before reading body, and keeps 256 KiB elsewhere", async () => {
  spyOn(auth, "ownerTokens").mockReturnValue((token) =>
    Promise.resolve(
      token === "owner"
        ? { clientId: "owner-phone", scopes: [], extra: { phone: true } }
        : token === "agent"
          ? {
              clientId: "agent-client",
              scopes: [],
              extra: { agent: "worker", phone: true },
            }
          : { clientId: "other-app", scopes: [], extra: {} }
    )
  );
  const app = publicPortRoutes(undefined);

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

  // Another client or registered agent is refused (403) BEFORE the body stream is read.
  for (const token of ["other", "agent"]) {
    let bodyRead = false;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          bodyRead = true;
          controller.enqueue(big);
          controller.close();
        },
      },
      { highWaterMark: 0 }
    );
    const req = new Request("http://127.0.0.1/plugin-chat/send", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      body: stream,
    });
    const refused = await app.fetch(req);
    expect(refused.status).toBe(403);
    expect(req.bodyUsed).toBe(false);
    expect(bodyRead).toBe(false);
  }

  // Every other route (including trailing slash /plugin-chat/send/) keeps the 256 KiB cap.
  for (const path of [
    "/plugin-chat/send/",
    "/plugin-chat/model",
    "/plugin-chat/stop",
    "/plugin-chat/delete",
    "/plugins/propose-action",
    "/mcp",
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
