import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock, MIN } from "../../core/clock";
import { sameSecret, sha256Hex } from "../../core/hash";
import { withSyncLock } from "../../core/lock";
import { SECRET_DIRS, writePrivate } from "../../core/secret";

// File-backed Peer Link state under `SECRET_DIRS.peers` (mode 0700/0600, excluded from exports and backups):
// - `state.json`: paired peers, trust mode (`ask_first` default or `direct` owner opt-in), optional plain-English rule,
//   paused flag, and any pending 5-minute / 5-try pairing invite.
// - `exchanges.jsonl`: append-only ledger of outbound/inbound peer asks, card-approval bindings, and replies.
// - `inbox.jsonl`: bounded pending inbound asks and replies waiting for `agent-service` to drain on its tick.

export const PEER_ENDPOINT_ID = /^[0-9a-f]{64}$/;
export const PEER_INVITE_TTL_MS = 5 * MIN;
export const PEER_INVITE_MAX_TRIES = 5;
export const PEER_INBOX_MAX_PENDING = 50;
export const PEER_ASK_RATE_LIMIT = 10;
export const PEER_ASK_RATE_WINDOW_MS = 10 * MIN;

export const PeerTrust = z.enum(["ask_first", "direct"]);
export type PeerTrust = z.infer<typeof PeerTrust>;

export const PeerRecord = z
  .object({
    endpointId: z.string().regex(PEER_ENDPOINT_ID),
    lastSeenAt: z.string().optional(),
    name: z.string().min(1).max(120),
    pairedAt: z.string(),
    paused: z.boolean().optional(),
    personRef: z.string().min(1).max(120).optional(),
    rule: z.string().max(1000).optional(),
    trust: PeerTrust,
  })
  .strict();
export type PeerRecord = z.infer<typeof PeerRecord>;

const PendingInvite = z
  .object({
    codeHash: z.string().min(1),
    expires: z.number(),
    name: z.string().min(1).max(120),
    personRef: z.string().min(1).max(120).optional(),
    rule: z.string().max(1000).optional(),
    tries: z.number().int().min(0),
    trust: PeerTrust,
  })
  .strict();

export const PeerStoreState = z
  .object({
    invite: PendingInvite.optional(),
    peers: z.record(z.string(), PeerRecord),
  })
  .strict();
export type PeerStoreState = z.infer<typeof PeerStoreState>;

export const PeerExchangeEvent = z.discriminatedUnion("kind", [
  z
    .object({
      assignmentId: z.string().min(1).max(120).optional(),
      at: z.string(),
      direction: z.enum(["outbound", "inbound"]),
      exchangeId: z.string().min(1).max(120),
      followsEntryId: z.number().int().min(1).optional(),
      kind: z.literal("ask"),
      peerId: z.string().regex(PEER_ENDPOINT_ID),
      peerName: z.string().min(1).max(120),
      text: z.string().min(1).max(32_000),
    })
    .strict(),
  z
    .object({
      approveOptionId: z.string().min(1).max(60),
      at: z.string(),
      cardId: z.string().min(1).max(120),
      exchangeId: z.string().min(1).max(120),
      kind: z.literal("approval_card"),
      peerId: z.string().regex(PEER_ENDPOINT_ID),
      redactedText: z.string().min(1).max(32_000),
    })
    .strict(),
  z
    .object({
      at: z.string(),
      direction: z.enum(["outbound", "inbound"]),
      exchangeId: z.string().min(1).max(120),
      kind: z.literal("reply"),
      peerId: z.string().regex(PEER_ENDPOINT_ID),
      text: z.string().min(1).max(32_000),
    })
    .strict(),
  z
    .object({
      at: z.string(),
      exchangeId: z.string().min(1).max(120),
      kind: z.literal("declined"),
      peerId: z.string().regex(PEER_ENDPOINT_ID),
      reason: z.string().max(500).optional(),
    })
    .strict(),
]);
export type PeerExchangeEvent = z.infer<typeof PeerExchangeEvent>;

export const PeerDeclineReason = z.enum(["declined", "delivery_failed"]);
export type PeerDeclineReason = z.infer<typeof PeerDeclineReason>;

export const PeerInboxItem = z.discriminatedUnion("kind", [
  z
    .object({
      at: z.string(),
      exchangeId: z.string().min(1).max(120),
      id: z.string().min(1).max(120),
      kind: z.literal("ask"),
      peerId: z.string().regex(PEER_ENDPOINT_ID),
      peerName: z.string().min(1).max(120),
      text: z.string().min(1).max(32_000),
    })
    .strict(),
  z
    .object({
      at: z.string(),
      exchangeId: z.string().min(1).max(120),
      id: z.string().min(1).max(120),
      kind: z.literal("reply"),
      peerId: z.string().regex(PEER_ENDPOINT_ID),
      peerName: z.string().min(1).max(120),
      text: z.string().min(1).max(32_000),
    })
    .strict(),
  z
    .object({
      at: z.string(),
      exchangeId: z.string().min(1).max(120),
      id: z.string().min(1).max(120),
      kind: z.literal("declined"),
      peerId: z.string().regex(PEER_ENDPOINT_ID),
      peerName: z.string().min(1).max(120),
      reason: PeerDeclineReason,
    })
    .strict(),
]);
export type PeerInboxItem = z.infer<typeof PeerInboxItem>;

const peersDirOf = (dir = SECRET_DIRS.peers) => dir;
const statePathOf = (dir = SECRET_DIRS.peers) => join(dir, "state.json");
const exchangesPathOf = (dir = SECRET_DIRS.peers) =>
  join(dir, "exchanges.jsonl");
const inboxPathOf = (dir = SECRET_DIRS.peers) => join(dir, "inbox.jsonl");

function withPeerLock<T>(dir: string, run: () => T): T {
  mkdirSync(dir, { mode: 0o700, recursive: true });
  return withSyncLock(join(dir, "peers.lock"), run);
}

function readStateUnlocked(dir: string): PeerStoreState {
  const path = statePathOf(dir);
  if (!existsSync(path)) {
    return { peers: {} };
  }
  return PeerStoreState.parse(JSON.parse(readFileSync(path, "utf8")));
}

function writeStateUnlocked(dir: string, state: PeerStoreState) {
  const checked = PeerStoreState.parse(state);
  writePrivate(statePathOf(dir), `${JSON.stringify(checked, null, 2)}\n`);
}

export function readPeerState(dir = peersDirOf()): PeerStoreState {
  return readStateUnlocked(dir);
}

export function withPeerState<T>(
  change: (s: PeerStoreState) => { next?: PeerStoreState; result: T },
  dir = peersDirOf()
): T {
  return withPeerLock(dir, () => {
    const { next, result } = change(readStateUnlocked(dir));
    if (next) {
      writeStateUnlocked(dir, next);
    }
    return result;
  });
}

export const listPeers = (dir = peersDirOf()): PeerRecord[] =>
  Object.values(readPeerState(dir).peers).sort((a, b) =>
    a.name.localeCompare(b.name)
  );

export function findPeer(
  query: string,
  dir = peersDirOf()
): PeerRecord | undefined {
  const q = query.trim();
  if (!q) {
    return undefined;
  }
  const peers = readPeerState(dir).peers;
  if (peers[q]) {
    return peers[q];
  }
  const lower = q.toLowerCase();
  return Object.values(peers).find(
    (p) =>
      p.name.toLowerCase() === lower || p.personRef?.toLowerCase() === lower
  );
}

export function peerStatusOf(
  endpointId: string,
  dir = peersDirOf()
): "active" | "paused" | "unknown" {
  if (!PEER_ENDPOINT_ID.test(endpointId)) {
    return "unknown";
  }
  const peer = readPeerState(dir).peers[endpointId];
  if (!peer) {
    return "unknown";
  }
  return peer.paused === true ? "paused" : "active";
}

export const isPairedPeer = (endpointId: string, dir = peersDirOf()): boolean =>
  peerStatusOf(endpointId, dir) === "active";

/** Creates a 5-minute, 5-try one-time peer pairing invite; replaces any prior pending invite. */
export function createPeerInvite(
  opts: {
    name: string;
    personRef?: string;
    rule?: string;
    trust?: PeerTrust;
  },
  dir = peersDirOf()
): { code: string; expires: number } {
  const code = randomBytes(18).toString("base64url");
  const expires = clock().getTime() + PEER_INVITE_TTL_MS;
  const trimmedPerson = opts.personRef?.trim();
  const trimmedRule = opts.rule?.trim();
  const invite: z.infer<typeof PendingInvite> = {
    codeHash: sha256Hex(code),
    expires,
    name: opts.name.trim(),
    ...(trimmedPerson !== undefined && trimmedPerson !== ""
      ? { personRef: trimmedPerson }
      : {}),
    ...(trimmedRule !== undefined && trimmedRule !== ""
      ? { rule: trimmedRule }
      : {}),
    tries: 0,
    trust: opts.trust ?? "ask_first",
  };
  withPeerState((s) => ({ next: { ...s, invite }, result: undefined }), dir);
  return { code, expires };
}

/** Verifies a remote peer's pairing proof against the pending invite; binds the peer on match. */
export function provePeerInvite(
  proof: { code: string; remoteId: string; remoteName: string },
  dir = peersDirOf()
): { error: string; ok: false } | { name: string; ok: true; peer: PeerRecord } {
  if (!PEER_ENDPOINT_ID.test(proof.remoteId)) {
    return { error: "invalid remote endpoint id", ok: false };
  }
  const remoteName = proof.remoteName.trim();
  if (!remoteName) {
    return { error: "remote name is required", ok: false };
  }
  type ProveResult =
    | { error: string; ok: false }
    | { name: string; ok: true; peer: PeerRecord };
  return withPeerState<ProveResult>((s) => {
    const invite = s.invite;
    if (!invite) {
      return { result: { error: "no pending invite", ok: false as const } };
    }
    const now = clock().getTime();
    if (now > invite.expires) {
      const { invite: _, ...rest } = s;
      return {
        next: rest,
        result: { error: "invite expired", ok: false as const },
      };
    }
    const givenHash = sha256Hex(proof.code);
    if (!sameSecret(givenHash, invite.codeHash)) {
      const tries = invite.tries + 1;
      if (tries >= PEER_INVITE_MAX_TRIES) {
        const { invite: _, ...rest } = s;
        return {
          next: rest,
          result: {
            error: "invite locked after too many tries",
            ok: false as const,
          },
        };
      }
      return {
        next: { ...s, invite: { ...invite, tries } },
        result: { error: "wrong pairing code", ok: false as const },
      };
    }
    const nowIso = clock().toISOString();
    const peer: PeerRecord = {
      endpointId: proof.remoteId,
      lastSeenAt: nowIso,
      name: remoteName,
      pairedAt: nowIso,
      ...(invite.personRef !== undefined
        ? { personRef: invite.personRef }
        : {}),
      ...(invite.rule !== undefined ? { rule: invite.rule } : {}),
      trust: invite.trust,
    };
    const { invite: _, ...rest } = s;
    return {
      next: { ...rest, peers: { ...rest.peers, [peer.endpointId]: peer } },
      result: { name: invite.name, ok: true as const, peer },
    };
  }, dir);
}

/** Records a peer on the joining side once the remote Life accepted our pairing proof. */
export function recordPairedPeer(
  input: {
    endpointId: string;
    name: string;
    personRef?: string;
    rule?: string;
    trust?: PeerTrust;
  },
  dir = peersDirOf()
): PeerRecord {
  if (!PEER_ENDPOINT_ID.test(input.endpointId)) {
    throw new Error("invalid peer endpoint id");
  }
  const nowIso = clock().toISOString();
  const trimmedPerson = input.personRef?.trim();
  const trimmedRule = input.rule?.trim();
  const peer: PeerRecord = {
    endpointId: input.endpointId,
    lastSeenAt: nowIso,
    name: input.name.trim(),
    pairedAt: nowIso,
    ...(trimmedPerson !== undefined && trimmedPerson !== ""
      ? { personRef: trimmedPerson }
      : {}),
    ...(trimmedRule !== undefined && trimmedRule !== ""
      ? { rule: trimmedRule }
      : {}),
    trust: input.trust ?? "ask_first",
  };
  withPeerState(
    (s) => ({
      next: { ...s, peers: { ...s.peers, [peer.endpointId]: peer } },
      result: undefined,
    }),
    dir
  );
  return peer;
}

export function updatePeerTrust(
  query: string,
  update: { rule?: string | null; trust: PeerTrust },
  dir = peersDirOf()
): PeerRecord | undefined {
  return withPeerState((s) => {
    const found = findInPeers(s.peers, query);
    if (!found) {
      return { result: undefined };
    }
    const nextPeer: PeerRecord = { ...found, trust: update.trust };
    if (update.rule === null) {
      delete nextPeer.rule;
    } else if (update.rule !== undefined) {
      const trimmed = update.rule.trim();
      if (trimmed) {
        nextPeer.rule = trimmed;
      } else {
        delete nextPeer.rule;
      }
    }
    return {
      next: { ...s, peers: { ...s.peers, [found.endpointId]: nextPeer } },
      result: nextPeer,
    };
  }, dir);
}

export function setPeerPaused(
  query: string,
  paused: boolean,
  dir = peersDirOf()
): PeerRecord | undefined {
  return withPeerState((s) => {
    const found = findInPeers(s.peers, query);
    if (!found) {
      return { result: undefined };
    }
    const nextPeer: PeerRecord = { ...found };
    if (paused) {
      nextPeer.paused = true;
    } else {
      delete nextPeer.paused;
    }
    return {
      next: { ...s, peers: { ...s.peers, [found.endpointId]: nextPeer } },
      result: nextPeer,
    };
  }, dir);
}

export function unpairPeer(
  query: string,
  dir = peersDirOf()
): PeerRecord | undefined {
  return withPeerState((s) => {
    const found = findInPeers(s.peers, query);
    if (!found) {
      return { result: undefined };
    }
    const peers = Object.fromEntries(
      Object.entries(s.peers).filter(([id]) => id !== found.endpointId)
    );
    return { next: { ...s, peers }, result: found };
  }, dir);
}

export function touchPeerSeen(endpointId: string, dir = peersDirOf()) {
  withPeerState((s) => {
    const peer = s.peers[endpointId];
    if (!peer) {
      return { result: undefined };
    }
    return {
      next: {
        ...s,
        peers: {
          ...s.peers,
          [endpointId]: { ...peer, lastSeenAt: clock().toISOString() },
        },
      },
      result: undefined,
    };
  }, dir);
}

function findInPeers(
  peers: Record<string, PeerRecord>,
  query: string
): PeerRecord | undefined {
  const q = query.trim();
  if (!q) {
    return undefined;
  }
  if (peers[q]) {
    return peers[q];
  }
  const lower = q.toLowerCase();
  return Object.values(peers).find(
    (p) =>
      p.name.toLowerCase() === lower || p.personRef?.toLowerCase() === lower
  );
}

function readJsonlUnlocked<T>(path: string, schema: z.ZodType<T>): T[] {
  if (!existsSync(path)) {
    return [];
  }
  const out: T[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    try {
      out.push(schema.parse(JSON.parse(trimmed)));
    } catch {
      // Skip malformed line without losing the rest of the ledger.
    }
  }
  return out;
}

function appendJsonlUnlocked(path: string, record: unknown) {
  appendFileSync(path, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function readPeerExchanges(dir = peersDirOf()): PeerExchangeEvent[] {
  return readJsonlUnlocked(exchangesPathOf(dir), PeerExchangeEvent);
}

export function appendPeerExchange(
  event: PeerExchangeEvent,
  dir = peersDirOf()
) {
  const parsed = PeerExchangeEvent.parse(event);
  withPeerLock(dir, () => appendJsonlUnlocked(exchangesPathOf(dir), parsed));
}

export function findOutboundExchange(
  exchangeId: string,
  peerId: string,
  dir = peersDirOf()
): Extract<PeerExchangeEvent, { kind: "ask" }> | undefined {
  return readPeerExchanges(dir).find(
    (e): e is Extract<PeerExchangeEvent, { kind: "ask" }> =>
      e.kind === "ask" &&
      e.direction === "outbound" &&
      e.exchangeId === exchangeId &&
      e.peerId === peerId
  );
}

export function findOpenOutboundExchange(
  exchangeId: string,
  peerId: string,
  dir = peersDirOf()
): Extract<PeerExchangeEvent, { kind: "ask" }> | undefined {
  const events = readPeerExchanges(dir);
  const ask = events.find(
    (e): e is Extract<PeerExchangeEvent, { kind: "ask" }> =>
      e.kind === "ask" &&
      e.direction === "outbound" &&
      e.exchangeId === exchangeId &&
      e.peerId === peerId
  );
  if (!ask) {
    return undefined;
  }
  const settled = events.some(
    (e) =>
      e.exchangeId === exchangeId &&
      e.peerId === peerId &&
      ((e.kind === "reply" && e.direction === "inbound") ||
        e.kind === "declined")
  );
  return settled ? undefined : ask;
}

export function openOutboundExchanges(
  dir = peersDirOf()
): Extract<PeerExchangeEvent, { kind: "ask" }>[] {
  const events = readPeerExchanges(dir);
  const settled = new Set(
    events
      .filter(
        (e) =>
          (e.kind === "reply" && e.direction === "inbound") ||
          e.kind === "declined"
      )
      .map((e) => `${e.peerId}|${e.exchangeId}`)
  );
  return events.filter(
    (e): e is Extract<PeerExchangeEvent, { kind: "ask" }> =>
      e.kind === "ask" &&
      e.direction === "outbound" &&
      !settled.has(`${e.peerId}|${e.exchangeId}`)
  );
}

export function findInboundExchange(
  exchangeId: string,
  dir = peersDirOf()
): Extract<PeerExchangeEvent, { kind: "ask" }> | undefined {
  return readPeerExchanges(dir).find(
    (e): e is Extract<PeerExchangeEvent, { kind: "ask" }> =>
      e.kind === "ask" &&
      e.direction === "inbound" &&
      e.exchangeId === exchangeId
  );
}

export function hasSettledInboundExchange(
  exchangeId: string,
  peerId: string,
  dir = peersDirOf()
): boolean {
  return readPeerExchanges(dir).some(
    (e) =>
      e.exchangeId === exchangeId &&
      e.peerId === peerId &&
      ((e.kind === "reply" && e.direction === "outbound") ||
        e.kind === "declined" ||
        e.kind === "approval_card")
  );
}

/** Pending `ask_first` / escalated approval cards whose reply has not yet been sent or declined. */
export function pendingPeerApprovalCards(
  dir = peersDirOf()
): Extract<PeerExchangeEvent, { kind: "approval_card" }>[] {
  const events = readPeerExchanges(dir);
  const settled = new Set(
    events
      .filter(
        (e) =>
          (e.kind === "reply" && e.direction === "outbound") ||
          e.kind === "declined"
      )
      .map((e) => e.exchangeId)
  );
  return events.filter(
    (e): e is Extract<PeerExchangeEvent, { kind: "approval_card" }> =>
      e.kind === "approval_card" && !settled.has(e.exchangeId)
  );
}

/**
 * Enqueues an inbound peer ask or reply into `inbox.jsonl`, enforcing the pending cap (50) and per-peer ask rate
 * limit (10 asks per 10 minutes). Replies to open outbound asks bypass the ask rate limit.
 */
export function enqueuePeerInbox(
  item: PeerInboxItem,
  dir = peersDirOf()
): { error: string; ok: false } | { ok: true } {
  const parsed = PeerInboxItem.parse(item);
  return withPeerLock(dir, () => {
    const inboxPath = inboxPathOf(dir);
    const pending = readJsonlUnlocked(inboxPath, PeerInboxItem);
    if (pending.length >= PEER_INBOX_MAX_PENDING) {
      return { error: "peer inbox full", ok: false as const };
    }
    if (parsed.kind === "ask") {
      const cutoff = clock().getTime() - PEER_ASK_RATE_WINDOW_MS;
      const recentAsks = readJsonlUnlocked(
        exchangesPathOf(dir),
        PeerExchangeEvent
      ).filter(
        (e) =>
          e.kind === "ask" &&
          e.direction === "inbound" &&
          e.peerId === parsed.peerId &&
          Date.parse(e.at) >= cutoff
      ).length;
      if (recentAsks >= PEER_ASK_RATE_LIMIT) {
        return { error: "peer ask rate limit exceeded", ok: false as const };
      }
    }
    appendJsonlUnlocked(inboxPath, parsed);
    return { ok: true as const };
  });
}

export function readPendingPeerInbox(dir = peersDirOf()): PeerInboxItem[] {
  return readJsonlUnlocked(inboxPathOf(dir), PeerInboxItem);
}

export function ackPeerInbox(ids: readonly string[], dir = peersDirOf()) {
  if (ids.length === 0) {
    return;
  }
  const remove = new Set(ids);
  withPeerLock(dir, () => {
    const inboxPath = inboxPathOf(dir);
    const remaining = readJsonlUnlocked(inboxPath, PeerInboxItem).filter(
      (item) => !remove.has(item.id)
    );
    writePrivate(
      inboxPath,
      remaining.map((item) => JSON.stringify(item)).join("\n") +
        (remaining.length > 0 ? "\n" : "")
    );
  });
}
