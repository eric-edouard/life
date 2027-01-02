import { afterEach, expect, jest, spyOn, test } from "bun:test";

import { createMcpHandler } from "@modelcontextprotocol/server";

import { clock } from "../../core/clock";
import * as events from "../../events/events";
import * as oauth from "../connector/oauth-store";
import * as poll from "./event-poll";
import { StreamParams, streamEvents } from "./event-stream";
import { buildServer } from "./mcp";

// Regression (events-push, 9 Dec 2026): an MCP client that wakes a conversation on an event holds one `events/stream`
// open and hears each event as it comes, never polling. Its signal is fired by hand here: no real watcher or clock.

const OWNER = { kind: "owner" } as const;
const AT = "2026-11-20T10:00:00.000Z";
const messageEvent = (eventId: string) => ({
  data: {
    at: AT,
    chat: "chat:1",
    id: eventId,
    person: null,
    source: "whatsapp",
  },
  eventId,
  name: "message.received" as const,
  timestamp: AT,
});
type MessagePoll = Awaited<ReturnType<typeof events.pollMessagesReceived>>;
const page = (
  cursor: string,
  ids: string[],
  hasMore = false,
  truncated = false
): MessagePoll => ({
  cursor,
  events: ids.map(messageEvent),
  hasMore,
  nextPollMs: 1000,
  resultType: "complete",
  truncated,
});

afterEach(() => {
  jest.useRealTimers();
});

/** Lets the stream run up to its next timer (fake timers move only what is already set). */
async function settle() {
  for (let i = 0; i < 50; i += 1) {
    await Promise.resolve();
  }
}

/**
 * A stream over made-up reads (`next`, one page per read; a throw is a failed read) with its signal fired by hand
 * (`signal`): its frames, a wait for the `n`th, the client's going (`gone`) and its end (`ended`, the events count).
 */
function openStream(
  next: () => MessagePoll,
  {
    endsAt,
    heartbeatMs,
    auth,
  }: { endsAt?: number; heartbeatMs?: number; auth?: { clientId: string } } = {}
) {
  const read = spyOn(events, "pollMessagesReceived").mockImplementation(
    async () => {
      await Promise.resolve();
      return next();
    }
  );
  let fire: () => Promise<void> | void = () => undefined;
  const watch = spyOn(poll, "watchEventSignal").mockImplementation(
    (_name, run) => {
      fire = run;
      return () => undefined;
    }
  );
  const frames: { method: string; params: Record<string, unknown> }[] = [];
  let heard: () => void = () => undefined;
  const gone = new AbortController();
  const ended = streamEvents(
    {
      arguments: {},
      cursor: null,
      name: "message.received",
      ...(heartbeatMs !== undefined && heartbeatMs > 0 ? { heartbeatMs } : {}),
    },
    undefined,
    OWNER,
    gone.signal,
    endsAt,
    (method, params) => {
      frames.push({ method, params });
      heard();
      return Promise.resolve();
    },
    auth
  ).finally(() => {
    read.mockRestore();
    watch.mockRestore();
  });
  return {
    ended,
    frames,
    gone,
    sent: (n: number) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (frames.length >= n) {
            resolve();
          } else {
            heard = check;
          }
        };
        check();
      }),
    signal: () => {
      void fire();
    },
  };
}
const methodsOf = (frames: { method: string }[]) =>
  frames.map((f) => f.method.replace("notifications/events/", ""));

test("events-push: a stream confirms, then sends each event as its signal brings it, with cursors safe to keep, and ends when the client goes", async () => {
  const pages = [
    page("c1", []),
    page("c2", [], true),
    page("c3", ["m1", "m2"]),
  ];
  const read = spyOn(events, "pollMessagesReceived").mockImplementation(() =>
    Promise.resolve(pages.shift() ?? page("c3", []))
  );
  let signal: () => Promise<void> | void = () => undefined;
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
    void signal();
    await framesSent(3);
    expect(frames.slice(1)).toEqual([
      {
        method: "notifications/events/event",
        params: { ...messageEvent("m1"), cursor: "c2" },
      },
      {
        method: "notifications/events/event",
        params: { ...messageEvent("m2"), cursor: "c3" },
      },
    ]);
    gone.abort();
    expect(await streaming).toEqual({ count: 2, revoked: false });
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
  const parsedRefused: unknown = JSON.parse(refused);
  expect(parsedRefused).toHaveProperty("error");
  const read = spyOn(events, "pollMessagesReceived").mockImplementation(() =>
    Promise.resolve(page("c1", []))
  );
  const watch = spyOn(poll, "watchEventSignal").mockImplementation(
    () => () => undefined
  );
  const gone = new AbortController();
  try {
    const res = await streamRequest({}, gone.signal);
    expect(res.body).not.toBeNull();
    if (res.body === null) {
      throw new Error("missing stream body");
    }
    const reader = res.body.getReader();
    let text = "";
    while (!(text.includes("\n\n") && text.includes("data:"))) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      text += new TextDecoder().decode(value);
    }
    const first: unknown = JSON.parse(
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

test("an external revoke stops delivery mid-page or at the next idle heartbeat", async () => {
  jest.useFakeTimers();
  const paired = spyOn(oauth, "isPairedToken").mockReturnValue(false);
  try {
    const auth = { clientId: "desk" };
    paired.mockReturnValueOnce(true).mockReturnValueOnce(true);
    const busy = openStream(() => page("c1", ["first", "second"]), { auth });
    expect(await busy.ended).toEqual({ count: 1, revoked: true });
    expect(methodsOf(busy.frames)).toEqual(["active", "event"]);
    paired.mockReturnValueOnce(true);
    const idle = openStream(() => page("c2", []), { auth });
    await idle.sent(1);
    await settle();
    jest.advanceTimersByTime(30_000);
    expect(await idle.ended).toEqual({ count: 0, revoked: true });
    expect(methodsOf(idle.frames)).toEqual(["active"]);
  } finally {
    paired.mockRestore();
  }
});

test("external revocation before idle expiry suppresses completion before the first heartbeat", async () => {
  jest.useFakeTimers();
  const paired = spyOn(oauth, "isPairedToken").mockReturnValue(true);
  try {
    const idle = openStream(() => page("c1", []), {
      auth: { clientId: "desk" },
      endsAt: clock().getTime() + 1000,
    });
    await idle.sent(1);
    await settle();
    paired.mockReturnValue(false);
    jest.advanceTimersByTime(1000);
    expect(await idle.ended).toEqual({ count: 0, revoked: true });
    expect(methodsOf(idle.frames)).toEqual(["active"]);
  } finally {
    paired.mockRestore();
  }
});

test("events-push: a quiet stream beats every heartbeatMs with its cursor, a signal with nothing new sends nothing and never delays the beat, with no token end too", async () => {
  jest.useFakeTimers();
  const s = openStream(() => page("c1", []));
  await s.sent(1);
  await settle();
  jest.advanceTimersByTime(20_000);
  s.signal();
  await settle();
  jest.advanceTimersByTime(9999);
  await settle();
  expect(methodsOf(s.frames)).toEqual(["active"]);
  jest.advanceTimersByTime(1);
  await s.sent(2);
  expect(s.frames[1]).toEqual({
    method: "notifications/events/heartbeat",
    params: { cursor: "c1" },
  });
  s.gone.abort();
  expect(await s.ended).toEqual({ count: 0, revoked: false });
});

test("events-push: a stream ends when its token does", async () => {
  jest.useFakeTimers();
  const s = openStream(() => page("c1", []), {
    endsAt: clock().getTime() + 45_000,
  });
  await s.sent(1);
  await settle();
  jest.advanceTimersByTime(45_000);
  expect(await s.ended).toEqual({ count: 0, revoked: false });
});

test("events-push: a gap sends a fresh active, a failed read an error and a retry a heartbeat later", async () => {
  jest.useFakeTimers();
  const reads: (MessagePoll | "fail")[] = [
    page("c1", []),
    page("c9", ["m9"], false, true),
    "fail",
    page("c10", ["m10"]),
  ];
  const s = openStream(() => {
    const r = reads.shift() ?? page("c10", []);
    if (r === "fail") {
      throw new Error("made-up read failure");
    }
    return r;
  });
  await s.sent(1);
  await settle();
  s.signal();
  await s.sent(3);
  expect(s.frames[1]).toEqual({
    method: "notifications/events/active",
    params: { cursor: "c1", heartbeatMs: 30_000, truncated: true },
  });
  await settle();
  s.signal();
  await s.sent(4);
  expect(s.frames[3]?.method).toBe("notifications/events/error");
  // Deaf until a heartbeat passes: a signal now reads nothing.
  await settle();
  s.signal();
  await settle();
  expect(s.frames).toHaveLength(4);
  jest.advanceTimersByTime(30_000);
  await s.sent(5);
  expect(methodsOf(s.frames)).toEqual([
    "active",
    "active",
    "event",
    "error",
    "event",
  ]);
  s.gone.abort();
  expect(await s.ended).toEqual({ count: 2, revoked: false });
});

test("events-push: the heartbeat asked is clamped to 5-50 s", async () => {
  const slow = openStream(() => page("c1", []), { heartbeatMs: 999_999 });
  await slow.sent(1);
  expect(slow.frames[0]?.params.heartbeatMs).toBe(50_000);
  slow.gone.abort();
  await slow.ended;
  const fast = openStream(() => page("c1", []), { heartbeatMs: 1 });
  await fast.sent(1);
  expect(fast.frames[0]?.params.heartbeatMs).toBe(5000);
  fast.gone.abort();
  await fast.ended;
});

test("events-push: a client gone during a backlog stops it at once", async () => {
  let reads = 0;
  const s = openStream(() => {
    reads += 1;
    return page(`c${reads}`, [`m${reads}`], true);
  });
  await s.sent(2);
  s.gone.abort();
  await s.ended;
  expect(reads).toBeLessThan(4);
});

test("events-push: past 32 open streams, opened together, the next is refused", async () => {
  const read = spyOn(events, "pollMessagesReceived").mockImplementation(() =>
    Promise.resolve(page("c1", []))
  );
  const watch = spyOn(poll, "watchEventSignal").mockImplementation(
    () => () => undefined
  );
  const gone = new AbortController();
  const open = () =>
    streamEvents(
      { arguments: {}, cursor: null, name: "message.received" },
      undefined,
      OWNER,
      gone.signal,
      undefined,
      () => Promise.resolve()
    );
  try {
    const streams = Array.from({ length: 32 }, open);
    await expect(open()).rejects.toMatchObject({ code: -32_025 });
    gone.abort();
    await Promise.all(streams);
  } finally {
    read.mockRestore();
    watch.mockRestore();
  }
});

test("events-push: a change heard during the first read is read at once, not a heartbeat later", async () => {
  let reads = 0;
  const s = openStream(() => {
    reads += 1;
    if (reads === 1) {
      s.signal();
      return page("c1", []);
    }
    return page("c2", reads === 2 ? ["m2"] : []);
  });
  await s.sent(2);
  expect(methodsOf(s.frames)).toEqual(["active", "event"]);
  s.gone.abort();
  expect(await s.ended).toEqual({ count: 1, revoked: false });
});

test("event-replay-max-age: one drain announces one gap, then a later drain announces its own", async () => {
  expect(
    StreamParams.parse({ maxAgeMs: 1000, name: "message.received" }).maxAgeMs
  ).toBe(1000);
  const pages = [
    page("a", [], true, true),
    page("b", [], true, true),
    page("c", ["fresh"], false, true),
  ];
  const stream = openStream(
    () => pages.shift() ?? page("d", ["later"], false, true)
  );
  try {
    await stream.sent(2);
    expect(
      stream.frames.filter((f) => f.method === "notifications/events/active")
    ).toHaveLength(1);
    stream.signal();
    await stream.sent(4);
    expect(
      stream.frames.filter((f) => f.method === "notifications/events/active")
    ).toHaveLength(2);
  } finally {
    stream.gone.abort();
    await stream.ended;
  }
});
