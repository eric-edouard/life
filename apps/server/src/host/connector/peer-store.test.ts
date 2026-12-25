import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import {
  ackPeerInbox,
  appendPeerExchange,
  createPeerInvite,
  enqueuePeerInbox,
  findOpenOutboundExchange,
  findPeer,
  isPairedPeer,
  listPeers,
  PEER_ASK_RATE_LIMIT,
  PEER_INBOX_MAX_PENDING,
  PEER_INVITE_MAX_TRIES,
  PEER_INVITE_TTL_MS,
  peerStatusOf,
  pendingPeerApprovalCards,
  provePeerInvite,
  readPendingPeerInbox,
  recordPairedPeer,
  setPeerPaused,
  unpairPeer,
  updatePeerTrust,
} from "./peer-store";

const peerIdOf = (label: string) =>
  createHash("sha256").update(label).digest("hex");

const dirs: string[] = [];
const makeDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-peer-store-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  setSystemTime();
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
});

describe("peer-store", () => {
  test("invite pairs a peer, enforces expiry, and locks after 5 wrong tries", () => {
    const dir = makeDir();
    let now = Date.parse("2026-12-25T10:00:00.000Z");
    setSystemTime(new Date(now));

    const { code } = createPeerInvite(
      { name: "Maya", rule: "Calendar and travel only", trust: "direct" },
      dir
    );
    const leoId = peerIdOf("leo");

    // 4 wrong codes keep invite alive; 5th locks it.
    for (let i = 0; i < PEER_INVITE_MAX_TRIES - 1; i++) {
      const bad = provePeerInvite(
        { code: "wrong-code", remoteId: leoId, remoteName: "Leo" },
        dir
      );
      expect(bad.ok).toBe(false);
    }
    const locked = provePeerInvite(
      { code: "wrong-code", remoteId: leoId, remoteName: "Leo" },
      dir
    );
    expect(locked.ok).toBe(false);
    expect(locked.ok === false && locked.error).toContain("locked");

    // Correct code now fails because invite was invalidated.
    const afterLock = provePeerInvite(
      { code, remoteId: leoId, remoteName: "Leo" },
      dir
    );
    expect(afterLock.ok).toBe(false);

    // Expired invite fails.
    const { code: expCode } = createPeerInvite({ name: "Maya" }, dir);
    now += PEER_INVITE_TTL_MS + 1;
    setSystemTime(new Date(now));
    const expired = provePeerInvite(
      { code: expCode, remoteId: leoId, remoteName: "Leo" },
      dir
    );
    expect(expired.ok).toBe(false);
    expect(expired.ok === false && expired.error).toContain("expired");

    // Fresh invite succeeds and stores peer with configured trust + rule.
    const { code: okCode } = createPeerInvite(
      { name: "Maya", rule: "Logistics ok", trust: "direct" },
      dir
    );
    const proved = provePeerInvite(
      { code: okCode, remoteId: leoId, remoteName: "Leo" },
      dir
    );
    expect(proved.ok).toBe(true);
    expect(isPairedPeer(leoId, dir)).toBe(true);
    expect(findPeer("leo", dir)?.trust).toBe("direct");
    expect(findPeer("leo", dir)?.rule).toBe("Logistics ok");
    expect(listPeers(dir)).toHaveLength(1);
  });

  test("trust update, pause/resume, and unpair take effect immediately", () => {
    const dir = makeDir();
    const samId = peerIdOf("sam");
    recordPairedPeer({ endpointId: samId, name: "Sam" }, dir);

    expect(peerStatusOf(samId, dir)).toBe("active");
    expect(findPeer("Sam", dir)?.trust).toBe("ask_first");

    updatePeerTrust("Sam", { rule: "Project updates", trust: "direct" }, dir);
    expect(findPeer("sam", dir)?.trust).toBe("direct");
    expect(findPeer("sam", dir)?.rule).toBe("Project updates");

    setPeerPaused("Sam", true, dir);
    expect(peerStatusOf(samId, dir)).toBe("paused");
    expect(isPairedPeer(samId, dir)).toBe(false);

    setPeerPaused("Sam", false, dir);
    expect(peerStatusOf(samId, dir)).toBe("active");

    unpairPeer("Sam", dir);
    expect(peerStatusOf(samId, dir)).toBe("unknown");
    expect(listPeers(dir)).toHaveLength(0);
  });

  test("enforces inbox pending cap and per-peer ask rate limit while allowing replies", () => {
    const dir = makeDir();
    const now = Date.parse("2026-12-25T10:00:00.000Z");
    setSystemTime(new Date(now));
    const samId = peerIdOf("sam");

    // Per-peer ask rate limit (10 asks per 10 min).
    for (let i = 0; i < PEER_ASK_RATE_LIMIT; i++) {
      const at = new Date(now + i * 1000).toISOString();
      const res = enqueuePeerInbox(
        {
          at,
          exchangeId: `pex_${i}`,
          id: `pin_${i}`,
          kind: "ask",
          peerId: samId,
          peerName: "Sam",
          text: `Question ${i}`,
        },
        dir
      );
      expect(res.ok).toBe(true);
      appendPeerExchange(
        {
          at,
          direction: "inbound",
          exchangeId: `pex_${i}`,
          kind: "ask",
          peerId: samId,
          peerName: "Sam",
          text: `Question ${i}`,
        },
        dir
      );
    }
    const overRate = enqueuePeerInbox(
      {
        at: new Date(now + 20_000).toISOString(),
        exchangeId: "pex_over",
        id: "pin_over",
        kind: "ask",
        peerId: samId,
        peerName: "Sam",
        text: "Too many",
      },
      dir
    );
    expect(overRate.ok).toBe(false);
    expect(overRate.ok === false && overRate.error).toContain("rate limit");

    // Replies bypass the ask rate limit until the 50-item inbox cap is hit.
    for (let i = PEER_ASK_RATE_LIMIT; i < PEER_INBOX_MAX_PENDING; i++) {
      const res = enqueuePeerInbox(
        {
          at: new Date(now + i * 1000).toISOString(),
          exchangeId: `pex_rep_${i}`,
          id: `pin_rep_${i}`,
          kind: "reply",
          peerId: samId,
          peerName: "Sam",
          text: `Reply ${i}`,
        },
        dir
      );
      expect(res.ok).toBe(true);
    }
    const overCap = enqueuePeerInbox(
      {
        at: new Date(now + MIN).toISOString(),
        exchangeId: "pex_cap",
        id: "pin_cap",
        kind: "reply",
        peerId: samId,
        peerName: "Sam",
        text: "Inbox full",
      },
      dir
    );
    expect(overCap.ok).toBe(false);
    expect(overCap.ok === false && overCap.error).toContain("full");

    // Acking removes processed items.
    const pending = readPendingPeerInbox(dir);
    expect(pending).toHaveLength(PEER_INBOX_MAX_PENDING);
    const first = pending[0];
    expect(first).toBeDefined();
    if (first !== undefined) {
      ackPeerInbox([first.id], dir);
    }
    expect(readPendingPeerInbox(dir)).toHaveLength(PEER_INBOX_MAX_PENDING - 1);
  });

  test("tracks open outbound asks and pending approval cards", () => {
    const dir = makeDir();
    const leoId = peerIdOf("leo");
    appendPeerExchange(
      {
        at: "2026-12-25T10:00:00.000Z",
        direction: "outbound",
        exchangeId: "pex_1",
        followsEntryId: 42,
        kind: "ask",
        peerId: leoId,
        peerName: "Leo",
        text: "Free tonight?",
      },
      dir
    );
    expect(findOpenOutboundExchange("pex_1", leoId, dir)?.followsEntryId).toBe(
      42
    );
    expect(
      findOpenOutboundExchange("pex_1", peerIdOf("other"), dir)
    ).toBeUndefined();

    appendPeerExchange(
      {
        approveOptionId: "send",
        at: "2026-12-25T10:01:00.000Z",
        cardId: "req_abc",
        exchangeId: "pex_in_1",
        kind: "approval_card",
        peerId: leoId,
        redactedText: "Yes, free after 7pm.",
      },
      dir
    );
    expect(pendingPeerApprovalCards(dir)).toHaveLength(1);

    appendPeerExchange(
      {
        at: "2026-12-25T10:02:00.000Z",
        direction: "outbound",
        exchangeId: "pex_in_1",
        kind: "reply",
        peerId: leoId,
        text: "Yes, free after 7pm.",
      },
      dir
    );
    expect(pendingPeerApprovalCards(dir)).toHaveLength(0);
  });
});
