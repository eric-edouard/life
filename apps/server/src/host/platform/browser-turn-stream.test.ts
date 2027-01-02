import { afterEach, expect, spyOn, test } from "bun:test";

import { z } from "zod";

import * as logModule from "../../core/log";
import { createPageTurnState } from "./browser-page-view";
import type { Listen, Send } from "./browser-pipe";
import type { KeptBrowser } from "./browser-session-store";
import {
  closeBrowserSessions,
  openOwnerBrowserStream,
  runBrowserUse,
} from "./browser-sessions";
import {
  BROWSER_STREAM_END,
  BROWSER_STREAM_FRAME,
  BROWSER_STREAM_STATE,
  createEndedBrowserTurnStream,
  encodeBrowserStreamFrame,
  startBrowserTurnStream,
} from "./browser-turn-stream";

// Focused unit proofs for adaptive binary CDP screencast streaming (`browser-turn-stream.ts`):
// 5-byte binary frame wire contract, 1-in-flight `Page.screencastFrameAck` backpressure & adaptive width (800 -> 480),
// 180 ms Q=75 settle firing once then 0 frames idle, dialog non-blocking, and guaranteed `Page.stopScreencast` +
// listener unsubscription on abort, cancel, close, and second-viewer takeover.

interface ParsedFrame {
  kind: number;
  payload: Buffer;
}

const decodeFrames = (raw: Buffer): ParsedFrame[] => {
  const frames: ParsedFrame[] = [];
  let offset = 0;
  while (offset + 5 <= raw.length) {
    const bodyLen = raw.readUInt32BE(offset);
    expect(bodyLen).toBeGreaterThanOrEqual(1);
    const end = offset + 4 + bodyLen;
    expect(end).toBeLessThanOrEqual(raw.length);
    frames.push({
      kind: raw[offset + 4] ?? 0,
      payload: raw.subarray(offset + 5, end),
    });
    offset = end;
  }
  expect(offset).toBe(raw.length);
  return frames;
};

const readOneFrame = async (
  reader: ReadableStreamDefaultReader<Uint8Array>
): Promise<ParsedFrame | undefined> => {
  const chunk = await reader.read();
  if (chunk.done) {
    return undefined;
  }
  const frames = decodeFrames(Buffer.from(chunk.value));
  expect(frames.length).toBe(1);
  return frames[0];
};

const readAllFrames = async (
  stream: ReadableStream<Uint8Array>
): Promise<ParsedFrame[]> => {
  const chunks: Buffer[] = [];
  const reader = stream.getReader();
  for (;;) {
    const next = await reader.read();
    if (next.done) {
      break;
    }
    chunks.push(Buffer.from(next.value));
  }
  return decodeFrames(Buffer.concat(chunks));
};

const makeFakeBrowser = (
  options: {
    dialog?: { message: string; type: "alert" | "confirm" };
    url?: string;
  } = {}
) => {
  const listeners = new Map<
    string,
    Set<(params: unknown, sessionId?: string) => void>
  >();
  const calls: {
    method: string;
    params: Record<string, unknown>;
    sessionId?: string | undefined;
  }[] = [];
  let currentUrl = options.url ?? "https://shop.example/checkout";
  let currentDialog = options.dialog;
  let shotCount = 0;

  const listen: Listen = (method, fn) => {
    let set = listeners.get(method);
    if (set === undefined) {
      set = new Set();
      listeners.set(method, set);
    }
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0) {
        listeners.delete(method);
      }
    };
  };

  const emit = (method: string, params: unknown, sessionId?: string): void => {
    for (const fn of [...(listeners.get(method) ?? [])]) {
      fn(params, sessionId);
    }
  };

  const send: Send = (method, params, sessionId) => {
    calls.push({ method, params, sessionId });
    if (method === "Target.attachToTarget") {
      return Promise.resolve({ sessionId: "sess-1" });
    }
    if (method === "Page.getNavigationHistory") {
      return Promise.resolve({
        currentIndex: 1,
        entries: [
          { id: 1, url: "https://shop.example/cart" },
          { id: 2, url: currentUrl },
        ],
      });
    }
    if (method === "Page.getFrameTree") {
      return Promise.resolve({ frameTree: { frame: { id: "main" } } });
    }
    if (method === "Page.createIsolatedWorld") {
      return Promise.resolve({ executionContextId: 1 });
    }
    if (method === "Runtime.evaluate") {
      return Promise.resolve({ result: { value: null } });
    }
    if (method === "Target.getTargets") {
      return Promise.resolve({ targetInfos: [] });
    }
    if (method === "Page.captureScreenshot") {
      shotCount += 1;
      // Distinct raw JPEG header bytes so settle frames are unmistakable.
      const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, shotCount]);
      return Promise.resolve({ data: bytes.toString("base64") });
    }
    return Promise.resolve({});
  };

  const page = {
    evaluate: () => Promise.resolve({ document: 1, isLoaded: true }),
    goto: () => Promise.resolve(),
    pageId: "tab-1",
    snapshot: () =>
      Promise.resolve({
        formattedTree: "[1-1] RootWebArea",
        urlMap: { "1-1": currentUrl },
        xpathMap: { "1-1": "/" },
      }),
    title: () => Promise.resolve("Checkout"),
    url: () => currentUrl,
  };

  return {
    browser: {
      answerDialog: () => {
        currentDialog = undefined;
        return Promise.resolve();
      },
      browser: {
        context: {
          activePage: () => Promise.resolve(page),
          pages: () => Promise.resolve([page]),
        },
      },
      close: () => Promise.resolve(),
      listen,
      pendingDialog: () => currentDialog,
      send,
      takeDialogs: () => [],
      takeOverDialogs: () => undefined,
    },
    calls,
    emit,
    listenerCount: () =>
      [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
    setUrl: (url: string) => {
      currentUrl = url;
    },
  };
};

afterEach(async () => {
  await closeBrowserSessions();
});

test("encodeBrowserStreamFrame uses Life's exact 5-byte binary header (uint32BE = payload.length + 1)", () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const encoded = encodeBrowserStreamFrame(BROWSER_STREAM_FRAME, jpeg);
  expect(encoded.length).toBe(5 + jpeg.length);
  expect(encoded.readUInt32BE(0)).toBe(jpeg.length + 1);
  expect(encoded[4]).toBe(BROWSER_STREAM_FRAME);
  expect(Buffer.from(encoded.subarray(5))).toEqual(jpeg);
});

test("screencast emits STATE + raw JPEG FRAMEs, enforces 1-in-flight ack backpressure, and adapts width 800 -> 480", async () => {
  const fake = makeFakeBrowser();
  let clockMs = 0;
  const stream = startBrowserTurnStream({
    browser: fake.browser,
    canFillCard: true,
    now: () => clockMs,
    settleMs: 5000,
    slowDrainMs: 120,
    state: createPageTurnState(),
    viewport: { height: 760, width: 400 },
  });

  const reader = stream.body.getReader();
  const stateFrame = await readOneFrame(reader);
  expect(stateFrame?.kind).toBe(BROWSER_STREAM_STATE);
  const meta = z
    .object({
      canFillCard: z.boolean(),
      canGoBack: z.boolean(),
      generation: z.string(),
      height: z.number(),
      host: z.string(),
      isPopup: z.boolean(),
      isSecure: z.boolean(),
      url: z.string(),
      width: z.number(),
    })
    .parse(JSON.parse(stateFrame?.payload.toString("utf8") ?? "{}"));
  expect(meta).toEqual({
    canFillCard: true,
    canGoBack: true,
    generation: "tab-1:400x760",
    height: 760,
    host: "shop.example",
    isPopup: false,
    isSecure: true,
    url: "https://shop.example/checkout",
    width: 400,
  });

  const startCall = fake.calls.find((c) => c.method === "Page.startScreencast");
  expect(startCall?.params).toEqual({
    everyNthFrame: 1,
    format: "jpeg",
    maxHeight: 1520,
    maxWidth: 800,
    quality: 40,
  });

  // Emit frame #1 and verify Page.screencastFrameAck waits until consumer drains the frame.
  const rawMotionJpeg = Buffer.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);
  fake.emit(
    "Page.screencastFrame",
    { data: rawMotionJpeg.toString("base64"), sessionId: 77 },
    "sess-1"
  );
  await Bun.sleep(15);
  expect(
    fake.calls.filter((c) => c.method === "Page.screencastFrameAck")
  ).toEqual([]);

  // Simulate slow downstream drain (> 120 ms) before consumer pulls the frame.
  clockMs = 180;
  const frame1 = await readOneFrame(reader);
  expect(frame1?.kind).toBe(BROWSER_STREAM_FRAME);
  expect(frame1?.payload).toEqual(rawMotionJpeg);

  await Bun.sleep(15);
  const acks = fake.calls.filter((c) => c.method === "Page.screencastFrameAck");
  expect(acks).toHaveLength(1);
  expect(acks[0]?.params).toEqual({ sessionId: 77 });

  // Slow drain > 120 ms must adapt maxWidth down to 480 and restart screencast.
  const starts = fake.calls.filter((c) => c.method === "Page.startScreencast");
  expect(starts).toHaveLength(2);
  expect(starts[1]?.params).toMatchObject({
    format: "jpeg",
    maxWidth: 480,
    quality: 40,
  });

  stream.close("closed", "done");
  await stream.stopped;
  expect(fake.listenerCount()).toBe(0);
  expect(
    fake.calls.filter((c) => c.method === "Page.stopScreencast").length
  ).toBeGreaterThanOrEqual(2);
});

test("180 ms Q=75 settle fires once after last screencastFrame, emits changed STATE + crisp FRAME, then 0 frames idle", async () => {
  const fake = makeFakeBrowser();
  const stream = startBrowserTurnStream({
    browser: fake.browser,
    canFillCard: false,
    settleMs: 60,
    state: createPageTurnState(),
    viewport: { height: 760, width: 400 },
  });

  const reader = stream.body.getReader();
  const initial = await readOneFrame(reader);
  expect(initial?.kind).toBe(BROWSER_STREAM_STATE);

  // Two rapid motion frames reset the settle timer so settle only fires once after the last frame.
  const motion = Buffer.from([0xff, 0xd8, 0xaa, 0xff, 0xd9]);
  fake.emit(
    "Page.screencastFrame",
    { data: motion.toString("base64"), sessionId: 1 },
    "sess-1"
  );
  await readOneFrame(reader);
  await Bun.sleep(25);
  fake.setUrl("https://pay.stripe.com/confirm");
  fake.emit(
    "Page.screencastFrame",
    { data: motion.toString("base64"), sessionId: 2 },
    "sess-1"
  );
  await readOneFrame(reader);

  // Wait past settleMs: expect updated STATE (new URL/host) + one crisp Q=75 FRAME.
  const afterSettleState = await readOneFrame(reader);
  expect(afterSettleState?.kind).toBe(BROWSER_STREAM_STATE);
  expect(
    JSON.parse(afterSettleState?.payload.toString("utf8") ?? "{}")
  ).toMatchObject({
    host: "pay.stripe.com",
    url: "https://pay.stripe.com/confirm",
  });

  const crispFrame = await readOneFrame(reader);
  expect(crispFrame?.kind).toBe(BROWSER_STREAM_FRAME);
  expect(crispFrame?.payload).toEqual(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]));

  const shots = fake.calls.filter((c) => c.method === "Page.captureScreenshot");
  expect(shots).toHaveLength(1);
  expect(shots[0]?.params).toEqual({
    captureBeyondViewport: false,
    format: "jpeg",
    quality: 75,
  });

  // Stay idle for 2.5x settleMs: strictly 0 additional screenshots or frames.
  const idleRace = await Promise.race([
    readOneFrame(reader).then(() => "frame"),
    Bun.sleep(160).then(() => "idle"),
  ]);
  expect(idleRace).toBe("idle");
  expect(
    fake.calls.filter((c) => c.method === "Page.captureScreenshot")
  ).toHaveLength(1);

  stream.close("solved", "done");
  await stream.stopped;
});

test("abort cleanly stops screencast, unsubscribes every listener, and emits END frame", async () => {
  const fake = makeFakeBrowser();
  const ac = new AbortController();
  const stream = startBrowserTurnStream({
    browser: fake.browser,
    canFillCard: false,
    settleMs: 5000,
    signal: ac.signal,
    state: createPageTurnState(),
  });

  // Let initial STATE + Page.startScreencast run.
  await Bun.sleep(20);
  expect(fake.listenerCount()).toBeGreaterThan(0);

  ac.abort();
  await stream.stopped;

  expect(fake.listenerCount()).toBe(0);
  expect(
    fake.calls.filter((c) => c.method === "Page.stopScreencast")
  ).toHaveLength(1);

  const frames = await readAllFrames(stream.body);
  expect(frames.at(-1)?.kind).toBe(BROWSER_STREAM_END);
  expect(JSON.parse(frames.at(-1)?.payload.toString("utf8") ?? "{}")).toEqual({
    outcome: "closed",
    why: "",
  });
});

test("second viewer takeover cleanly ends first stream with 'Opened on another device.' and awaits stop before restart", async () => {
  const fake = makeFakeBrowser();
  const startAnswer = await runBrowserUse(
    { kind: "start", url: "https://shop.example/checkout" },
    () => Promise.resolve(z.custom<KeptBrowser>().parse(fake.browser))
  );
  const id =
    "text" in startAnswer
      ? (/session: (\S+)/u.exec(startAnswer.text)?.[1] ?? "")
      : "";
  await runBrowserUse({ id, kind: "hand" });

  const first = openOwnerBrowserStream(id, {
    canFillCard: true,
    settleMs: 5000,
  });
  expect(typeof first).toBe("object");
  if (typeof first === "string") {
    throw new TypeError("Expected live stream");
  }
  await Bun.sleep(20);

  const second = openOwnerBrowserStream(id, {
    canFillCard: false,
    settleMs: 5000,
  });
  expect(typeof second).toBe("object");
  if (typeof second === "string") {
    throw new TypeError("Expected second live stream");
  }

  const firstFrames = await readAllFrames(first.body);
  expect(firstFrames.at(-1)?.kind).toBe(BROWSER_STREAM_END);
  expect(
    JSON.parse(firstFrames.at(-1)?.payload.toString("utf8") ?? "{}")
  ).toEqual({
    outcome: "closed",
    why: "Opened on another device.",
  });

  // Stop from first viewer must precede start of second viewer on the pipe.
  await Bun.sleep(20);
  const screencastMethods = fake.calls
    .map((c) => c.method)
    .filter((m) => m === "Page.startScreencast" || m === "Page.stopScreencast");
  expect(screencastMethods).toEqual([
    "Page.startScreencast",
    "Page.stopScreencast",
    "Page.startScreencast",
  ]);

  second.close("closed", "");
  await second.stopped;
  expect(fake.listenerCount()).toBe(0);
});

test("open JS dialog emits STATE with dialog immediately without calling Page.captureScreenshot", async () => {
  const fake = makeFakeBrowser({
    dialog: { message: "Leave checkout?", type: "confirm" },
  });
  const state = createPageTurnState();
  const cachedJpeg = Buffer.from([0xff, 0xd8, 0x99, 0xff, 0xd9]);
  state.lastView = {
    canFillCard: true,
    canGoBack: false,
    generation: "tab-1:400x760",
    height: 760,
    host: "shop.example",
    isPopup: false,
    isSecure: true,
    picture: cachedJpeg.toString("base64"),
    url: "https://shop.example/checkout",
    width: 400,
  };

  const stream = startBrowserTurnStream({
    browser: fake.browser,
    canFillCard: true,
    settleMs: 50,
    state,
  });

  const reader = stream.body.getReader();
  const sFrame = await readOneFrame(reader);
  expect(sFrame?.kind).toBe(BROWSER_STREAM_STATE);
  expect(JSON.parse(sFrame?.payload.toString("utf8") ?? "{}")).toMatchObject({
    dialog: { message: "Leave checkout?", type: "confirm" },
  });

  const fFrame = await readOneFrame(reader);
  expect(fFrame?.kind).toBe(BROWSER_STREAM_FRAME);
  expect(fFrame?.payload).toEqual(cachedJpeg);

  expect(
    fake.calls.filter((c) => c.method === "Page.captureScreenshot")
  ).toHaveLength(0);
  expect(
    fake.calls.filter((c) => c.method === "Page.startScreencast")
  ).toHaveLength(0);

  stream.close();
  await stream.stopped;
});

test("notifyAction preserves the stream's own canFillCard=false even when another caller's view has canFillCard=true", async () => {
  const fake = makeFakeBrowser();
  const state = createPageTurnState();
  const stream = startBrowserTurnStream({
    browser: fake.browser,
    canFillCard: false,
    settleMs: 5000,
    state,
  });

  const reader = stream.body.getReader();
  const initial = await readOneFrame(reader);
  expect(initial?.kind).toBe(BROWSER_STREAM_STATE);
  expect(JSON.parse(initial?.payload.toString("utf8") ?? "{}")).toMatchObject({
    canFillCard: false,
  });

  stream.notifyAction({
    canFillCard: true,
    canGoBack: true,
    generation: "tab-1:400x760",
    height: 760,
    host: "shop.example",
    isPopup: false,
    isSecure: true,
    picture: "",
    url: "https://shop.example/checkout/step2",
    width: 400,
  });

  const updated = await readOneFrame(reader);
  expect(updated?.kind).toBe(BROWSER_STREAM_STATE);
  expect(JSON.parse(updated?.payload.toString("utf8") ?? "{}")).toMatchObject({
    canFillCard: false,
    url: "https://shop.example/checkout/step2",
  });

  stream.close();
  await stream.stopped;
});

test("withCdpLock serializes settle capture against concurrent action session switches without closing stream", async () => {
  const fake = makeFakeBrowser();
  const state = createPageTurnState();
  let lockChain: Promise<void> = Promise.resolve();
  let overlapCount = 0;
  let inFlight = 0;
  const withCdpLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = lockChain.then(async () => {
      inFlight += 1;
      if (inFlight > 1) {
        overlapCount += 1;
      }
      try {
        return await fn();
      } finally {
        inFlight -= 1;
      }
    });
    lockChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  const stream = startBrowserTurnStream({
    browser: fake.browser,
    canFillCard: true,
    settleMs: 30,
    state,
    withCdpLock,
  });

  const reader = stream.body.getReader();
  const firstState = await readOneFrame(reader);
  expect(firstState?.kind).toBe(BROWSER_STREAM_STATE);

  // Hold the lock simulating a concurrent tab switch while settle timer fires.
  await withCdpLock(async () => {
    await Bun.sleep(50);
  });

  const settleFrame = await readOneFrame(reader);
  expect(settleFrame?.kind).toBe(BROWSER_STREAM_FRAME);
  expect(overlapCount).toBe(0);

  stream.close();
  await stream.stopped;
});

test("live stream emits content-free stream.open and stream.close telemetry; createEndedBrowserTurnStream emits neither", async () => {
  const events: { fields?: Record<string, unknown>; kind: string }[] = [];
  const logSpy = spyOn(logModule, "log").mockImplementation((kind, fields) => {
    events.push({ fields, kind });
  });
  try {
    // Ended stream emits zero telemetry.
    const ended = createEndedBrowserTurnStream("closed", "Already closed.");
    await readAllFrames(ended.body);
    expect(events.filter((e) => e.kind === "browser-turn.step")).toEqual([]);

    const fake = makeFakeBrowser();
    let clockMs = 100;
    const stream = startBrowserTurnStream({
      browser: fake.browser,
      canFillCard: false,
      now: () => clockMs,
      settleMs: 5000,
      state: createPageTurnState(),
    });
    const reader = stream.body.getReader();
    await readOneFrame(reader); // initial STATE

    const jpeg1 = Buffer.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]); // 6 bytes
    const jpeg2 = Buffer.from([0xff, 0xd8, 0x03, 0x04, 0x05, 0xff, 0xd9]); // 7 bytes
    fake.emit(
      "Page.screencastFrame",
      { data: jpeg1.toString("base64"), sessionId: 1 },
      "sess-1"
    );
    await readOneFrame(reader);
    fake.emit(
      "Page.screencastFrame",
      { data: jpeg2.toString("base64"), sessionId: 2 },
      "sess-1"
    );
    await readOneFrame(reader);

    clockMs = 450;
    stream.close("solved", "done");
    await stream.stopped;

    const stepLogs = events.filter((e) => e.kind === "browser-turn.step");
    expect(stepLogs).toEqual([
      {
        fields: {
          action: "stream.open",
          mode: "page",
          outcome: "waiting",
          serverMs: 0,
          shotBytes: 0,
        },
        kind: "browser-turn.step",
      },
      {
        fields: {
          action: "stream.close",
          frames: 2,
          mode: "page",
          outcome: "solved",
          serverMs: 350,
          shotBytes: jpeg1.length + jpeg2.length,
        },
        kind: "browser-turn.step",
      },
    ]);
    expect(JSON.stringify(stepLogs)).not.toContain("shop.example");
  } finally {
    logSpy.mockRestore();
  }
});
