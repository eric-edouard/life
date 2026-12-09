import { expect, spyOn, test } from "bun:test";
import { createMcpHandler } from "@modelcontextprotocol/server";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as events from "../events/events";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as poll from "./event-poll";
import { streamEvents } from "./event-stream";
import { buildServer } from "./http/mcp";

// Regression (events-push, 9 Dec 2026): an MCP client that wakes a conversation on an event holds one `events/stream`
// open and hears each event as it comes, never polling. Its signal is fired by hand here: no real watcher or clock.

const OWNER = { kind: "owner" } as const;
const page = (cursor: string, ids: string[], hasMore = false) =>
  ({
    cursor,
    events: ids.map((eventId) => ({ eventId, name: "message.received" })),
    hasMore,
    nextPollMs: 1000,
    resultType: "complete",
    truncated: false,
  }) as never;

test("events-push: a stream confirms, then sends each event as its signal brings it, with cursors safe to keep, and ends when the client goes", async () => {
  const pages = [
    page("c1", []),
    page("c2", [], true),
    page("c3", ["m1", "m2"]),
  ];
  const read = spyOn(events, "pollMessagesReceived").mockImplementation(() =>
    Promise.resolve(pages.shift() ?? page("c3", []))
  );
  let signal: () => void = () => undefined;
  let isStopped = false;
  const watch = spyOn(poll, "watchEventSignal").mockImplementation(
    (_name, run) => {
      signal = run;
      return () => {
        isStopped = true;
      };
    }
  );
  const frames: { method: string; params: Record<string, unknown> }[] = [];
  const gone = new AbortController();
  let heard: () => void = () => undefined;
  /** Resolves once `n` frames were sent. */
  const framesSent = (n: number) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (frames.length >= n) {
          resolve();
        } else {
          heard = check;
        }
      };
      check();
    });
  try {
    const streaming = streamEvents(
      { arguments: {}, cursor: null, name: "message.received" },
      undefined,
      OWNER,
      gone.signal,
      undefined,
      (method, params) => {
        frames.push({ method, params });
        heard();
        return Promise.resolve();
      }
    );
    await framesSent(1);
    expect(frames[0]).toEqual({
      method: "notifications/events/active",
      params: { cursor: "c1", heartbeatMs: 30_000, truncated: false },
    });
    // A message arrives: the cut empty page is read past at once, then both events go, the last with its page's cursor.
    signal();
    await framesSent(3);
    expect(frames.slice(1)).toEqual([
      {
        method: "notifications/events/event",
        params: { cursor: "c2", eventId: "m1", name: "message.received" },
      },
      {
        method: "notifications/events/event",
        params: { cursor: "c3", eventId: "m2", name: "message.received" },
      },
    ]);
    gone.abort();
    expect(await streaming).toBe(2);
    expect(isStopped).toBe(true);
  } finally {
    read.mockRestore();
    watch.mockRestore();
  }
});

test("events-push: an invalid subscription is refused before anything is sent", async () => {
  const sent: string[] = [];
  await expect(
    streamEvents(
      { arguments: { nope: 1 }, cursor: null, name: "message.received" },
      undefined,
      OWNER,
      new AbortController().signal,
      undefined,
      (method) => {
        sent.push(method);
        return Promise.resolve();
      }
    )
  ).rejects.toThrow();
  expect(sent).toEqual([]);
});

const META = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": {
    name: "made-up-client",
    version: "1",
  },
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
};
/** One `events/stream` request to the connector, as a 2026-07-28 client sends it. */
const streamRequest = (args: object, signal?: AbortSignal) =>
  createMcpHandler(() => buildServer().mcp).fetch(
    new Request("https://life.example.test/mcp", {
      body: JSON.stringify({
        id: 7,
        jsonrpc: "2.0",
        method: "events/stream",
        params: {
          _meta: META,
          arguments: args,
          cursor: null,
          name: "message.received",
        },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-method": "events/stream",
        "mcp-name": "message.received",
        "mcp-protocol-version": "2026-07-28",
      },
      method: "POST",
      ...(signal ? { signal } : {}),
    })
  );

test("events-push: over the connector, a stream opens with `active` tagged with its subscription id; a bad filter is a JSON-RPC error, no stream", async () => {
  const refused = await (await streamRequest({ nope: 1 })).text();
  expect(JSON.parse(refused).error).toBeDefined();
  const read = spyOn(events, "pollMessagesReceived").mockImplementation(() =>
    Promise.resolve(page("c1", []))
  );
  const watch = spyOn(poll, "watchEventSignal").mockImplementation(
    () => () => undefined
  );
  const gone = new AbortController();
  try {
    const res = await streamRequest({}, gone.signal);
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    let text = "";
    while (!(text.includes("\n\n") && text.includes("data:"))) {
      // biome-ignore lint/performance/noAwaitInLoops: the stream's chunks come in order
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      text += new TextDecoder().decode(value);
    }
    const first = JSON.parse(
      text
        .split("\n")
        .find((l) => l.startsWith("data:"))
        ?.slice(5) ?? "{}"
    );
    expect(first).toMatchObject({
      method: "notifications/events/active",
      params: {
        _meta: { "io.modelcontextprotocol/subscriptionId": 7 },
        cursor: "c1",
      },
    });
    gone.abort();
    await reader.cancel().catch(() => undefined);
  } finally {
    read.mockRestore();
    watch.mockRestore();
  }
});
