import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { Worker } from "node:worker_threads";

import { z } from "zod";

import { clock, HOUR, iso, MIN } from "../../core/clock";
import { writeJson } from "../../core/files";
import { notDone } from "../../core/refused";
import { setSettings, settings } from "../../core/settings";
import * as events from "../../events/events";
import { OWNER } from "../../memory/identity/read-truth";
import { situationPath } from "../../memory/store/memory-paths";
import type { readEngineCheck } from "../../models/llm";
import { promptNameOf } from "../../models/prompt-parts";
import {
  copyPathOf,
  syncAppleHealth,
} from "../../sources/health/apple-health-sync";
import { seedMatterEvents } from "../../test-data/test-matters";
import { WATCH } from "../../voice-server/voice-store";
import { LOCAL_PORT } from "../connector/connector-http";
import { keyRefusal, localKey } from "../connector/local-key";
import { integrationsNow } from "../integrations/integrations";
import { readMatterRowsNow } from "../matters/matter-rows";
import {
  callLatestMessages,
  callMatterList,
  callOwnerSituation,
  callRunningMatters,
} from "../matters/running-matters-call";
import { publicPortRoutes } from "./server";
import { createStatusReads } from "./status-reads";

const fakeEngineCheck = (): ReturnType<typeof readEngineCheck> =>
  Promise.resolve({
    credits: 1,
    host: "api.anthropic.com",
    installed: true,
    keys: [],
    online: true,
    signedIn: true,
  });

const readFastIntegrations = (): ReturnType<typeof integrationsNow> =>
  integrationsNow(undefined, { readEngineCheck: fakeEngineCheck });

// The Mac app's local routes (`/status/integrations` and `/network/sign-in`) answer only on loopback `Host`, with no
// browser `Origin`, and with the local key as a bearer.
const reads = createStatusReads(keyRefusal(), {
  port: LOCAL_PORT,
  readIntegrations: readFastIntegrations,
});
const req = (path: string, init: RequestInit & { host?: string } = {}) => {
  const { host, headers, ...rest } = init;
  const merged = new Headers(headers);
  if (host && !merged.has("host")) {
    merged.set("host", host);
  }
  return reads.request(
    new Request(`http://${host ?? `127.0.0.1:${LOCAL_PORT}`}${path}`, {
      ...rest,
      headers: merged,
    })
  );
};

test("host-update-local-gate: before an update's write boundary only its progress answers on the local port", async () => {
  const gated = createStatusReads(() => Promise.resolve(null), {
    isBeforeBoundary: () => true,
    port: LOCAL_PORT,
    readIntegrations: readFastIntegrations,
  });
  const ask = async (path: string, method = "GET") => {
    const answer = await gated.request(
      `http://127.0.0.1:${LOCAL_PORT}${path}`,
      { headers: { host: `127.0.0.1:${LOCAL_PORT}` }, method }
    );
    return answer.status;
  };
  expect(await ask("/status/migration")).toBe(200);
  for (const [path, method] of [
    ["/status/integrations", "GET"],
    ["/status/settings", "GET"],
    ["/status/settings", "POST"],
    ["/status/embedder", "POST"],
    ["/network/sign-in", "POST"],
    ["/web-address", "POST"],
  ] as const) {
    expect([path, await ask(path, method)]).toEqual([path, 503]);
  }
});

test("the app's local routes open with the local key, loopback Host, and no Origin only", async () => {
  const key = localKey();
  const as = (token: string, path = "/status/integrations") =>
    req(path, { headers: { authorization: `Bearer ${token}` } });

  const ok = await as(key);
  expect([ok.status, await ok.json()]).toStrictEqual([
    200,
    expect.arrayContaining([expect.objectContaining({ id: "ai" })]),
  ]);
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
  expect([(await as(key, "/")).status, (await req("/")).status]).toStrictEqual([
    404, 401,
  ]);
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

  const rejected = (failure: Error): Response | Promise<Response> =>
    createStatusReads(keyRefusal(), {
      port: LOCAL_PORT,
      signIn: () => Promise.reject(failure),
    }).request(`http://127.0.0.1:${LOCAL_PORT}/network/sign-in`, {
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

test("POST /sign-in/use takes only the local key on loopback, a card id and one of open or save, and is absent on the public port", async () => {
  const key = localKey();
  const kept: unknown[] = [];
  const seen: unknown[] = [];
  const reading = createStatusReads(keyRefusal(), {
    port: LOCAL_PORT,
    readIntegrations: readFastIntegrations,
    readKept: (use) => {
      kept.push(use);
      return Promise.reject(notDone("no sign-in is kept there"));
    },
    readSite: (use) => {
      seen.push(use);
      return Promise.resolve({
        links: [],
        text: "Bills",
        title: "Bills",
        truncated: false,
        url: "https://portal.example.com/bills",
      });
    },
  });
  const post = (
    body: unknown,
    headers: Record<string, string> = { authorization: `Bearer ${key}` },
    host = `127.0.0.1:${LOCAL_PORT}`
  ) =>
    reading.request(
      new Request(`http://${host}/sign-in/use`, {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json", host, ...headers },
        method: "POST",
      })
    );
  const ref = "dec_0123456789ab";
  const ok = await post({ open: "https://portal.example.com/bills", ref });
  expect([ok.status, await ok.json()]).toStrictEqual([
    200,
    expect.objectContaining({
      page: expect.objectContaining({ text: "Bills" }),
    }),
  ]);
  const statuses = [
    (await post({ ref }, {})).status,
    (
      await post(
        { ref },
        {
          authorization: `Bearer ${key}`,
          origin: `http://127.0.0.1:${LOCAL_PORT}`,
        }
      )
    ).status,
    (
      await post(
        { ref },
        { authorization: `Bearer ${key}` },
        `rebind.example:${LOCAL_PORT}`
      )
    ).status,
    (
      await post({
        open: "https://portal.example.com/a",
        ref,
        save: "https://portal.example.com/b",
      })
    ).status,
    (await post({ ref: "../../etc" })).status,
    (await post({ extra: true, ref })).status,
    (
      await post({
        act: { kind: "click", ref: "e1" },
        open: "https://portal.example.com/a",
        ref,
      })
    ).status,
    (await post({ act: { kind: "click", ref: "bad-ref" }, ref })).status,
    (
      await post({
        act: { kind: "type", ref: "e1", text: "x".repeat(2001) },
        ref,
      })
    ).status,
    (await post({ act: { kind: "click", ref: "e1" }, ref })).status,
  ];
  expect(statuses).toStrictEqual([
    401, 403, 403, 400, 400, 400, 400, 400, 400, 200,
  ]);
  expect(seen).toHaveLength(2);
  // A kept sign-in's read names its assignment and one page or file, never a card or an act.
  const page = "https://portal.example.com/bills";
  const asKept = { assignment: "asg_1", open: page };
  const refused = await post(asKept);
  expect([refused.status, await refused.json()]).toStrictEqual([
    400,
    { error: "Not done: no sign-in is kept there" },
  ]);
  const badKept = [
    { assignment: "asg_1" },
    { ...asKept, save: page },
    { ...asKept, ref },
    { ...asKept, act: { kind: "click", ref: "e1" } },
  ];
  for (const body of badKept) {
    expect((await post(body)).status).toBe(400);
  }
  expect((await post(asKept, {})).status).toBe(401);
  expect(kept).toStrictEqual([asKept]);
  const pub = await publicPortRoutes(undefined).request(
    new Request("http://127.0.0.1:46200/sign-in/use", {
      body: JSON.stringify({ ref }),
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  expect(pub.status).not.toBe(200);
});

test("POST /browser/use takes only the local key and a whole use, says why one failed, and is absent on the public port", async () => {
  const key = localKey();
  const seen: unknown[] = [];
  const reading = createStatusReads(keyRefusal(), {
    browse: (use) => {
      seen.push(use);
      return use.kind === "back"
        ? Promise.reject(new Error("start again"))
        : Promise.resolve({ text: "session: web_0123456789abcdef" });
    },
    port: LOCAL_PORT,
    readIntegrations: readFastIntegrations,
  });
  const requestOf = (body: unknown, headers: Record<string, string>) =>
    new Request(`http://127.0.0.1:${LOCAL_PORT}/browser/use`, {
      body: JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        host: `127.0.0.1:${LOCAL_PORT}`,
        ...headers,
      },
      method: "POST",
    });
  const auth = { authorization: `Bearer ${key}` };
  const post = (body: unknown, headers: Record<string, string> = auth) =>
    reading.request(requestOf(body, headers));
  const id = "web_0123456789abcdef";
  const start = { kind: "start", url: "https://example.com/" };
  const ok = await post(start);
  expect([ok.status, await ok.json()]).toStrictEqual([
    200,
    { text: "session: web_0123456789abcdef" },
  ]);
  const failed = await post({ id, kind: "back" });
  expect([failed.status, await failed.json()]).toStrictEqual([
    400,
    { error: "start again" },
  ]);
  const refused = [
    await post(start, {}),
    await post(start, { ...auth, origin: "https://example.com" }),
    await post({ kind: "start", url: "file:///etc/passwd" }),
    await post({ id: "../x", kind: "look" }),
    await post({ id, kind: "click", ref: "//button" }),
    await post({ id, kind: "evaluate", script: "1" }),
  ];
  expect(refused.map((r) => r.status)).toStrictEqual([
    401, 403, 400, 400, 400, 400,
  ]);
  expect(seen).toHaveLength(2);
  const pub = await publicPortRoutes(undefined).request(requestOf(start, auth));
  expect(pub.status).not.toBe(200);
});

test("S6 /status/handoffs routes require local key, loopback Host, no Origin, and are absent on the public port", async () => {
  const key = localKey();
  const auth = { authorization: `Bearer ${key}` };
  const jsonAuth = { ...auth, "content-type": "application/json" };
  const sample = {
    acknowledgedAt: null,
    action: {
      kind: "setup-page" as const,
      page: "backup" as const,
    },
    id: "setup:backup",
    requestedAt: "2026-12-18T14:00:00.000Z",
    title: "Set up backup",
  };
  const opened: string[] = [];
  const acked: string[] = [];
  const cleared: string[] = [];
  const app = createStatusReads(keyRefusal(), {
    handoffOps: {
      ack: (ids) => {
        acked.push(...ids);
        return [{ ...sample, acknowledgedAt: "2026-12-18T14:00:01.000Z" }];
      },
      clear: (id) => {
        cleared.push(id);
        return true;
      },
      open: (id) => {
        opened.push(id);
        return Promise.resolve({ id, opened: "setup-page" as const });
      },
      read: () => Promise.resolve({ handoffs: [sample], version: "v1" }),
    },
    port: LOCAL_PORT,
    readIntegrations: readFastIntegrations,
  });
  const call = (path: string, init: RequestInit = {}) =>
    app.request(new Request(`http://127.0.0.1:${LOCAL_PORT}${path}`, init));

  expect((await call("/status/handoffs")).status).toBe(401);
  expect(
    (
      await call("/status/handoffs", {
        headers: { ...auth, origin: "https://evil.example" },
      })
    ).status
  ).toBe(403);

  const list = await call("/status/handoffs", { headers: auth });
  expect(list.status).toBe(200);
  expect(await list.json()).toStrictEqual({
    handoffs: [sample],
    version: "v1",
  });

  const ackRes = await call("/status/handoffs/ack", {
    body: JSON.stringify({ ids: [sample.id] }),
    headers: jsonAuth,
    method: "POST",
  });
  expect(ackRes.status).toBe(200);
  expect(acked).toStrictEqual([sample.id]);

  const openRes = await call("/status/handoffs/open", {
    body: JSON.stringify({ id: sample.id }),
    headers: jsonAuth,
    method: "POST",
  });
  expect(openRes.status).toBe(200);
  expect(opened).toStrictEqual([sample.id]);

  const dismissRes = await call("/status/handoffs/dismiss", {
    body: JSON.stringify({ id: sample.id }),
    headers: jsonAuth,
    method: "POST",
  });
  expect(dismissRes.status).toBe(200);
  expect(cleared).toStrictEqual([sample.id]);

  const pub = await publicPortRoutes(undefined).request(
    new Request("http://127.0.0.1:46200/status/handoffs", { headers: auth })
  );
  expect(pub.status).toBe(404);
});

test("POST /network/sign-in streams live stages as NDJSON and aborts server work when the HTTP client disconnects", async () => {
  const key = localKey();
  let abortedOnServer = false;
  const serverStarted = Promise.withResolvers<void>();
  const serverAborted = Promise.withResolvers<void>();

  // Use a real loopback Bun.serve socket so client TCP disconnect triggers Hono/Bun abort end-to-end.
  const srv = Bun.serve({
    fetch: (request) => {
      const boundApp = createStatusReads(keyRefusal(), {
        port: srv.port,
        signIn: async (input, _report, _deps, opts) => {
          if (input.network === "whatsapp") {
            opts?.onStage?.("installing_python");
            serverStarted.resolve();
            await new Promise<void>((_resolve, reject) => {
              opts?.signal?.addEventListener(
                "abort",
                () => {
                  abortedOnServer = true;
                  serverAborted.resolve();
                  reject(
                    Object.assign(new Error("aborted"), { name: "AbortError" })
                  );
                },
                { once: true }
              );
            });
          }
          opts?.onStage?.("starting_server");
          opts?.onStage?.("starting_login");
          return { network: input.network, status: "done" as const };
        },
      });
      return boundApp.fetch(request);
    },
    hostname: "127.0.0.1",
    port: 0,
  });

  try {
    // 1. Streaming happy path delivers ordered stage lines followed by the final reply.
    const okRes = await fetch(`http://127.0.0.1:${srv.port}/network/sign-in`, {
      body: JSON.stringify({ network: "line" }),
      headers: {
        accept: "application/x-ndjson",
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      method: "POST",
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("content-type")).toContain("application/x-ndjson");
    const lines: unknown[] = (await okRes.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as unknown);
    expect(lines).toStrictEqual([
      { stage: "starting_server" },
      { stage: "starting_login" },
      { network: "line", status: "done" },
    ]);

    // 2. Client disconnect mid-NDJSON-stream cancels the underlying server AbortSignal immediately.
    const clientAc = new AbortController();
    const cancelRes = await fetch(
      `http://127.0.0.1:${srv.port}/network/sign-in`,
      {
        body: JSON.stringify({ network: "whatsapp" }),
        headers: {
          accept: "application/x-ndjson",
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        method: "POST",
        signal: clientAc.signal,
      }
    );
    await serverStarted.promise;
    const reader = cancelRes.body?.getReader();
    const firstChunk = await reader?.read();
    expect(new TextDecoder().decode(firstChunk?.value)).toContain(
      '"installing_python"'
    );
    await reader?.cancel();
    clientAc.abort();
    await Promise.race([
      serverAborted.promise,
      Bun.sleep(2000).then(() => {
        throw new Error("server sign-in signal did not abort on disconnect");
      }),
    ]);
    expect(abortedOnServer).toBe(true);

    // 3. NDJSON requests remain gated by local key + no Origin.
    const unauth = await fetch(`http://127.0.0.1:${srv.port}/network/sign-in`, {
      body: JSON.stringify({ network: "line" }),
      headers: {
        accept: "application/x-ndjson",
        "content-type": "application/json",
      },
      method: "POST",
    });
    expect(unauth.status).toBe(401);
  } finally {
    await srv.stop(true);
  }
});

test("GET and POST /status/embedder require local key, loopback Host, no Origin, and route Pause/Resume through tap gate", async () => {
  const { setSettings, settings } = await import("../../core/settings");
  const before = settings().search;
  try {
    setSettings({ search: { semanticModel: true } });
    const key = localKey();
    const reading = createStatusReads(keyRefusal(), {
      port: LOCAL_PORT,
      readEmbedder: () => ({
        downloadedBytes:
          settings().search?.semanticModel === false ? 0 : 120_000_000,
        state:
          settings().search?.semanticModel === false
            ? "disabled"
            : "downloading",
        totalBytes: 333_590_944,
      }),
      readIntegrations: readFastIntegrations,
    });
    const ok = await reading.request(
      new Request(`http://127.0.0.1:${LOCAL_PORT}/status/embedder`, {
        headers: {
          authorization: `Bearer ${key}`,
          host: `127.0.0.1:${LOCAL_PORT}`,
        },
      })
    );
    expect([ok.status, await ok.json()]).toStrictEqual([
      200,
      {
        downloadedBytes: 120_000_000,
        state: "downloading",
        totalBytes: 333_590_944,
      },
    ]);

    const pause = await reading.request(
      new Request(`http://127.0.0.1:${LOCAL_PORT}/status/embedder`, {
        body: JSON.stringify({ enabled: false }),
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          host: `127.0.0.1:${LOCAL_PORT}`,
        },
        method: "POST",
      })
    );
    expect([pause.status, await pause.json()]).toStrictEqual([
      200,
      { downloadedBytes: 0, state: "disabled", totalBytes: 333_590_944 },
    ]);
    expect(settings().search?.semanticModel).toBe(false);

    const resume = await reading.request(
      new Request(`http://127.0.0.1:${LOCAL_PORT}/status/embedder`, {
        body: JSON.stringify({ enabled: true }),
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          host: `127.0.0.1:${LOCAL_PORT}`,
        },
        method: "POST",
      })
    );
    expect(resume.status).toBe(200);
    expect(settings().search?.semanticModel).toBe(true);

    const badBody = await reading.request(
      new Request(`http://127.0.0.1:${LOCAL_PORT}/status/embedder`, {
        body: JSON.stringify({ enabled: "no", extra: 1 }),
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          host: `127.0.0.1:${LOCAL_PORT}`,
        },
        method: "POST",
      })
    );
    expect(badBody.status).toBe(400);

    const unauth = await reading.request(
      new Request(`http://127.0.0.1:${LOCAL_PORT}/status/embedder`, {
        headers: { host: `127.0.0.1:${LOCAL_PORT}` },
      })
    );
    expect(unauth.status).toBe(401);
    const crossOrigin = await reading.request(
      new Request(`http://127.0.0.1:${LOCAL_PORT}/status/embedder`, {
        body: JSON.stringify({ enabled: false }),
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          host: `127.0.0.1:${LOCAL_PORT}`,
          origin: `http://127.0.0.1:${LOCAL_PORT}`,
        },
        method: "POST",
      })
    );
    expect(crossOrigin.status).toBe(403);
    const pub = await publicPortRoutes(undefined).request(
      new Request("http://127.0.0.1:46200/status/embedder", {
        body: JSON.stringify({ enabled: false }),
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        method: "POST",
      })
    );
    expect(pub.status).not.toBe(200);
  } finally {
    setSettings({ search: before ?? null });
  }
});

test("the activity routes open to the app on this computer alone, and refuse a bad ask in words", async () => {
  const auth = { authorization: `Bearer ${localKey()}` };
  const paths = [
    "/status/activity?day=2026-10-16",
    "/status/activity/events",
    "/status/activity/content?id=unit_aaaaaaaaaaaa",
  ];
  const statusesOf = async (init: Parameters<typeof req>[1]) => {
    const all = await Promise.all(paths.map(async (p) => await req(p, init)));
    return all.map((r) => r.status);
  };
  expect(await statusesOf({ headers: auth })).toStrictEqual([200, 200, 200]);
  expect(await statusesOf({})).toStrictEqual([401, 401, 401]);
  // A paired app's or an agent's bearer is not the local key.
  expect(
    await statusesOf({ headers: { authorization: "Bearer trn_made_up" } })
  ).toStrictEqual([401, 401, 401]);
  expect(
    await statusesOf({ headers: { ...auth, origin: "https://evil.example" } })
  ).toStrictEqual([403, 403, 403]);
  expect(
    await statusesOf({ headers: auth, host: `evil.example:${LOCAL_PORT}` })
  ).toStrictEqual([403, 403, 403]);
  const pub = publicPortRoutes(undefined);
  for (const p of paths) {
    const res = await pub.request(
      new Request(`http://127.0.0.1:46200${p}`, { headers: auth })
    );
    expect(res.status).toBe(404);
  }
  const bad = await Promise.all(
    [
      "/status/activity?day=yesterday",
      "/status/activity/events?cursor=nonsense",
      "/status/activity/events?layer=other",
      "/status/activity/content?id=matter_a",
      "/status/activity/content",
    ].map(async (p) => await req(p, { headers: auth }))
  );
  expect(bad.map((r) => r.status)).toStrictEqual([400, 400, 400, 404, 400]);
});

test("agent-service-blocked-by-matter-rows: the agent service gets the running matters and his situation from the gateway's local route, by the local key alone", async () => {
  expect((await req("/running-matters")).status).toBe(401);
  expect((await req("/owner-situation")).status).toBe(401);
  expect((await req("/latest-messages", { method: "POST" })).status).toBe(401);
  const postedBodies: string[] = [];
  const gateway = Bun.serve({
    fetch: async (r) => {
      const body = r.method === "POST" ? await r.text() : undefined;
      if (
        r.method === "POST" &&
        new URL(r.url).pathname === "/latest-messages"
      ) {
        postedBodies.push(body ?? "");
      }
      return await req(new URL(r.url).pathname, {
        body,
        headers: {
          authorization: r.headers.get("authorization") ?? "",
          ...(r.headers.has("content-type")
            ? { "content-type": r.headers.get("content-type") ?? "" }
            : {}),
        },
        method: r.method,
      });
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  seedMatterEvents([
    {
      at: new Date().toISOString(),
      goal: "Gran has her watch back",
      id: "matter_aaaaaaaaaaaa",
      matterKey: "matter_aaaaaaaaaaaa",
      title: "Mend Gran's watch",
    },
  ]);
  const posted = spyOn(Worker.prototype, "postMessage");
  try {
    const url = new URL("/running-matters", gateway.url).href;
    const [{ matters }] = await Promise.all([
      callRunningMatters(url),
      callRunningMatters(url),
    ]);
    // gateway-frozen-by-matter-rows (23 Dec 2026): read on the gateway's own thread, his mic's first words waited 2 to 4 s.
    // One worker read answers both asks.
    expect(posted).toHaveBeenCalledTimes(1);
    const rows = await readMatterRowsNow();
    expect(matters.map((m) => m.id)).toEqual(["matter_aaaaaaaaaaaa"]);
    expect(matters.map((m) => m.id)).toEqual(rows.matters.map((m) => m.id));
    const [listed, missing] = await Promise.allSettled([
      callMatterList({ state: "open" }, url),
      callMatterList({ state: "running", project: "unknown-project" }, url),
    ]);
    expect(listed).toMatchObject({
      status: "fulfilled",
      value: [{ id: "matter_aaaaaaaaaaaa" }],
    });
    expect(missing.status).toBe("rejected");
    // No situation written yet: nothing to tell.
    expect(
      await callOwnerSituation(new URL("/owner-situation", gateway.url).href)
    ).toEqual({ built: "", text: "" });
    const latestMod = await import("../messaging/latest-messages");
    const latestSpy = spyOn(latestMod, "latestMessagesOf");
    try {
      const latest = await callLatestMessages(
        { "chat:whatsapp|test": "m1" },
        new URL("/latest-messages", gateway.url).href
      );
      expect(latest.more).toBe(0);
      expect(Array.isArray(latest.chats)).toBe(true);
      expect(postedBodies).toEqual([
        JSON.stringify({ known: { "chat:whatsapp|test": "m1" } }),
      ]);
      expect(latestSpy).toHaveBeenCalledWith(expect.anything(), {
        known: { "chat:whatsapp|test": "m1" },
      });
    } finally {
      latestSpy.mockRestore();
    }
  } finally {
    posted.mockRestore();
    await gateway.stop(true);
  }
});

test("Life's window: its three reads open to the app on this computer alone, and refuse a bad ask", async () => {
  const paths = [
    "/status/overview",
    "/status/overview/activity?layer=memory",
    "/status/overview/words?id=unit_000000000000",
  ];
  const authorization = `Bearer ${localKey()}`;
  for (const path of paths) {
    // No key; a paired app's or an agent's token; a website; a rebound name.
    const asks: Parameters<typeof req>[1][] = [
      {},
      { headers: { authorization: "Bearer trn_made_up" } },
      { headers: { authorization, origin: "https://evil.example" } },
      { headers: { authorization }, host: `evil.example:${LOCAL_PORT}` },
    ];
    const refused = await Promise.all(
      asks.map(async (init) => (await req(path, init)).status)
    );
    expect(refused).toEqual([401, 401, 403, 403]);
    // On the port the phone, paired apps and agents reach, only the paired Mac app's sign-in opens it
    // (`mac-overview-routes.ts`): the local key is refused there.
    expect(
      (
        await publicPortRoutes(undefined).request(
          `http://life.example${path}`,
          {
            headers: { authorization },
          }
        )
      ).status
    ).toBe(401);
  }
  const ask = async (path: string) =>
    (await req(path, { headers: { authorization } })).status;
  expect(await ask("/status/overview/activity?layer=all")).toBe(400);
  expect(await ask("/status/overview/words")).toBe(400);
  expect(await ask("/status/overview/words?id=matter_1")).toBe(404);
  expect(await ask("/status/overview/activity?layer=full")).toBe(200);
});

test("owner-situation includes nonempty recent sleep and updates text even when the narrative timestamp stays the same", async () => {
  const prevSources = settings().sources;
  const prevVoice = settings().voice;
  const prevToken = process.env.VOICE_TOKEN;
  const now = clock().getTime();
  const narrativeBuilt = iso(now - 6 * HOUR);
  const night = {
    endAt: iso(now - 3 * HOUR),
    id: "night-1",
    kind: "sleep",
    seq: 1,
    stage: "core",
    startAt: iso(now - 10 * HOUR),
  };
  const nap = {
    endAt: iso(now - 35 * MIN),
    id: "nap-1",
    kind: "sleep",
    seq: 2,
    stage: "asleep",
    startAt: iso(now - HOUR),
  };
  let measurements: (typeof night | typeof nap)[] = [night];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (input: string | URL | Request) => {
        const raw =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        const after = Number(new URL(raw).searchParams.get("after"));
        return Promise.resolve(
          Response.json({
            measurements: measurements.filter((m) => m.seq > after),
          })
        );
      },
      { preconnect: globalThis.fetch.preconnect }
    )
  );
  const OwnerSituation = z.object({ built: z.string(), text: z.string() });

  try {
    setSettings({
      sources: [...new Set([...prevSources, "apple-health" as const])],
      voice: { url: "https://voice.example" },
    });
    process.env.VOICE_TOKEN = "made-up-device-token";
    writeJson(situationPath(OWNER), {
      built: narrativeBuilt,
      inputs: "0123456789abcdef",
      madeBy: {
        engine: "claude",
        model: "m",
        prompt: promptNameOf("memory-owner-situation.v2"),
        run: "r",
      },
      parts: [{ cites: [OWNER], markdown: "You are in Lyon." }],
      schemaVersion: 2,
      shown: [],
      subject: OWNER,
    });
    await syncAppleHealth(WATCH);

    const headers = { authorization: `Bearer ${localKey()}` };
    const firstResp = await req("/owner-situation", { headers });
    expect(firstResp.status).toBe(200);
    const first = OwnerSituation.parse(await firstResp.json());
    expect(first.built).not.toBe("");
    expect(first.text).toContain("You are in Lyon.");
    expect(first.text).toContain("Apple Health sleep records");
    expect(first.text).toContain("slept 7 h (core 7 h)");

    // Sync a later nap without rebuilding the owner situation narrative.
    measurements = [night, nap];
    await syncAppleHealth(WATCH);

    const secondResp = await req("/owner-situation", { headers });
    expect(secondResp.status).toBe(200);
    const second = OwnerSituation.parse(await secondResp.json());
    expect(second.built).toBe(first.built);
    expect(second.text).not.toBe(first.text);
    expect(second.text).toContain("You are in Lyon.");
    expect(second.text).toContain("slept 7 h (core 7 h)");
    expect(second.text).toContain("slept 25 min");
  } finally {
    fetchSpy.mockRestore();
    setSettings({ sources: prevSources, voice: prevVoice ?? null });
    if (prevToken === undefined) {
      delete process.env.VOICE_TOKEN;
    } else {
      process.env.VOICE_TOKEN = prevToken;
    }
    rmSync(situationPath(OWNER), { force: true });
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(`${copyPathOf(WATCH)}${suffix}`, { force: true });
    }
  }
});

test("GET and POST /status/settings serve SettingsView, enforce tap confirmation, validate inputs, and require local admission", async () => {
  const prevPreferences = settings().preferences;
  const prevReporting = settings().reporting;
  const key = localKey();
  const auth = { authorization: `Bearer ${key}` };
  const jsonAuth = { ...auth, "content-type": "application/json" };
  const postRaw = (
    body: string,
    headers: Record<string, string> = jsonAuth,
    host?: string
  ) =>
    req("/status/settings", {
      body,
      headers,
      host,
      method: "POST",
    });
  const post = (
    body: unknown,
    headers: Record<string, string> = jsonAuth,
    host?: string
  ) => postRaw(JSON.stringify(body), headers, host);

  try {
    // 1. GET /status/settings requires local key, loopback Host, no Origin, and is absent on the public port.
    expect((await req("/status/settings")).status).toBe(401);
    expect(
      (
        await req("/status/settings", {
          headers: { ...auth, origin: "https://evil.example" },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await req("/status/settings", {
          headers: auth,
          host: `evil.example:${LOCAL_PORT}`,
        })
      ).status
    ).toBe(403);
    const pubGet = await publicPortRoutes(undefined).request(
      new Request("http://127.0.0.1:46200/status/settings", { headers: auth })
    );
    expect(pubGet.status).toBe(404);

    // 2. GET /status/settings returns SettingsView with sections, settings, and info.
    const SettingsView = z.object({
      sections: z.array(z.object({ id: z.string(), title: z.string() })),
      settings: z.array(
        z.object({
          info: z
            .object({
              default: z.string(),
              effect: z.string(),
              title: z.string(),
              what: z.string(),
            })
            .optional(),
          key: z.string(),
        })
      ),
    });
    const ErrorBody = z.object({ error: z.string() });
    const viewRes = await req("/status/settings", { headers: auth });
    expect(viewRes.status).toBe(200);
    const view = SettingsView.parse(await viewRes.json());
    expect(view.sections.length).toBeGreaterThan(0);
    expect(view.settings.length).toBeGreaterThan(0);
    const interruptRow = view.settings.find(
      (s) => s.key === "preferences.minInterruptImpact"
    );
    expect(interruptRow?.info?.title).toBe("Interrupt level");
    expect(interruptRow?.info?.what.length).toBeGreaterThan(0);

    // 3. Valid non-guarded setting change succeeds (200 { ok: true, results }) and persists.
    const nonGuarded = await post({
      changes: [{ key: "preferences.minInterruptImpact", value: "high" }],
    });
    expect(nonGuarded.status).toBe(200);
    expect(await nonGuarded.json()).toStrictEqual({
      ok: true,
      results: [
        {
          default: "medium",
          key: "preferences.minInterruptImpact",
          value: "high",
        },
      ],
    });
    expect(settings().preferences?.minInterruptImpact).toBe("high");

    // 4. Guarded setting without confirmed: true is refused with the real settings-gate.ts message.
    setSettings({ reporting: { ...prevReporting, diagnostics: false } });
    const unconfirmed = await post({
      changes: [{ key: "reporting.diagnostics", value: true }],
    });
    expect(unconfirmed.status).toBe(400);
    const unconfirmedBody = ErrorBody.parse(await unconfirmed.json());
    expect(unconfirmedBody.error).toContain("reporting.diagnostics");
    expect(unconfirmedBody.error).toContain('needs his "Are you sure?"');
    expect(settings().reporting?.diagnostics).toBe(false);

    // 5. Guarded setting with confirmed: true succeeds (200) and persists.
    const confirmed = await post({
      changes: [{ key: "reporting.diagnostics", value: true }],
      confirmed: true,
    });
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toStrictEqual({
      ok: true,
      results: [
        {
          default: false,
          key: "reporting.diagnostics",
          value: true,
        },
      ],
    });
    expect(Array.isArray(settings().reporting?.diagnostics)).toBe(true);

    // 6. Validation & refusal cases.
    // Missing local key -> 401
    expect(
      (
        await post(
          {
            changes: [{ key: "preferences.minInterruptImpact", value: "low" }],
          },
          { "content-type": "application/json" }
        )
      ).status
    ).toBe(401);
    // Omitted value -> 400 (cannot silently reset a setting to default)
    const omittedValue = await post({
      changes: [{ key: "preferences.minInterruptImpact" }],
    });
    expect(omittedValue.status).toBe(400);
    expect(settings().preferences?.minInterruptImpact).toBe("high");
    // Empty changes -> 400
    expect((await post({ changes: [] })).status).toBe(400);
    // >20 changes -> 400
    expect(
      (
        await post({
          changes: Array.from({ length: 21 }, () => ({
            key: "preferences.minInterruptImpact",
            value: "high",
          })),
        })
      ).status
    ).toBe(400);
    // Malformed JSON -> 400
    expect((await postRaw("{not valid json")).status).toBe(400);
    // Unknown top-level key -> 400
    expect(
      (
        await post({
          changes: [{ key: "preferences.minInterruptImpact", value: "high" }],
          extra: true,
        })
      ).status
    ).toBe(400);
    // Unknown setting key -> 400 with real refusal message
    const unknownKey = await post({
      changes: [{ key: "definitely.not.a.real.setting", value: true }],
    });
    expect(unknownKey.status).toBe(400);
    const unknownKeyBody = ErrorBody.parse(await unknownKey.json());
    expect(unknownKeyBody.error).toContain(
      "Not done: no setting `definitely.not.a.real.setting`"
    );
  } finally {
    setSettings({
      preferences: prevPreferences ?? null,
      reporting: prevReporting ?? null,
    });
  }
});

test("POST /events/wait enforces local admission, validates body, supports wait:0 cursor init, aborts cleanly on socket disconnect, and is absent on public port", async () => {
  const key = localKey();
  const auth = {
    authorization: `Bearer ${key}`,
    "content-type": "application/json",
  };
  let boundary = false;
  const app = createStatusReads(keyRefusal(), {
    isBeforeBoundary: () => boundary,
    port: LOCAL_PORT,
    readIntegrations: readFastIntegrations,
  });
  const req = (body: string, headers: Record<string, string> = auth) =>
    new Request(`http://127.0.0.1:${LOCAL_PORT}/events/wait`, {
      body,
      headers,
      method: "POST",
    });

  // Auth, Origin, Host, 413 body limit, migration boundary (503), and public-port absence.
  expect(
    (
      await app.request(
        req(JSON.stringify({ name: "message.received", wait: 0 }), {
          "content-type": "application/json",
        })
      )
    ).status
  ).toBe(401);
  expect(
    (
      await app.request(
        req(JSON.stringify({ name: "message.received", wait: 0 }), {
          ...auth,
          origin: "https://evil.example",
        })
      )
    ).status
  ).toBe(403);
  expect(
    (
      await app.request(
        new Request(`http://example.com/events/wait`, {
          body: JSON.stringify({ name: "message.received", wait: 0 }),
          headers: auth,
          method: "POST",
        })
      )
    ).status
  ).toBe(403);
  expect(
    (
      await app.request(
        req(JSON.stringify({ name: "x".repeat(300_000), wait: 0 }))
      )
    ).status
  ).toBe(413);
  boundary = true;
  expect(
    (
      await app.request(
        req(JSON.stringify({ name: "message.received", wait: 0 }))
      )
    ).status
  ).toBe(503);
  boundary = false;
  const pub = await publicPortRoutes(undefined).request(
    req(JSON.stringify({ name: "message.received", wait: 0 }))
  );
  expect(pub.status).not.toBe(200);

  // Strict schema & protocol validation -> 400.
  expect((await app.request(req("{bad json"))).status).toBe(400);
  expect(
    (
      await app.request(
        req(JSON.stringify({ extra: 1, name: "message.received", wait: 0 }))
      )
    ).status
  ).toBe(400);
  expect(
    (await app.request(req(JSON.stringify({ name: "no.such.event", wait: 0 }))))
      .status
  ).toBe(400);

  // wait: 0 returns an initial cursor immediately without holding.
  const pollSpy = spyOn(events, "pollMessagesReceived").mockResolvedValueOnce({
    cursor: "cur_init",
    events: [],
    hasMore: false,
    nextPollMs: 1000,
    resultType: "complete",
    truncated: false,
  });
  try {
    const initRes = await app.request(
      req(JSON.stringify({ name: "message.received", wait: 0 }))
    );
    expect(initRes.status).toBe(200);
    expect(await initRes.json()).toMatchObject({
      cursor: "cur_init",
      events: [],
    });
  } finally {
    pollSpy.mockRestore();
  }

  // Real HTTP server socket disconnect aborts a stalled wait and frees capacity immediately.
  const releases: (() => void)[] = [];
  const pollStarted = Promise.withResolvers<void>();
  const stalledSpy = spyOn(events, "pollMessagesReceived").mockImplementation(
    () => {
      pollStarted.resolve();
      return new Promise((resolve) => {
        releases.push(() =>
          resolve({
            cursor: "cur_done",
            events: [],
            hasMore: false,
            nextPollMs: 1000,
            resultType: "complete",
            truncated: false,
          })
        );
      });
    }
  );
  let boundPort = LOCAL_PORT;
  let serverDone: Promise<Response> | undefined;
  const srv = Bun.serve({
    fetch: (r) => {
      const res = createStatusReads(keyRefusal(), {
        port: boundPort,
        readIntegrations: readFastIntegrations,
      }).fetch(r);
      serverDone ??= Promise.resolve(res);
      return res;
    },
    hostname: "127.0.0.1",
    idleTimeout: 0,
    port: 0,
  });
  boundPort = srv.port ?? LOCAL_PORT;
  try {
    const ac = new AbortController();
    const pending = fetch(`http://127.0.0.1:${boundPort}/events/wait`, {
      body: JSON.stringify({ cursor: "cur_init", name: "message.received" }),
      headers: auth,
      method: "POST",
      signal: ac.signal,
    }).catch(() => null);
    await pollStarted.promise;
    const t0 = performance.now();
    ac.abort();
    await pending;
    expect((await serverDone)?.status).toBe(204);
    expect(performance.now() - t0).toBeLessThan(2000);
    // Subsequent wait: 0 still succeeds cleanly.
    stalledSpy.mockResolvedValueOnce({
      cursor: "cur_next",
      events: [],
      hasMore: false,
      nextPollMs: 1000,
      resultType: "complete",
      truncated: false,
    });
    const after = await fetch(`http://127.0.0.1:${boundPort}/events/wait`, {
      body: JSON.stringify({ name: "message.received", wait: 0 }),
      headers: auth,
      method: "POST",
    });
    expect(after.status).toBe(200);
    expect(await after.json()).toMatchObject({ cursor: "cur_next" });
  } finally {
    for (const release of releases) {
      release();
    }
    stalledSpy.mockRestore();
    await srv.stop(true);
  }
});
