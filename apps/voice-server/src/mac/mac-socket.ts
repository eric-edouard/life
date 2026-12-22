// The Mac helper's one WebSocket (apps/voice-quiet), opened with the Mac's token at protocol
// MAC_PROTOCOL; another protocol is refused (routes/sync.ts). The helper is a sensor: it reports raw
// facts, and every rule lives here (docs/sync.md).
//
// Its events and the watermark they move are mac-events.ts's. The helper sends an ordered heartbeat every 10 s after draining its outbox (and a protocol ping every
// 30 s, for its own liveness only). A hello means the Mac is awake.
//
// ponytail: one replica, socket state in memory. The dictation state and when the Mac was heard
// are in mac_watch, so a restart falls back to them.

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { macEngines } from "@voice/db/schema";
import type { Server } from "bun";
import { z } from "zod";

import type { MacView } from "../shared/index";
import { OffsetInstant } from "../shared/index";
import { macRow, record } from "../store/index";
import type { ConnectionEvent } from "./mac-connection";
import { connected, transitionConnection } from "./mac-connection";
import { macEvents } from "./mac-events";
import type { Session, Socket } from "./mac-types";
import { macView } from "./mac-watch-view";
import { dictatingSince } from "./quiet-dictation";

// The helper's socket protocol: 3 = hello and heartbeat always carry ordered proof (`at`,
// `lastSeq`); 2 sent raw events and output; 1 sent ranges and answers.
export const MAC_PROTOCOL = 3;

// The Mac silent this long is off, or its helper is gone.
const MAC_SILENCE_MS = 2 * 3_600_000;

// Up to when audio may go to transcription as far as the Mac is concerned: nothing dictated to it
// before then can be missing from the quiet ranges. Its watermark; `now` once it is asleep or was
// silent for MAC_SILENCE_MS (off, or the helper gone, which the owner accepts), or before the
// helper ever spoke. Silence frees nothing while a dictation is pending: the watermark then stops
// at its start, before the last frame heard (`macView`), and holds until it is a range.
// The cutter closes no block ending after it (cutter.ts), and the job worker sends no job ending
// after it (jobs.ts `claim`). Cases in apps/server/fixtures/mac-vouches.json.
export function vouchedThrough(watch: MacView | null, now = clock()) {
  const mark = watch ? new Date(watch.watchedThrough) : now;
  const free =
    !watch ||
    watch.asleep ||
    (now.getTime() - Date.parse(watch.heardAt) >= MAC_SILENCE_MS &&
      mark.getTime() >= Date.parse(watch.heardAt));
  return free && now > mark ? now : mark;
}

// Not strict: a newer helper may add fields, and an older server must still hear it.
const Hello = z.object({
  at: OffsetInstant,
  engines: z.array(z.enum(macEngines)),
  lastSeq: z.int().min(0),
  type: z.literal("hello"),
});
const Heartbeat = z.object({
  at: OffsetInstant,
  lastSeq: z.int().min(0),
  type: z.literal("heartbeat"),
});
const FromMac = z.union([Hello, Heartbeat]);

export type MacSocket = ReturnType<typeof macSocket>;

export function macSocket(db: Db, { readMacWatch = () => macRow(db) } = {}) {
  // The socket that said hello last.
  let current: Socket | null = null;
  let onState: (() => void) | null = null;
  const connection = {
    apply: (ws: Socket, event: ConnectionEvent) => {
      ws.data.connection = transitionConnection(ws.data.connection, event);
    },
    read: (ws: Socket) => ws.data.connection,
  };
  const events = macEvents(db, () => onState?.(), connection);
  // Events go through the rules; a hello and a heartbeat continue to the socket.
  const readFrame = (ws: Socket, raw: string | Buffer) => {
    try {
      const body: unknown = JSON.parse(String(raw));
      const type = (body as { type?: unknown } | null)?.type;
      if (type === "mic" || type === "sleep") {
        events.event(ws, body);
        return null;
      }
      const message = FromMac.safeParse(body);
      if (message.success) {
        return message.data;
      }
      record(db, "mac.ignored", { bytes: String(raw).length });
      return null;
    } catch {
      record(db, "mac.ignored", { bytes: String(raw).length });
      return null;
    }
  };
  const handleHello = (ws: Socket, message: z.infer<typeof Hello>) => {
    record(db, "mac.hello", {
      engines: message.engines.join(","),
    });
    current = ws;
    connection.apply(ws, { engines: message.engines, kind: "hello" });
    events.hello(ws, message);
    onState?.();
  };
  return {
    // When the dictation under way began, while the open socket's rules still count it.
    dictatingSince: () => {
      const row = current ? readMacWatch() : undefined;
      const since = row ? dictatingSince(row.state, clock().getTime()) : null;
      return since === null ? null : new Date(since).toISOString();
    },
    // The live view while a socket said hello, else null (the stored row stands).
    // Strictly bounded by acknowledged helper proof (`heardAt`), never wall `clock()`.
    live(): MacView | null {
      const row = current ? readMacWatch() : undefined;
      return current && row
        ? macView({
            heardAt: current.data.connection.heardAt,
            state: row.state,
          })
        : null;
    },
    // Called whenever the watermark may move: a hello, an event, the rules settling.
    onState(listener: () => void) {
      onState = listener;
    },
    // Asks the Mac helper to flush any pending capture events and reply with a fresh ordered
    // proof immediately, rather than waiting up to 10 s for the next periodic heartbeat.
    requestProof(): boolean {
      return (
        (current?.send(JSON.stringify({ type: "proof.request" })) ?? 0) !== 0
      );
    },
    // Since when a refused event blocks the watermark, else null (`mac.stuck` recorded it). The
    // conversations ending after it are held by the watermark (grouping.ts: waiting reason
    // macAway).
    stuckSince(): Date | null {
      const since = readMacWatch()?.state.blockedSince ?? null;
      return since === null ? null : new Date(since);
    },
    // Called once the Mac's token passed, with Hono's env: Bun's server, or nothing under
    // `app.request` (then false).
    upgrade(request: Request, env: unknown) {
      return (
        (env as Server<Session> | undefined)?.upgrade(request, {
          data: { connection: connected() },
        }) ?? false
      );
    },
    // `vouchedThrough` on the live view, else the stored row.
    vouchedThrough(now = clock()) {
      const live = this.live();
      const row = live ? undefined : readMacWatch();
      return vouchedThrough(live ?? (row ? macView(row) : null), now);
    },
    websocket: {
      close(ws: Socket, code: number, reason: string) {
        // Not current: a newer socket took over, or this one never said hello.
        record(db, "mac.close", {
          code,
          current: ws === current,
          reason: reason.slice(0, 100),
        });
        if (ws !== current) {
          return;
        }
        current = null;
        events.closed(ws);
        connection.apply(ws, { kind: "closed" });
        onState?.();
      },
      // The helper's heartbeats every 10 s keep it under this.
      idleTimeout: 70,
      message(ws: Socket, raw: string | Buffer) {
        if (
          ws.data.connection.phase === "failed" ||
          ws.data.connection.phase === "disconnected"
        ) {
          return;
        }
        const message = readFrame(ws, raw);
        if (!message) {
          return;
        }
        if (message.type === "heartbeat") {
          events.heard(ws, Date.parse(message.at), message.lastSeq);
          return;
        }
        handleHello(ws, message);
      },
      // The helper waits for this before its outbox. A file no welcome has numbered yet (the old one
      // lost) goes above the last applied, so it is never taken for a resend; a numbered one keeps its
      // seqs, so an event applied whose ack was lost is acked again, never applied again out of order.
      open(ws: Socket) {
        record(db, "mac.open", { replaced: current !== null });
        const row = readMacWatch();
        ws.send(
          JSON.stringify({ lastSeq: row?.lastSeq ?? 0, type: "welcome" })
        );
      },
    },
  };
}
