import { expect, test } from "bun:test";
import { notDone } from "../../core/refused";
import { LOCAL_PORT } from "../connector/connector-http";
import { keyRefusal, localKey } from "../connector/local-key";
import { publicPortRoutes } from "./server";
import { createStatusReads } from "./status-reads";

// The Mac app's local routes (`/status/integrations` and `/network/sign-in`) answer only on loopback `Host`, with no
// browser `Origin`, and with the local key as a bearer.
const reads = createStatusReads(keyRefusal(), LOCAL_PORT);
const req = (path: string, init: RequestInit & { host?: string } = {}) => {
  const { host, headers, ...rest } = init;
  return reads.request(
    new Request(`http://${host ?? `127.0.0.1:${LOCAL_PORT}`}${path}`, {
      ...rest,
      headers: {
        ...(host ? { host } : {}),
        ...(headers as Record<string, string> | undefined),
      },
    })
  );
};

test("the app's local routes open with the local key, loopback Host, and no Origin only", async () => {
  const key = localKey();
  const as = (token: string, path = "/status/integrations") =>
    req(path, { headers: { authorization: `Bearer ${token}` } });

  expect((await as(key)).status).toBe(200);
  expect((await as(`${key.slice(1)}x`)).status).toBe(401);
  // As many characters as the key, more bytes: refused, not a crash.
  expect((await as("é".repeat(key.length))).status).toBe(401);
  expect((await req("/status/integrations")).status).toBe(401);
  // DNS rebinding Host and browser Origin are rejected even with the right key.
  expect(
    (
      await req("/status/integrations", {
        headers: { authorization: `Bearer ${key}` },
        host: `evil.example:${LOCAL_PORT}`,
      })
    ).status
  ).toBe(403);
  expect(
    (
      await req("/status/integrations", {
        headers: {
          authorization: `Bearer ${key}`,
          origin: "https://evil.example",
        },
      })
    ).status
  ).toBe(403);
  // Unknown paths return 404 when authorized, 401 when unauthorized.
  expect((await as(key, "/")).status).toBe(404);
  expect((await req("/")).status).toBe(401);
});

test("POST /network/sign-in requires local key, rejects Origin/rebound Host, sanitizes invalid payloads, and is absent on the public port", async () => {
  const key = localKey();
  const post = (
    body: string,
    headers: Record<string, string> = {},
    host?: string
  ) =>
    req("/network/sign-in", {
      body,
      headers: { "content-type": "application/json", ...headers },
      host,
      method: "POST",
    });

  expect((await post(JSON.stringify({ network: "line" }))).status).toBe(401);
  expect(
    (
      await post(JSON.stringify({ network: "line" }), {
        authorization: `Bearer ${key}`,
        origin: `http://127.0.0.1:${LOCAL_PORT}`,
      })
    ).status
  ).toBe(403);
  expect(
    (
      await post(
        JSON.stringify({ network: "line" }),
        { authorization: `Bearer ${key}` },
        `rebind.example:${LOCAL_PORT}`
      )
    ).status
  ).toBe(403);

  // Malformed payload carrying a secret must return a sanitized 400 that never echoes submitted values.
  const secret = "super-secret-password-9911";
  const bad = await post(
    JSON.stringify({
      answers: { password: secret },
      loginId: "..",
      network: "line",
      stepId: "s1",
      type: "user_input",
    }),
    { authorization: `Bearer ${key}` }
  );
  const badRequest = 400;
  expect(bad.status).toBe(badRequest);
  const badText = await bad.text();
  expect(badText).not.toContain(secret);
  expect(JSON.parse(badText)).toEqual({
    error: "Not done: invalid sign-in request.",
  });

  const rejected = (error: Error): Response | Promise<Response> =>
    createStatusReads(keyRefusal(), LOCAL_PORT, () =>
      Promise.reject(error)
    ).request(`http://127.0.0.1:${LOCAL_PORT}/network/sign-in`, {
      body: JSON.stringify({ network: "line" }),
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      method: "POST",
    });
  const raw = await rejected(new Error(`Not done: ${secret}`));
  expect(raw.status).toBe(badRequest);
  expect(await raw.json()).toStrictEqual({
    error: "Not done: Life couldn't sign in right now.",
  });
  const safe = await rejected(notDone("Try again."));
  expect(safe.status).toBe(badRequest);
  expect(await safe.json()).toStrictEqual({ error: "Not done: Try again." });

  // Never reachable on the public port (tunnel / MacLink).
  const pub = publicPortRoutes(undefined);
  const pubRes = await pub.request(
    new Request("http://127.0.0.1:46200/network/sign-in", {
      body: JSON.stringify({ network: "line" }),
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  expect(pubRes.status).toBe(404);
});
