import type { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { SECRET_DIRS } from "../core/secret";
import {
  hiddenSubjectsOf,
  readChatMarksFileNow,
} from "../memory/reads/hidden-visibility";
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

const PeerSummaryState = z.object({
  peers: z.record(
    z.string(),
    z.object({
      name: z.string().min(1),
      paused: z.boolean().optional(),
      personRef: z.string().optional(),
    })
  ),
});

/** Display names of currently active (non-paused, non-hidden) Connected Lives, sorted alphabetically. */
export function activeConnectedLifeNames(
  dir: string = SECRET_DIRS.peers
): string[] {
  const file = join(dir, "state.json");
  if (!existsSync(file)) {
    return [];
  }
  try {
    const parsed = PeerSummaryState.safeParse(
      JSON.parse(readFileSync(file, "utf-8"))
    );
    if (!parsed.success) {
      return [];
    }
    // shortcut: checks direct chat-marks.json refs without async alias canonicalization; list_peers, ask_peer_life and peer-inbox.ts use canonical readHiddenSubjectsNow.
    const hidden = hiddenSubjectsOf(readChatMarksFileNow());
    return Object.values(parsed.data.peers)
      .filter(
        (p) =>
          p.paused !== true &&
          (p.personRef === undefined || !hidden.people.has(p.personRef))
      )
      .map((p) => p.name)
      .toSorted();
  } catch {
    return [];
  }
}
