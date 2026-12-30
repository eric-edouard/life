import { randomBytes } from "node:crypto";

import type {
  Endpoint as IrohEndpoint,
  RecvStream,
  SendStream,
} from "@number0/iroh";
import { z } from "zod";

import { clock } from "../../core/clock";
import { redact } from "../../core/redact";
import {
  appendPeerExchange,
  enqueuePeerInbox,
  findInboundExchange,
  findOpenOutboundExchange,
  PEER_ENDPOINT_ID,
  PeerDeclineReason,
  peerStatusOf,
  provePeerInvite,
  readPeerState,
  touchPeerSeen,
} from "./peer-store";

// Life-to-Life Peer Link protocol over iroh (`mac-link.ts`):
// - `life/peer-pair/1`: one-time invite pairing proof (max 4 KiB).
// - `life/peer/1`: authenticated peer ask/reply JSON frames (max 64 KiB); unpaired IDs closed with 401 and paused
//   peers closed with 403 before a single byte is read.

export const PEER_PAIR_ALPN = [...Buffer.from("life/peer-pair/1")];
export const PEER_ALPN = [...Buffer.from("life/peer/1")];
export const PEER_PAIR_BYTES = 4 * 1024;
export const PEER_FRAME_BYTES = 64 * 1024;
export const PEER_DIAL_TIMEOUT_MS = 15_000;

const INVITE_PREFIX = "life-peer:";

export const PeerInviteTokenPayload = z
  .object({
    code: z.string().min(1).max(200),
    mac: z.string().regex(PEER_ENDPOINT_ID),
    name: z.string().min(1).max(120),
  })
  .strict();
export type PeerInviteTokenPayload = z.infer<typeof PeerInviteTokenPayload>;

export const PeerPairRequest = z
  .object({
    code: z.string().min(1).max(200),
    name: z.string().min(1).max(120),
  })
  .strict();

export const PeerPairResponse = z.discriminatedUnion("ok", [
  z.object({ name: z.string().min(1).max(120), ok: z.literal(true) }).strict(),
  z
    .object({ error: z.string().min(1).max(200), ok: z.literal(false) })
    .strict(),
]);
export type PeerPairResponse = z.infer<typeof PeerPairResponse>;

export const PeerFrame = z.discriminatedUnion("kind", [
  z
    .object({
      exchangeId: z.string().min(1).max(120),
      kind: z.literal("ask"),
      text: z.string().min(1).max(32_000),
    })
    .strict(),
  z
    .object({
      exchangeId: z.string().min(1).max(120),
      kind: z.literal("reply"),
      text: z.string().min(1).max(32_000),
    })
    .strict(),
  z
    .object({
      exchangeId: z.string().min(1).max(120),
      kind: z.literal("declined"),
      reason: PeerDeclineReason.optional(),
    })
    .strict(),
]);
export type PeerFrame = z.infer<typeof PeerFrame>;

export const PeerAck = z.discriminatedUnion("ok", [
  z.object({ id: z.string().min(1).max(120), ok: z.literal(true) }).strict(),
  z
    .object({ error: z.string().min(1).max(200), ok: z.literal(false) })
    .strict(),
]);
export type PeerAck = z.infer<typeof PeerAck>;

export interface PeerStreamConnection {
  acceptBi: () => Promise<{
    recv: Pick<RecvStream, "readToEnd">;
    send: Pick<SendStream, "finish" | "writeAll">;
  }>;
  close: (errorCode: bigint, reason: number[]) => void;
}

export function encodePeerInviteToken(payload: PeerInviteTokenPayload): string {
  const checked = PeerInviteTokenPayload.parse(payload);
  return `${INVITE_PREFIX}${Buffer.from(JSON.stringify(checked)).toString("base64url")}`;
}

export function decodePeerInviteToken(token: string): PeerInviteTokenPayload {
  const trimmed = token.trim();
  if (!trimmed.startsWith(INVITE_PREFIX)) {
    throw new Error("invalid peer invite token");
  }
  const raw = Buffer.from(
    trimmed.slice(INVITE_PREFIX.length),
    "base64url"
  ).toString("utf8");
  return PeerInviteTokenPayload.parse(JSON.parse(raw));
}

function writeJson(
  send: Pick<SendStream, "finish" | "writeAll">,
  value: unknown
) {
  return send
    .writeAll([...Buffer.from(JSON.stringify(value))])
    .then(() => send.finish());
}

/** Handles one inbound `life/peer-pair/1` connection; validates remote ID and one-time invite. */
export async function handlePeerPairConnection(
  connection: PeerStreamConnection,
  remoteId: string,
  dir?: string
) {
  if (!PEER_ENDPOINT_ID.test(remoteId)) {
    connection.close(401n, [...Buffer.from("invalid peer id")]);
    return;
  }
  const stream = await connection.acceptBi();
  let response: PeerPairResponse;
  try {
    const raw = Buffer.from(
      await stream.recv.readToEnd(PEER_PAIR_BYTES)
    ).toString("utf8");
    const req = PeerPairRequest.parse(JSON.parse(raw));
    const proved = provePeerInvite(
      { code: req.code, remoteId, remoteName: req.name },
      dir
    );
    response = proved.ok
      ? { name: proved.name, ok: true }
      : { error: proved.error, ok: false };
  } catch {
    response = { error: "malformed pairing request", ok: false };
  }
  await writeJson(stream.send, response);
}

/**
 * Handles one inbound `life/peer/1` connection. Rejects unpaired (`401`) and paused (`403`) peers before reading any
 * payload bytes; validates frame size, JSON schema, reply correlation (`exchangeId` + exact `remoteId`), and rate limits.
 */
export async function handlePeerConnection(
  connection: PeerStreamConnection,
  remoteId: string,
  dir?: string
) {
  const status = peerStatusOf(remoteId, dir);
  if (status === "unknown") {
    connection.close(401n, [...Buffer.from("not a paired peer")]);
    return;
  }
  if (status === "paused") {
    connection.close(403n, [...Buffer.from("peer is paused")]);
    return;
  }
  const stream = await connection.acceptBi();
  let ack: PeerAck;
  try {
    const raw = Buffer.from(
      await stream.recv.readToEnd(PEER_FRAME_BYTES)
    ).toString("utf8");
    const frame = PeerFrame.parse(JSON.parse(raw));
    const peer = readPeerState(dir).peers[remoteId];
    if (!peer || peer.paused === true) {
      ack = { error: "peer unavailable", ok: false };
    } else if (frame.kind === "ask") {
      // Deduplicate retried asks with the same exchangeId so we never spawn duplicate turns.
      const existing = findInboundExchange(frame.exchangeId, dir);
      if (existing && existing.peerId === remoteId) {
        touchPeerSeen(remoteId, dir);
        ack = { id: frame.exchangeId, ok: true };
      } else {
        const nowIso = clock().toISOString();
        const inboxId = `pin_${randomBytes(8).toString("hex")}`;
        const queued = enqueuePeerInbox(
          {
            at: nowIso,
            exchangeId: frame.exchangeId,
            id: inboxId,
            kind: "ask",
            peerId: remoteId,
            peerName: peer.name,
            text: frame.text,
          },
          dir
        );
        if (!queued.ok) {
          ack = { error: queued.error, ok: false };
        } else {
          appendPeerExchange(
            {
              at: nowIso,
              direction: "inbound",
              exchangeId: frame.exchangeId,
              kind: "ask",
              peerId: remoteId,
              peerName: peer.name,
              text: frame.text,
            },
            dir
          );
          touchPeerSeen(remoteId, dir);
          ack = { id: frame.exchangeId, ok: true };
        }
      }
    } else if (frame.kind === "declined") {
      const openAsk = findOpenOutboundExchange(frame.exchangeId, remoteId, dir);
      if (!openAsk) {
        ack = { error: "no matching open outbound ask", ok: false };
      } else {
        const nowIso = clock().toISOString();
        const inboxId = `pin_${randomBytes(8).toString("hex")}`;
        const reason = frame.reason ?? "declined";
        const queued = enqueuePeerInbox(
          {
            at: nowIso,
            exchangeId: frame.exchangeId,
            id: inboxId,
            kind: "declined",
            peerId: remoteId,
            peerName: peer.name,
            reason,
          },
          dir
        );
        if (!queued.ok) {
          ack = { error: queued.error, ok: false };
        } else {
          appendPeerExchange(
            {
              at: nowIso,
              exchangeId: frame.exchangeId,
              kind: "declined",
              peerId: remoteId,
              reason,
            },
            dir
          );
          touchPeerSeen(remoteId, dir);
          ack = { id: frame.exchangeId, ok: true };
        }
      }
    } else {
      const openAsk = findOpenOutboundExchange(frame.exchangeId, remoteId, dir);
      if (!openAsk) {
        ack = { error: "no matching open outbound ask", ok: false };
      } else {
        const nowIso = clock().toISOString();
        const inboxId = `pin_${randomBytes(8).toString("hex")}`;
        const queued = enqueuePeerInbox(
          {
            at: nowIso,
            exchangeId: frame.exchangeId,
            id: inboxId,
            kind: "reply",
            peerId: remoteId,
            peerName: peer.name,
            text: frame.text,
          },
          dir
        );
        if (!queued.ok) {
          ack = { error: queued.error, ok: false };
        } else {
          appendPeerExchange(
            {
              at: nowIso,
              direction: "inbound",
              exchangeId: frame.exchangeId,
              kind: "reply",
              peerId: remoteId,
              text: frame.text,
            },
            dir
          );
          touchPeerSeen(remoteId, dir);
          ack = { id: frame.exchangeId, ok: true };
        }
      }
    }
  } catch {
    ack = { error: "malformed peer frame", ok: false };
  }
  await writeJson(stream.send, ack);
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("peer timed out")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Dials a remote Life over `life/peer-pair/1` using the gateway's bound iroh endpoint. */
export async function dialPeerPair(
  opts: {
    code: string;
    myName: string;
    relay: string;
    remoteId: string;
    timeoutMs?: number;
  },
  getEndpoint: () => Promise<IrohEndpoint>
): Promise<PeerPairResponse | { error: string; offline: true; ok: false }> {
  if (!PEER_ENDPOINT_ID.test(opts.remoteId)) {
    return { error: "invalid remote endpoint id", ok: false };
  }
  const timeoutMs = opts.timeoutMs ?? PEER_DIAL_TIMEOUT_MS;
  try {
    return await withTimeout(
      (async () => {
        const { EndpointAddr, EndpointId } = await import("@number0/iroh");
        const endpoint = await getEndpoint();
        const connection = await endpoint.connect(
          new EndpointAddr(EndpointId.fromString(opts.remoteId), opts.relay),
          PEER_PAIR_ALPN
        );
        try {
          const { recv, send } = await connection.openBi();
          const payload = PeerPairRequest.parse({
            code: opts.code,
            name: opts.myName.trim(),
          });
          await writeJson(send, payload);
          const raw = Buffer.from(
            await recv.readToEnd(PEER_PAIR_BYTES)
          ).toString("utf8");
          return PeerPairResponse.parse(JSON.parse(raw));
        } finally {
          connection.close(0n, []);
        }
      })(),
      timeoutMs
    );
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      offline: true,
      ok: false,
    };
  }
}

/** Sends one redacted `ask` or `reply` frame over `life/peer/1` with a bounded timeout. */
export async function sendPeerFrame(
  opts: {
    frame: PeerFrame;
    relay: string;
    remoteId: string;
    timeoutMs?: number;
  },
  getEndpoint: () => Promise<IrohEndpoint>
): Promise<PeerAck | { error: string; offline: true; ok: false }> {
  if (!PEER_ENDPOINT_ID.test(opts.remoteId)) {
    return { error: "invalid remote endpoint id", ok: false };
  }
  const sanitized = PeerFrame.parse(
    opts.frame.kind === "declined"
      ? opts.frame
      : { ...opts.frame, text: redact(opts.frame.text) }
  );
  const timeoutMs = opts.timeoutMs ?? PEER_DIAL_TIMEOUT_MS;
  try {
    return await withTimeout(
      (async () => {
        const { EndpointAddr, EndpointId } = await import("@number0/iroh");
        const endpoint = await getEndpoint();
        const connection = await endpoint.connect(
          new EndpointAddr(EndpointId.fromString(opts.remoteId), opts.relay),
          PEER_ALPN
        );
        try {
          const { recv, send } = await connection.openBi();
          await writeJson(send, sanitized);
          const raw = Buffer.from(
            await recv.readToEnd(PEER_FRAME_BYTES)
          ).toString("utf8");
          return PeerAck.parse(JSON.parse(raw));
        } finally {
          connection.close(0n, []);
        }
      })(),
      timeoutMs
    );
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      offline: true,
      ok: false,
    };
  }
}
