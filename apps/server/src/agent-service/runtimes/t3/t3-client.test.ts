import { expect, spyOn, test } from "bun:test";

import { z } from "zod";

import type { T3Socket } from "./t3-client";
import { T3CallFailed, t3ClientOf } from "./t3-client";
import { REAL_T3_SERVER_DEPS } from "./t3-server";

// Life's T3 client over a scripted server: its sign-in, its RPC frames, a refusal, a lost socket (calls fail, never
// retried) and a followed thread resuming after its last sequence on the next socket. No network.

/** A scripted server: HTTP answers for sign-in and tickets, and each socket the client opens. */
function fakeServer() {
  const sockets: (T3Socket & {
    sent: Record<string, unknown>[];
    frame: (f: unknown) => void;
  })[] = [];
  const posts: string[] = [];
  const deps = {
    fetch: (url: string) => {
      posts.push(new URL(url).pathname);
      return Promise.resolve(
        Response.json(
          url.endsWith("/oauth/token")
            ? { access_token: "access" }
            : { ticket: "ticket" }
        )
      );
    },
    now: () => 0,
    openSocket: () => {
      const sent: Record<string, unknown>[] = [];
      const s: T3Socket & {
        sent: Record<string, unknown>[];
        frame: (f: unknown) => void;
      } = {
        close: () => s.onclose?.({}),
        frame: (f: unknown) => s.onmessage?.({ data: JSON.stringify(f) }),
        onclose: null,
        onerror: null,
        onmessage: null,
        onopen: null,
        readyState: 1,
        send: (d: string) => {
          sent.push(z.record(z.string(), z.unknown()).parse(JSON.parse(d)));
        },
        sent,
      };
      sockets.push(s);
      queueMicrotask(() => s.onopen?.({}));
      return s;
    },
  };
  return { deps, posts, sockets };
}

const settle = () => Bun.sleep(1);

test("a call is a Request on the socket and its Exit is its answer; a Failure is a refusal", async () => {
  const f = fakeServer();
  const c = t3ClientOf({ bootstrapSecret: "s", url: "http://t3.test" }, f.deps);
  const answer = c.dispatch({ threadId: "t", type: "thread.stop" });
  await settle();
  const sent = f.sockets[0]?.sent[0];
  expect(sent).toMatchObject({
    _tag: "Request",
    payload: { threadId: "t", type: "thread.stop" },
    tag: "orchestration.dispatchCommand",
  });
  f.sockets[0]?.frame({
    _tag: "Exit",
    exit: { _tag: "Success", value: { sequence: 3 } },
    requestId: sent?.id,
  });
  expect(await answer).toEqual({ sequence: 3 });
  const refused = c.dispatch({ type: "x" });
  await settle();
  f.sockets[0]?.frame({
    _tag: "Exit",
    exit: { _tag: "Failure", cause: "no" },
    requestId: f.sockets[0].sent[1]?.id,
  });
  await expect(refused).rejects.toMatchObject({ kind: "refused" });
  expect(f.posts).toEqual(["/oauth/token", "/api/auth/websocket-ticket"]);
});

test("a lost socket fails the call in flight as lost, and a followed thread resumes after its last sequence on the next socket, each item heard once", async () => {
  const f = fakeServer();
  const c = t3ClientOf({ bootstrapSecret: "s", url: "http://t3.test" }, f.deps);
  const heard: number[] = [];
  c.follow("t", (item) => {
    if (item.kind !== "ended" && item.kind !== "other") {
      heard.push(item.sequence);
    }
  });
  await settle();
  const first = f.sockets[0];
  const sub = first?.sent[0];
  expect(sub).toMatchObject({
    payload: { acceptTextDeltas: true, threadId: "t" },
    tag: "orchestration.subscribeThread",
  });
  const event = (sequence: number) => ({
    event: { payload: {}, type: "x" },
    kind: "event",
    sequence,
  });
  first?.frame({
    _tag: "Chunk",
    requestId: sub?.id,
    values: [event(1), event(2)],
  });
  expect(first?.sent.at(-1)).toEqual({ _tag: "Ack", requestId: sub?.id });
  const inFlight = c.projection("t");
  await settle();
  first?.close();
  const e = await inFlight.catch((error: unknown) => error);
  expect(e).toBeInstanceOf(T3CallFailed);
  expect(e instanceof T3CallFailed ? e.kind : undefined).toBe("lost");
  await Bun.sleep(600);
  const second = f.sockets[1];
  expect(second?.sent[0]).toMatchObject({
    payload: { afterSequence: 2, threadId: "t" },
  });
  second?.frame({
    _tag: "Chunk",
    requestId: sub?.id,
    values: [event(2), event(3)],
  });
  expect(heard).toEqual([1, 2, 3]);
  c.close();
});

test("a stream the server ends is heard as ended and not followed again", async () => {
  const f = fakeServer();
  const c = t3ClientOf({ bootstrapSecret: "s", url: "http://t3.test" }, f.deps);
  const heard: string[] = [];
  c.follow("t", (item) => {
    heard.push(item.kind);
  });
  await settle();
  const sub = f.sockets[0]?.sent[0];
  f.sockets[0]?.frame({
    _tag: "Exit",
    exit: { _tag: "Failure", cause: "unknown thread" },
    requestId: sub?.id,
  });
  expect(heard).toEqual(["ended"]);
  c.close();
});

test("pairing, ticket and project refusals omit the response body and the next launch can succeed", async () => {
  const f = fakeServer();
  let refused = true;
  const c = t3ClientOf(
    { bootstrapSecret: "s", url: "http://t3.test" },
    {
      ...f.deps,
      fetch: (url) =>
        url.endsWith("/oauth/token") || !refused
          ? f.deps.fetch(url)
          : Promise.resolve(new Response("private-canary", { status: 403 })),
    }
  );
  for (const [path, request] of [
    [
      "auth/pairing-token",
      () => c.pairingCredential(["orchestration:read"], "fixture"),
    ],
    ["auth/websocket-ticket", () => c.rpc("fixture", {})],
    [
      "projects/mutate",
      () => c.createProject("fixture", "Example", "/tmp/example"),
    ],
  ] as const) {
    await expect(request()).rejects.toMatchObject({
      kind: "refused",
      message: `/api/${path}: 403`,
    });
  }
  expect(f.sockets).toHaveLength(0);
  refused = false;
  await c.createProject("fixture", "Example", "/tmp/example");
  expect(f.posts).toEqual([
    "/oauth/token",
    "/api/projects/mutate",
    "/api/projects/mutate",
  ]);
  c.close();
});

test("a project Life makes gets Life's icon, on a kept project too, and a refused icon fails nothing", async () => {
  const bodies: Record<string, unknown>[] = [];
  const f = fakeServer();
  const c = t3ClientOf(
    { bootstrapSecret: "s", url: "http://t3.test" },
    {
      ...f.deps,
      fetch: (url: string, init: RequestInit) => {
        if (!url.endsWith("/api/projects/mutate")) {
          return f.deps.fetch(url);
        }
        const body = z
          .record(z.string(), z.unknown())
          .parse(JSON.parse(typeof init.body === "string" ? init.body : "{}"));
        bodies.push(body);
        // The project exists already, and T3 refuses the icon.
        return Promise.resolve(
          new Response(
            body.type === "project.create" ? "invalid_command" : "no",
            { status: 400 }
          )
        );
      },
    }
  );
  await c.createProject("life-1", "Life · a", "/tmp/a");
  expect(bodies.map((b) => b.type)).toEqual([
    "project.create",
    "project.update",
  ]);
  expect(bodies[1]).toMatchObject({
    projectIcon: { color: "violet", kind: "lucide", name: "bot" },
    projectId: "life-1",
  });
});

test("a stream read for its first value resolves on the first Chunk and interrupts the stream", async () => {
  const f = fakeServer();
  const c = t3ClientOf({ bootstrapSecret: "s", url: "http://t3.test" }, f.deps);
  const first = c.firstOf("provider.auth.subscribe", { instanceId: "alpha" });
  await settle();
  const sub = f.sockets[0]?.sent[0];
  expect(sub).toMatchObject({
    payload: { instanceId: "alpha" },
    tag: "provider.auth.subscribe",
  });
  f.sockets[0]?.frame({
    _tag: "Chunk",
    requestId: sub?.id,
    values: [{ phase: "waiting" }, { phase: "later" }],
  });
  expect(await first).toEqual({ phase: "waiting" });
  expect(f.sockets[0]?.sent.slice(1)).toEqual([
    { _tag: "Ack", requestId: sub?.id },
    { _tag: "Interrupt", requestId: sub?.id },
  ]);
  c.close();
});

test("401 on POST triggers one shared token re-exchange across concurrent calls and succeeds", async () => {
  const f = fakeServer();
  let tokenCalls = 0;
  let expired = false;
  const authSeen: string[] = [];
  const refresh = Promise.withResolvers<Response>();
  const c = t3ClientOf(
    { bootstrapSecret: "s", url: "http://t3.test" },
    {
      ...f.deps,
      fetch: (url: string, init: RequestInit) => {
        if (url.endsWith("/oauth/token")) {
          tokenCalls += 1;
          if (tokenCalls === 1) {
            return Promise.resolve(Response.json({ access_token: "access-1" }));
          }
          return refresh.promise;
        }
        const headers = new Headers(init.headers);
        const auth = headers.get("authorization") ?? "";
        authSeen.push(auth);
        if (expired && auth === "Bearer access-1") {
          return Promise.resolve(new Response("expired", { status: 401 }));
        }
        const body = z
          .object({ label: z.string() })
          .parse(JSON.parse(typeof init.body === "string" ? init.body : "{}"));
        return Promise.resolve(
          Response.json({
            credential: `cred-${body.label}`,
            expiresAt: "2026-12-20T00:00:00Z",
          })
        );
      },
    }
  );

  // Seed the cached token first.
  expect(await c.pairingCredential(["orchestration:read"], "seed")).toEqual({
    credential: "cred-seed",
    expiresAt: "2026-12-20T00:00:00Z",
  });
  expect(tokenCalls).toBe(1);

  // Expire access-1 and fire two concurrent POSTs.
  expired = true;
  const both = Promise.all([
    c.pairingCredential(["orchestration:read"], "a"),
    c.pairingCredential(["orchestration:read"], "b"),
  ]);
  await settle();
  expect(tokenCalls).toBe(2);
  refresh.resolve(Response.json({ access_token: "access-2" }));

  expect(await both).toEqual([
    { credential: "cred-a", expiresAt: "2026-12-20T00:00:00Z" },
    { credential: "cred-b", expiresAt: "2026-12-20T00:00:00Z" },
  ]);
  expect(tokenCalls).toBe(2);
  expect(authSeen).toEqual([
    "Bearer access-1",
    "Bearer access-1",
    "Bearer access-1",
    "Bearer access-2",
    "Bearer access-2",
  ]);
});

test("second 401 after token refresh throws T3CallFailed without looping", async () => {
  const f = fakeServer();
  let tokenCalls = 0;
  let postCalls = 0;
  const c = t3ClientOf(
    { bootstrapSecret: "s", url: "http://t3.test" },
    {
      ...f.deps,
      fetch: (url: string) => {
        if (url.endsWith("/oauth/token")) {
          tokenCalls += 1;
          return Promise.resolve(
            Response.json({ access_token: `access-${tokenCalls}` })
          );
        }
        postCalls += 1;
        return Promise.resolve(
          new Response("still unauthorized", { status: 401 })
        );
      },
    }
  );

  const err = await c
    .pairingCredential(["orchestration:read"], "fail")
    .catch((error: unknown) => error);
  expect(err).toBeInstanceOf(T3CallFailed);
  expect(err instanceof T3CallFailed ? err.kind : undefined).toBe("refused");
  expect(err instanceof Error ? err.message : "").toContain("401");
  expect(tokenCalls).toBe(2);
  expect(postCalls).toBe(2);
});

test("signed attachment transfers stay on the embedded origin and errors omit the signed path and body", async () => {
  const f = fakeServer();
  const endpoint = { bootstrapSecret: "made-up", url: "http://127.0.0.1:1234" };
  const marker = "synthetic-private";
  const bytes = new Uint8Array([1, 2, 3]);
  const seen: RequestInit[] = [];
  let status = 200;
  const client = t3ClientOf(endpoint, {
    ...f.deps,
    fetch: (_url, init) => {
      seen.push(init);
      if (status === 0) return Promise.reject(new Error(marker));
      return Promise.resolve(new Response(marker, { status }));
    },
  });
  if (!client.upload || !client.fetchAsset)
    throw new Error("Missing attachment methods");
  for (const path of [
    "https://example.invalid",
    "//example.invalid/a",
    "@example.invalid/a",
    "/\\example.invalid/a",
    "//user:pass@127.0.0.1:1234/a",
  ]) {
    await expect(client.upload(path, bytes, "image/png")).rejects.toMatchObject(
      { kind: "refused" }
    );
    await expect(client.fetchAsset(path)).rejects.toMatchObject({
      kind: "refused",
    });
  }
  expect(seen).toHaveLength(0);
  const path = `/api/attachments/upload/${marker}`;
  await client.upload(path, bytes, "image/png");
  expect(seen[0]?.body).toEqual(bytes);
  expect(await (await client.fetchAsset(`/api/assets/${marker}`)).text()).toBe(
    marker
  );
  status = 403;
  await expect(
    client.upload(path, bytes, "application/pdf")
  ).rejects.toMatchObject({
    kind: "refused",
    message: "Attachment upload refused (HTTP 403)",
  });
  status = 0;
  await expect(
    client.upload(path, bytes, "application/pdf")
  ).rejects.toMatchObject({
    kind: "lost",
    message: "Attachment transfer failed",
  });
  const aborted = AbortSignal.abort();
  await expect(client.fetchAsset(path, aborted)).rejects.toMatchObject({
    name: "AbortError",
  });
});

test("embedded readiness and HTTP transfers use a direct loopback connection", async () => {
  const sent = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response("ready")
  );
  try {
    const url = "http://127.0.0.1:1234";
    await REAL_T3_SERVER_DEPS.askReadiness(url, "challenge");
    const client = t3ClientOf({ url, bootstrapSecret: "made-up" });
    await client.upload?.(
      "/api/attachments/upload/token",
      new Uint8Array([1]),
      "image/png"
    );
    await client.fetchAsset?.("/api/assets/token");
    expect(sent.mock.calls).toHaveLength(3);
    for (const [, init] of sent.mock.calls)
      expect(init).toMatchObject({ proxy: false, redirect: "error" });
  } finally {
    sent.mockRestore();
  }
});

test("lost deduplicates reconnect timers across concurrent followers and close cancels pending reconnects", async () => {
  const f = fakeServer();
  let ticketAttempts = 0;
  const client = t3ClientOf(
    { bootstrapSecret: "s", url: "http://t3.test" },
    {
      ...f.deps,
      fetch: (url) => {
        if (url.endsWith("/api/auth/websocket-ticket")) {
          ticketAttempts += 1;
          return Promise.resolve(new Response("down", { status: 503 }));
        }
        return f.deps.fetch(url);
      },
    }
  );
  client.follow("t1", () => undefined);
  client.follow("t2", () => undefined);
  client.follow("t3", () => undefined);
  await settle();
  expect(ticketAttempts).toBe(1);

  // One reconnect timer fires after 500 ms (not three).
  await Bun.sleep(620);
  expect(ticketAttempts).toBe(2);

  // Closing cancels the pending reconnect timer and rejects new calls without connecting.
  client.close();
  await expect(client.dispatch({ type: "x" })).rejects.toThrow("closed");
  await Bun.sleep(620);
  expect(ticketAttempts).toBe(2);
});
