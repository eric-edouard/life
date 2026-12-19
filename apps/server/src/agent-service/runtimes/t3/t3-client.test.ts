import { expect, test } from "bun:test";

import { z } from "zod";

import type { T3Socket } from "./t3-client";
import { T3CallFailed, t3ClientOf } from "./t3-client";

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
    requestId: f.sockets[0]?.sent[1]?.id,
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
  const e = await inFlight.catch((x: unknown) => x);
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
