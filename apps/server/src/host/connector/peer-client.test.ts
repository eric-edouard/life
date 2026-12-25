import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";

import { callGatewayPeerPair, callGatewayPeerSend } from "./peer-client";

const peerIdOf = (label: string) =>
  createHash("sha256").update(label).digest("hex");

describe("peer-client", () => {
  test("forwards authenticated POST /peer/send and parses ack or offline failure", async () => {
    const remoteId = peerIdOf("leo");
    const seen: { auth: string | null; body: string; url: string }[] = [];
    const okFetch = (async (
      url: string | URL | Request,
      init?: RequestInit
    ) => {
      seen.push({
        auth: new Headers(init?.headers).get("authorization"),
        body: String(init?.body ?? ""),
        url: String(url),
      });
      return Response.json({ id: "pex_1", ok: true });
    }) as typeof fetch;

    const sent = await callGatewayPeerSend(
      {
        frame: { exchangeId: "pex_1", kind: "ask", text: "Free Friday?" },
        remoteId,
      },
      { fetchFn: okFetch, port: 49_999 }
    );
    expect(sent).toEqual({ id: "pex_1", ok: true });
    expect(seen[0]?.url).toBe("http://127.0.0.1:49999/peer/send");
    expect(seen[0]?.auth?.startsWith("Bearer ")).toBe(true);

    const offlineFetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const offline = await callGatewayPeerPair(
      { code: "abc", myName: "Maya", remoteId },
      { fetchFn: offlineFetch, port: 49_999 }
    );
    expect(offline.ok).toBe(false);
    expect("offline" in offline && offline.offline).toBe(true);
  });
});
