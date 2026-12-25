import type { Database } from "bun:sqlite";

import { z } from "zod";

import { PEER_ASK_EVENT } from "./wake-policy";

// Reads the `(peerId, exchangeId)` bound to a reserved `"peers"` assignment from its queued `peer.ask` event.

const BoundPeerPayload = z.object({
  exchangeId: z.string().min(1),
  peerId: z.string().min(1),
});

export interface BoundPeerAsk {
  exchangeId: string;
  peerId: string;
}

/** Reads the `(peerId, exchangeId)` bound to `"peers"` assignment `assignmentId` from its queued `peer.ask` event. */
export function boundPeerAskOf(
  db: Database,
  assignmentId: string
): BoundPeerAsk | undefined {
  const row = db
    .query<{ payload: string }, [string, string]>(
      "select payload from event where assignment_id = ?1 and name = ?2 order by rowid asc limit 1"
    )
    .get(assignmentId, PEER_ASK_EVENT);
  if (!row) {
    return undefined;
  }
  try {
    const parsed = BoundPeerPayload.safeParse(JSON.parse(row.payload));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
