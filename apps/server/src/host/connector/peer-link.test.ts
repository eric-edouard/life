import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RecvStream, SendStream } from "@number0/iroh";

import {
  decodePeerInviteToken,
  encodePeerInviteToken,
  handlePeerConnection,
  handlePeerPairConnection,
  PeerAck,
  type PeerStreamConnection,
} from "./peer-link";
import {
  appendPeerExchange,
  createPeerInvite,
  readPendingPeerInbox,
  recordPairedPeer,
  setPeerPaused,
  unpairPeer,
} from "./peer-store";

const peerIdOf = (label: string) =>
  createHash("sha256").update(label).digest("hex");

const dirs: string[] = [];
const makeDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-peer-link-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
});

function fakeConnection(payload: string): {
  closed: { code: bigint; reason: string }[];
  connection: PeerStreamConnection;
  readAccepted: () => boolean;
  written: () => string;
} {
  let accepted = false;
  const out: number[] = [];
  const closed: { code: bigint; reason: string }[] = [];
  const recv: Pick<RecvStream, "readToEnd"> = {
    readToEnd: (limit: number) => {
      const buf = Buffer.from(payload, "utf8");
      if (buf.length > limit) {
        return Promise.reject(new Error("frame too large"));
      }
      return Promise.resolve([...buf]);
    },
  };
  const send: Pick<SendStream, "finish" | "writeAll"> = {
    finish: () => Promise.resolve(),
    writeAll: (bytes: number[]) => {
      out.push(...bytes);
      return Promise.resolve();
    },
  };
  const connection: PeerStreamConnection = {
    acceptBi: () => {
      accepted = true;
      return Promise.resolve({ recv, send });
    },
    close: (code, reason) => {
      closed.push({ code, reason: Buffer.from(reason).toString("utf8") });
    },
  };
  return {
    closed,
    connection,
    readAccepted: () => accepted,
    written: () => Buffer.from(out).toString("utf8"),
  };
}

describe("peer-link", () => {
  test("invite token round-trips and rejects malformed tokens", () => {
    const mac = peerIdOf("maya-mac");
    const token = encodePeerInviteToken({ code: "abc123", mac, name: "Maya" });
    expect(decodePeerInviteToken(token)).toEqual({
      code: "abc123",
      mac,
      name: "Maya",
    });
    expect(() => decodePeerInviteToken("not-a-token")).toThrow();
  });

  test("rejects unpaired (401) and paused (403) peers before reading a byte", async () => {
    const dir = makeDir();
    const strangerId = peerIdOf("stranger");
    const stranger = fakeConnection(
      JSON.stringify({ exchangeId: "pex_1", kind: "ask", text: "hi" })
    );
    await handlePeerConnection(stranger.connection, strangerId, dir);
    expect(stranger.readAccepted()).toBe(false);
    expect(stranger.closed[0]?.code).toBe(401n);

    const leoId = peerIdOf("leo");
    recordPairedPeer({ endpointId: leoId, name: "Leo" }, dir);
    setPeerPaused("Leo", true, dir);
    const paused = fakeConnection(
      JSON.stringify({ exchangeId: "pex_2", kind: "ask", text: "hi" })
    );
    await handlePeerConnection(paused.connection, leoId, dir);
    expect(paused.readAccepted()).toBe(false);
    expect(paused.closed[0]?.code).toBe(403n);

    // After unpair, closes with 401.
    unpairPeer("Leo", dir);
    const revoked = fakeConnection(
      JSON.stringify({ exchangeId: "pex_3", kind: "ask", text: "hi" })
    );
    await handlePeerConnection(revoked.connection, leoId, dir);
    expect(revoked.readAccepted()).toBe(false);
    expect(revoked.closed[0]?.code).toBe(401n);
  });

  test("pairs over life/peer-pair/1 and accepts valid asks while rejecting spoofed/duplicate replies", async () => {
    const dir = makeDir();
    const { code } = createPeerInvite({ name: "Maya", trust: "direct" }, dir);
    const leoId = peerIdOf("leo");

    // Invalid endpoint ID closed with 401.
    const badId = fakeConnection(JSON.stringify({ code, name: "Leo" }));
    await handlePeerPairConnection(badId.connection, "not-hex", dir);
    expect(badId.closed[0]?.code).toBe(401n);

    // Valid pairing succeeds.
    const pairConn = fakeConnection(JSON.stringify({ code, name: "Leo" }));
    await handlePeerPairConnection(pairConn.connection, leoId, dir);
    expect(JSON.parse(pairConn.written())).toEqual({ name: "Maya", ok: true });

    // Oversized frame rejected cleanly.
    const huge = fakeConnection("x".repeat(70_000));
    await handlePeerConnection(huge.connection, leoId, dir);
    expect(PeerAck.parse(JSON.parse(huge.written())).ok).toBe(false);

    // Valid inbound ask enqueues to inbox.
    const askConn = fakeConnection(
      JSON.stringify({
        exchangeId: "pex_in_1",
        kind: "ask",
        text: "Are we free Friday?",
      })
    );
    await handlePeerConnection(askConn.connection, leoId, dir);
    expect(JSON.parse(askConn.written())).toEqual({
      id: "pex_in_1",
      ok: true,
    });
    expect(readPendingPeerInbox(dir)).toHaveLength(1);

    // Unsolicited reply (no open outbound ask) is rejected.
    const unsol = fakeConnection(
      JSON.stringify({
        exchangeId: "pex_unknown",
        kind: "reply",
        text: "Spoofed reply",
      })
    );
    await handlePeerConnection(unsol.connection, leoId, dir);
    expect(PeerAck.parse(JSON.parse(unsol.written())).ok).toBe(false);

    // Matching open outbound ask accepts one reply and rejects a duplicate.
    appendPeerExchange(
      {
        at: "2026-12-25T10:00:00.000Z",
        direction: "outbound",
        exchangeId: "pex_out_1",
        kind: "ask",
        peerId: leoId,
        peerName: "Leo",
        text: "Did you book dinner?",
      },
      dir
    );
    const rep1 = fakeConnection(
      JSON.stringify({
        exchangeId: "pex_out_1",
        kind: "reply",
        text: "Booked for 8pm.",
      })
    );
    await handlePeerConnection(rep1.connection, leoId, dir);
    expect(JSON.parse(rep1.written())).toEqual({ id: "pex_out_1", ok: true });

    const repDup = fakeConnection(
      JSON.stringify({
        exchangeId: "pex_out_1",
        kind: "reply",
        text: "Second spoofed reply",
      })
    );
    await handlePeerConnection(repDup.connection, leoId, dir);
    expect(PeerAck.parse(JSON.parse(repDup.written())).ok).toBe(false);
  });

  test("declined frame requires matching open outbound ask and rejects unknown, settled, unpaired, or paused peers", async () => {
    const dir = makeDir();
    const peerId = peerIdOf("peer-decline-link");
    recordPairedPeer(
      { endpointId: peerId, name: "Mina", trust: "ask_first" },
      dir
    );

    // Refused: no matching open outbound ask.
    const unknown = fakeConnection(
      JSON.stringify({
        exchangeId: "pex_missing",
        kind: "declined",
        reason: "declined",
      })
    );
    await handlePeerConnection(unknown.connection, peerId, dir);
    expect(PeerAck.parse(JSON.parse(unknown.written())).ok).toBe(false);

    // Allowed: matching open outbound ask settles exchange and enqueues declined inbox item.
    appendPeerExchange(
      {
        at: "2026-12-25T10:00:00.000Z",
        direction: "outbound",
        exchangeId: "pex_open_decline",
        kind: "ask",
        peerId,
        peerName: "Mina",
        text: "Free tomorrow?",
      },
      dir
    );
    const valid = fakeConnection(
      JSON.stringify({
        exchangeId: "pex_open_decline",
        kind: "declined",
        reason: "declined",
      })
    );
    await handlePeerConnection(valid.connection, peerId, dir);
    expect(PeerAck.parse(JSON.parse(valid.written()))).toEqual({
      id: "pex_open_decline",
      ok: true,
    });
    expect(readPendingPeerInbox(dir)).toMatchObject([
      {
        exchangeId: "pex_open_decline",
        kind: "declined",
        peerId,
        reason: "declined",
      },
    ]);

    // Refused: duplicate declined frame on already-settled exchange.
    const dup = fakeConnection(
      JSON.stringify({
        exchangeId: "pex_open_decline",
        kind: "declined",
        reason: "declined",
      })
    );
    await handlePeerConnection(dup.connection, peerId, dir);
    expect(PeerAck.parse(JSON.parse(dup.written())).ok).toBe(false);

    // Refused: paused peer closes with 403 before reading a byte.
    setPeerPaused(peerId, true, dir);
    const paused = fakeConnection(
      JSON.stringify({
        exchangeId: "pex_open_decline",
        kind: "declined",
        reason: "declined",
      })
    );
    await handlePeerConnection(paused.connection, peerId, dir);
    expect(paused.readAccepted()).toBe(false);
    expect(paused.closed[0]?.code).toBe(403n);
  });
});
