import { z } from "zod";

import { off } from "../../core/outputs";
import { secretIn } from "../../core/secret";
import { LOCAL_PORT } from "./connector-http";
import type { PeerFrame, PeerPairResponse } from "./peer-link";
import {
  PeerAck,
  PeerPairResponse as PeerPairResponseSchema,
} from "./peer-link";

// Loopback client for cross-process peer dialing (`CLI` and `agent-service` -> `gateway` on `LOCAL_PORT`).
// `gateway` holds the single bound iroh endpoint (`ensureMacLinkStarted()`); never bind a second endpoint in another process.

const LocalPeerError = z
  .object({
    connectorOff: z.literal(true).optional(),
    error: z.string(),
    offline: z.literal(true).optional(),
    ok: z.literal(false),
  })
  .strict();

export type PeerSendResult =
  | { id: string; ok: true }
  | {
      connectorOff?: true;
      error: string;
      offline?: true;
      ok: false;
    };

export type PeerPairCallResult =
  | PeerPairResponse
  | {
      connectorOff?: true;
      error: string;
      offline?: true;
      ok: false;
    };

export type PeerFetch = (url: string, init: RequestInit) => Promise<Response>;

function postLocalPeer(
  path: "/peer/pair" | "/peer/send",
  body: unknown,
  opts: { fetchFn?: PeerFetch; port?: number } = {}
): Promise<Response> {
  const port = opts.port ?? LOCAL_PORT;
  const fetchFn: PeerFetch = opts.fetchFn ?? ((u, i) => fetch(u, i));
  const key = secretIn("localKey");
  return fetchFn(`http://127.0.0.1:${port}${path}`, {
    body: JSON.stringify(body),
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    method: "POST",
    signal: AbortSignal.timeout(20_000),
  });
}

/** Asks `gateway` on `LOCAL_PORT` to dial a remote Life on `life/peer-pair/1`. */
export async function callGatewayPeerPair(
  input: { code: string; myName: string; remoteId: string },
  opts: { fetchFn?: PeerFetch; port?: number } = {}
): Promise<PeerPairCallResult> {
  if (off("connector") !== undefined) {
    return { connectorOff: true, error: "connector is off", ok: false };
  }
  try {
    const res = await postLocalPeer("/peer/pair", input, opts);
    const json: unknown = await res.json();
    const okParsed = PeerPairResponseSchema.safeParse(json);
    if (okParsed.success) {
      return okParsed.data;
    }
    const errParsed = LocalPeerError.safeParse(json);
    if (errParsed.success) {
      return errParsed.data;
    }
    return { error: `gateway returned HTTP ${res.status}`, ok: false };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      offline: true,
      ok: false,
    };
  }
}

/** Asks `gateway` on `LOCAL_PORT` to dial a paired peer Life on `life/peer/1` and send one frame. */
export async function callGatewayPeerSend(
  input: { frame: PeerFrame; remoteId: string },
  opts: { fetchFn?: PeerFetch; port?: number } = {}
): Promise<PeerSendResult> {
  if (off("connector") !== undefined) {
    return { connectorOff: true, error: "connector is off", ok: false };
  }
  try {
    const res = await postLocalPeer("/peer/send", input, opts);
    const json: unknown = await res.json();
    const okParsed = PeerAck.safeParse(json);
    if (okParsed.success) {
      return okParsed.data;
    }
    const errParsed = LocalPeerError.safeParse(json);
    if (errParsed.success) {
      return errParsed.data;
    }
    return { error: `gateway returned HTTP ${res.status}`, ok: false };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      offline: true,
      ok: false,
    };
  }
}
