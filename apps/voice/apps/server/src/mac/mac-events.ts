// The Mac's events and its watermark (mac-socket.ts carries them; the rules are shared/quiet-dictation.ts and quiet-ranges.ts).
//
// Its events: {type: "mic", seq, at, capturing} whenever the set of processes with the microphone
// on changes, and {type: "sleep", seq, at} before the Mac sleeps. Each is applied once (a seq no
// greater than the last applied is a resend), turned into quiet ranges by the dictation rules
// (shared/quiet-dictation.ts, quiet-ranges.ts `applyMacEvent`) and answered {type: "ack", seq}; the helper keeps
// an event until the ack and resends it on every new socket, before its {type: "hello", engines,
// running}. An event that can't be applied (invalid, or the database) closes the socket unacked and
// blocks the watermark until an event applies again (`blockMac`, `mac.stuck`): events apply only
// in the order sent, and nothing after the refused one is vouched for (fail closed).
//
// The watermark: advances strictly from ordered, acknowledged helper proof (an applied event, a
// hello or heartbeat whose `lastSeq` is already applied), capped at server time and held back to a
// dictation not yet among the ranges. A stalled or closed socket freezes at the last proof heard;
// it never advances by wall clock alone, nor on a ping, a pong or a model answer.

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { z } from "zod";
import {
  type DictatedRange,
  isDictationApp,
  type MacReport,
  nextChange,
} from "../shared/quiet-dictation";
import { OffsetInstant } from "../shared/wire";
import { logged } from "../store/error-reporting";
import { record } from "../store/events";
import {
  applyMacEvent,
  blockMac,
  macRow,
  settleMac,
  storeMacHeard,
} from "../store/quiet-ranges";
import type { ConnectionEvent, ConnectionState } from "./mac-connection";
import type { Socket } from "./mac-types";

// Close codes when an event is refused: invalid (the helper drops it), or a seq behind what was
// applied (its next welcome renumbers it).
const MAC_INVALID = 4400;
const MAC_BEHIND = 4409;

// Not strict, nor are the answers: a newer helper may add fields, and an older server must still
// hear it.
const Seq = z.int().min(1);
const EventFrame = z.discriminatedUnion("type", [
  z.object({
    at: OffsetInstant,
    capturing: z.array(z.string().min(1).max(200)).max(200),
    seq: Seq,
    type: z.literal("mic"),
  }),
  z.object({ at: OffsetInstant, seq: Seq, type: z.literal("sleep") }),
]);

/** The events side of the Mac's socket; `changed` is called whenever the watermark may move. */
export function macEvents(
  db: Db,
  changed: () => void,
  connection: {
    read: (ws: Socket) => ConnectionState;
    apply: (ws: Socket, event: ConnectionEvent) => void;
  }
) {
  // Records an applied event. Only dictation apps are named: the other processes capturing (calls,
  // browsers) are counted, never stored. The helper's own log names them, to find a missing app.
  const told = (fact: MacReport, ranges: DictatedRange[]) => {
    const capturing = fact.kind === "mic" ? fact.capturing : [];
    const dictating = capturing.filter(isDictationApp);
    record(db, "mac.event", {
      dictating: fact.kind === "mic" ? dictating.join(",") : null,
      kind: fact.kind,
      others: capturing.length - dictating.length,
    });
    for (const r of ranges) {
      record(db, "quiet_range.stored", {
        seconds: (r.endedAt - r.startedAt) / 1000,
        source: r.source,
      });
    }
  };
  // Settles the dictation rules strictly up to `known` (acknowledged helper proof, never wall clock).
  const settleAt = (known: Date) => {
    const state = macRow(db)?.state;
    const due = state ? nextChange(state) : null;
    if (due !== null && due <= known.getTime()) {
      logged(db, "mac settle", () => settleMac(db, known));
    }
  };
  // Closes the socket and holds the watermark until an event applies again: a stuck Mac, shown as
  // `mac.stuck` and as macAway on the conversations it holds. The close code says why (MAC_INVALID:
  // the helper drops that event; MAC_BEHIND: its next welcome renumbers it; 1011: it tries again).
  const refuse = (ws: Socket, why: string, code: number) => {
    connection.apply(ws, { kind: "refused" });
    logged(db, "mac block not stored", () =>
      record(db, "mac.stuck", {
        since: blockMac(db, { lost: code === MAC_INVALID }).toISOString(),
        why,
      })
    );
    changed();
    ws.close(code, why);
  };

  return {
    // The socket closed: the last proof heard stands.
    closed(ws: Socket) {
      logged(db, "mac watch not stored", () => {
        storeMacHeard(db, connection.read(ws).heardAt);
        settleMac(db, connection.read(ws).heardAt);
      });
    },
    // Applies an event and acks it on the same socket. Whatever stops that (an invalid frame, the
    // database) closes the socket unacked and blocks the watermark: the helper sends it again, in
    // order, on the next one, and its applying clears the block.
    event(ws: Socket, body: unknown) {
      const parsed = EventFrame.safeParse(body);
      if (!parsed.success) {
        record(db, "mac.event_invalid", {
          issue: parsed.error.issues[0]?.message.slice(0, 100) ?? null,
        });
        return refuse(ws, "invalid event", MAC_INVALID);
      }
      const { data } = parsed;
      // In server time: a Mac clock running ahead puts no hold or range in the server's future.
      const sent = Date.parse(data.at);
      const at = Math.min(sent, clock().getTime());
      const fact: MacReport =
        data.type === "mic"
          ? { at, capturing: data.capturing, kind: "mic" }
          : { at, kind: "sleep" };
      try {
        const applied = applyMacEvent(db, { ...fact, sent, seq: data.seq });
        if (applied === "behind") {
          record(db, "mac.seq_behind", { seq: data.seq });
          return refuse(ws, "seq behind", MAC_BEHIND);
        }
        if (applied) {
          told(fact, applied.ranges);
        }
      } catch (error: unknown) {
        record(db, "mac.event_failed", {
          error: String(error).slice(0, 100),
          seq: data.seq,
        });
        return refuse(ws, "event not stored", 1011);
      }
      connection.apply(ws, { at: new Date(at), kind: "proof" });
      ws.send(JSON.stringify({ seq: data.seq, type: "ack" }));
      settleAt(connection.read(ws).heardAt);
      changed();
    },
    // Advances `ws`'s vouched watermark from ordered helper proof, capped at server time and refused
    // if `claimedSeq` names an event the server has not applied yet (fail closed).
    heard(ws: Socket, atMs: number, claimedSeq: number) {
      if (
        !(connection.read(ws).engines && connection.read(ws).phase !== "failed")
      ) {
        return;
      }
      const appliedSeq = macRow(db)?.lastSeq ?? 0;
      if (claimedSeq > appliedSeq) {
        return;
      }
      const capped = Math.min(atMs, clock().getTime());
      if (capped > connection.read(ws).heardAt.getTime()) {
        connection.apply(ws, { at: new Date(capped), kind: "proof" });
      }
      settleAt(connection.read(ws).heardAt);
      changed();
    },
    // A hello: the Mac is awake (it opens a socket only then). Its `lastSeq` past the last applied event blocks the
    // watermark (fail closed, so even a fresh DB never persists epoch 0, which would fail open).
    hello(ws: Socket, { at, lastSeq }: { at: string; lastSeq: number }) {
      const row = macRow(db);
      if (lastSeq > (row?.lastSeq ?? 0)) {
        logged(db, "mac block not stored", () => {
          blockMac(db);
        });
        connection.apply(ws, {
          at: macRow(db)?.heardAt ?? clock(),
          kind: "proof",
        });
        logged(db, "mac watch not stored", () => {
          storeMacHeard(db, connection.read(ws).heardAt, { awake: true });
        });
        return;
      }
      const helloAt = Math.min(Date.parse(at), clock().getTime());
      connection.apply(ws, {
        at: new Date(Math.max(helloAt, row?.heardAt.getTime() ?? 0)),
        kind: "proof",
      });
      logged(db, "mac watch not stored", () => {
        storeMacHeard(db, connection.read(ws).heardAt, { awake: true });
      });
      settleAt(connection.read(ws).heardAt);
    },
  };
}
