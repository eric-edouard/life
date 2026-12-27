import { INTERNAL_ERROR, ProtocolError } from "@modelcontextprotocol/server";
import { z } from "zod";

import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { MAX_POLL_WAIT_MS, PollParams } from "../../events/events";
import type { Reader } from "../../memory/corrections/corrections";
import { linkChecks } from "../connector/link-admission";
import type { Stored } from "../connector/oauth-store";
import { isPairedToken } from "../connector/oauth-store";
import type { Poll } from "./event-poll";
import { pollEvents, watchEventSignal } from "./event-poll";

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
  send: Send,
  auth?: { clientId: string; extra?: Record<string, unknown> }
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
  const now = () => clock().getTime();
  // A local revocation wakes an idle stream. Re-read before every frame for changes from another process.
  const revoked = new AbortController();
  const check = (state?: Stored) => {
    if (auth && !isPairedToken(auth.clientId, auth.extra ?? {}, state))
      revoked.abort();
  };
  const signal = AbortSignal.any([abort, revoked.signal]);
  const isEnded = () =>
    signal.aborted || (endsAt !== undefined && now() >= endsAt);
  const read = (from: string | null) =>
    pollEvents({ ...p, cursor: from }, agent, reader);
  /** A signal heard and not yet read; `wake` ends the pause under way. */
  let isSignalled = false;
  let wake: ((why: "signal") => void) | undefined;
  // Armed before the first read so no change falls between them; its arming run (synchronous) is that read's, not news.
  const stop = watchEventSignal(
    p.name,
    () => {
      isSignalled = true;
      wake?.("signal");
    },
    "events/stream"
  );
  isSignalled = false;
  let { cursor } = p;
  let sentAt = now();
  let count = 0;
  const frame = async (method: string, params: Record<string, unknown>) => {
    check();
    if (isEnded()) return;
    await send(method, params);
    if (method === "notifications/events/event") count += 1;
    sentAt = now();
  };
  /** Sends a page: a gap first (a fresh `active`), then each event with a cursor safe to keep (the page's own on its last). */
  let gapAnnounced = false;
  const deliver = async (r: Poll, isFirst: boolean) => {
    if (isFirst || (r.truncated && !gapAnnounced)) {
      await frame("notifications/events/active", {
        cursor: r.events.length > 0 ? cursor : r.cursor,
        heartbeatMs,
        truncated: r.truncated,
      });
    }
    gapAnnounced ||= r.truncated;
    for (const [i, e] of r.events.entries()) {
      if (isEnded()) break;
      await frame("notifications/events/event", {
        ...e,
        cursor: i === r.events.length - 1 ? r.cursor : cursor,
      });
    }
    cursor = r.cursor ?? cursor;
    if (!r.hasMore) {
      gapAnnounced = false;
    }
  };
  /** Waits up to `ms` for a signal (unless `isDeaf`); "end" once the client went or the token ended. */
  const pause = (ms: number, isDeaf = false) =>
    new Promise<"beat" | "end" | "signal">((resolve) => {
      if (isEnded()) {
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
        signal.removeEventListener("abort", atEnd);
        wake = undefined;
        if (why === "signal") {
          isSignalled = false;
        }
        resolve(why);
      };
      const atEnd = () => done("end");
      const beat = setTimeout(() => done("beat"), ms);
      const expiry =
        endsAt === undefined ? undefined : setTimeout(atEnd, endsAt - now());
      signal.addEventListener("abort", atEnd);
      if (!isDeaf) {
        wake = done;
      }
    });
  /** What is left of the heartbeat since the last frame. */
  const beatLeft = () => Math.max(0, heartbeatMs - (now() - sentAt));
  // Counted before the first await, so streams opened together never pass the cap together.
  openStreams += 1;
  if (auth) linkChecks.add(check);
  try {
    const first = await read(p.cursor);
    await deliver(first, true);
    let woke = first.hasMore ? "signal" : await pause(beatLeft());
    while (woke !== "end" && !isEnded()) {
      let r: Poll;
      try {
        r = await read(cursor);
      } catch (e) {
        log("source.read", { ...errorOf(e), ok: false, what: "events/stream" });
        await frame("notifications/events/error", {
          error: {
            code: INTERNAL_ERROR,
            message: "Reading Life's events failed",
          },
        });
        woke = await pause(heartbeatMs, true);
        continue;
      }
      if (isEnded()) {
        break;
      }
      await deliver(r, false);
      if (r.events.length === 0 && !r.truncated && beatLeft() === 0) {
        await frame("notifications/events/heartbeat", { cursor });
      }
      woke = r.hasMore ? "signal" : await pause(beatLeft());
    }
  } finally {
    linkChecks.delete(check);
    stop();
    openStreams -= 1;
  }
  // Expiry can wake an idle stream before its next heartbeat sees an external revoke.
  if (!signal.aborted) check();
  return { count, revoked: revoked.signal.aborted };
}
