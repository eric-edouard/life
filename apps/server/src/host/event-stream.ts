import { INTERNAL_ERROR, ProtocolError } from "@modelcontextprotocol/server";
import { z } from "zod";
import { clock } from "../core/clock";
import { MAX_POLL_WAIT_MS, PollParams } from "../events/events";
import type { Reader } from "../memory/visibility";
import { type Poll, pollEvents, watchEventSignal } from "./event-poll";

// MCP Events' push delivery (`events/stream`, the extension's "Push-Based Delivery"): one long-lived request per
// subscription, its events sent as they come. The same reads as `events/poll` (`pollEvents`: its filter, facts only,
// what is hidden from the reader), from the cursor the stream reached; nothing kept once the client goes.

/** `events/stream`'s params: a poll's, with the client's suggested heartbeat instead of `wait` and `maxEvents`. */
export const StreamParams = PollParams.omit({
  maxEvents: true,
  wait: true,
}).extend({
  heartbeatMs: z.int().positive().optional(),
});

/** The heartbeat granted when the client suggests none: the spec's recommended default. */
const HEARTBEAT_MS = 30_000;
/** The shortest heartbeat granted; the longest stays under the public port's idle cut (`PUBLIC_IDLE_S`). */
const MIN_HEARTBEAT_MS = 5000;
/** Open streams at once, across clients: each holds a server and a file watch. */
const MAX_EVENT_STREAMS = 32;
// The extension's code for a server-imposed limit.
const RESOURCE_EXHAUSTED = -32_025;

let openStreams = 0;

/** A frame of the stream: one `notifications/events/*` method and its params (the caller adds the subscription id). */
type Send = (method: string, params: Record<string, unknown>) => Promise<void>;

/**
 * Streams `p`'s events to `send` until the client goes (`abort`) or its token expires (`endsAt`, ms): first
 * `notifications/events/active` (the cursor, whether a gap skipped events, the heartbeat granted), then each event as
 * its signal brings it (`watchEventSignal`), and a heartbeat with the cursor whenever `heartbeatMs` passes with nothing
 * sent. An invalid subscription throws before anything is sent, so the client gets an error and no stream. A failed
 * read is a `notifications/events/error`, tried again a heartbeat later; a failed send ends the stream.
 */
export async function streamEvents(
  p: z.infer<typeof StreamParams>,
  agent: string | undefined,
  reader: Reader,
  abort: AbortSignal,
  endsAt: number | undefined,
  send: Send
) {
  if (openStreams >= MAX_EVENT_STREAMS) {
    throw new ProtocolError(RESOURCE_EXHAUSTED, "Too many open event streams", {
      limit: "subscriptions",
      max: MAX_EVENT_STREAMS,
    });
  }
  const heartbeatMs = Math.min(
    Math.max(p.heartbeatMs ?? HEARTBEAT_MS, MIN_HEARTBEAT_MS),
    MAX_POLL_WAIT_MS
  );
  const read = (from: string | null) =>
    pollEvents({ ...p, cursor: from }, agent, reader);
  const first = await read(p.cursor);
  openStreams += 1;
  let { cursor } = p;
  let sentAt = performance.now();
  let count = 0;
  const frame = async (method: string, params: Record<string, unknown>) => {
    await send(method, params);
    sentAt = performance.now();
  };
  /** Sends a page: a gap first (a fresh `active`), then each event with a cursor safe to keep (the page's own on its last). */
  const deliver = async (r: Poll, isFirst: boolean) => {
    if (isFirst || r.truncated) {
      const isAhead = r.events.length > 0;
      await frame("notifications/events/active", {
        cursor: isAhead ? cursor : r.cursor,
        heartbeatMs,
        truncated: r.truncated,
      });
    }
    for (const [i, e] of r.events.entries()) {
      // biome-ignore lint/performance/noAwaitInLoops: a stream's frames go in order
      await frame("notifications/events/event", {
        ...e,
        cursor: i === r.events.length - 1 ? r.cursor : cursor,
      });
    }
    count += r.events.length;
    cursor = r.cursor ?? cursor;
  };
  /** A signal heard and not yet read; `wake` ends the pause under way. */
  let isSignalled = false;
  let wake: ((why: "signal") => void) | undefined;
  const stop = watchEventSignal(p.name, () => {
    isSignalled = true;
    wake?.("signal");
  });
  /** Waits up to `ms`: for a signal (unless `isDeaf`), the client going or the token's end ("end"). */
  const pause = (ms: number, isDeaf = false) =>
    new Promise<"beat" | "end" | "signal">((resolve) => {
      const left = endsAt === undefined ? ms : endsAt - clock().getTime();
      if (abort.aborted || left <= 0) {
        resolve("end");
        return;
      }
      if (isSignalled && !isDeaf) {
        isSignalled = false;
        resolve("signal");
        return;
      }
      const done = (why: "beat" | "end" | "signal") => {
        clearTimeout(beat);
        clearTimeout(expiry);
        abort.removeEventListener("abort", atEnd);
        wake = undefined;
        if (why === "signal") {
          isSignalled = false;
        }
        resolve(why);
      };
      const atEnd = () => done("end");
      const beat = setTimeout(() => done("beat"), ms);
      const expiry = setTimeout(atEnd, left);
      abort.addEventListener("abort", atEnd);
      if (!isDeaf) {
        wake = done;
      }
    });
  try {
    await deliver(first, true);
    let woke = first.hasMore ? "signal" : await pause(heartbeatMs);
    while (woke !== "end") {
      let r: Poll;
      try {
        // biome-ignore lint/performance/noAwaitInLoops: each read starts from the cursor the last one reached
        r = await read(cursor);
      } catch {
        await frame("notifications/events/error", {
          error: {
            code: INTERNAL_ERROR,
            message: "Reading Life's events failed",
          },
        });
        woke = await pause(heartbeatMs, true);
        continue;
      }
      await deliver(r, false);
      // A beat is a full heartbeat since the last frame (`pause` waits what is left of it).
      if (woke === "beat" && r.events.length === 0 && !r.truncated) {
        await frame("notifications/events/heartbeat", { cursor });
      }
      woke = r.hasMore
        ? "signal"
        : await pause(Math.max(0, heartbeatMs - (performance.now() - sentAt)));
    }
  } finally {
    stop();
    openStreams -= 1;
  }
  return count;
}
