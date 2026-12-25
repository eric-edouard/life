import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readAssignmentPower } from "../agent-service-reads/assignment-power";
import type { PeerSendResult } from "../host/connector/peer-client";
import type { PeerFrame } from "../host/connector/peer-link";
import {
  appendPeerExchange,
  enqueuePeerInbox,
  pendingPeerApprovalCards,
  readPeerExchanges,
  recordPairedPeer,
} from "../host/connector/peer-store";
import type { SubmittedRequestForOwner } from "../memory/owner-requests/submitted-request-events";
import { openAssignment } from "./assignments/assignment-writes";
import { drainPeerInbox, PEER_ASK_EVENT } from "./peer-inbox";
import { peerToolsOf } from "./registered-agent-tools/peer-tools";
import type { AgentService } from "./store/agent-service-writes";
import { openAgentServiceStore, queue } from "./store/agent-service-writes";
import { insertAgent } from "./store/agent-session-writes";
import { insertThreadEntryWithFiles } from "./store/thread-writes";

const peerIdOf = (label: string) =>
  createHash("sha256").update(label).digest("hex");

const dirs: string[] = [];
const makeDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-peer-inbox-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
});

describe("peer-inbox & peer-tools", () => {
  test("pins reserved peers assignments unconditionally to reads power", async () => {
    const dir = makeDir();
    const db = openAgentServiceStore(join(dir, "agent-service.sqlite"));
    const svc = { db } as AgentService;
    try {
      const { id: agentId } = insertAgent(svc.db, {
        brief: "peer brief",
        role: "peers",
        runtime: "codex",
      });
      const assignmentId = openAssignment(svc, agentId, {
        openedBy: "owner",
      });
      const power = await readAssignmentPower(svc.db, {
        agent_id: agentId,
        id: assignmentId,
        matter_id: null,
        opened_by: "owner",
      });
      expect(power).toBe("reads");
    } finally {
      db.close();
    }
  });

  test("ask_first submits a card and dispatches exact redacted reply once on owner approval; direct sends immediately and enforces at-most-once", async () => {
    const dir = makeDir();
    const db = openAgentServiceStore(join(dir, "agent-service.sqlite"));
    const svc = { db } as AgentService;
    try {
      const samId = peerIdOf("sam");
      const leoId = peerIdOf("leo");
      recordPairedPeer(
        { endpointId: samId, name: "Sam", trust: "ask_first" },
        dir
      );
      recordPairedPeer(
        {
          endpointId: leoId,
          name: "Leo",
          rule: "Logistics and calendar ok",
          trust: "direct",
        },
        dir
      );

      const { id: agentId } = insertAgent(svc.db, {
        brief: "peer brief",
        role: "peers",
        runtime: "codex",
      });

      const sent: { frame: PeerFrame; remoteId: string }[] = [];
      const fakeSend = async (input: {
        frame: PeerFrame;
        remoteId: string;
      }): Promise<PeerSendResult> => {
        sent.push(input);
        return { id: input.frame.exchangeId, ok: true };
      };
      const submittedCards: Record<string, unknown>[] = [];
      const fakeSubmit = async (
        _asker: string,
        card: Record<string, unknown>
      ) => {
        submittedCards.push(card);
        return { id: `req_peer_${submittedCards.length}` } as never;
      };

      const tools = peerToolsOf(svc, {
        sendPeer: fakeSend,
        stateDir: dir,
        submitCard: fakeSubmit as never,
      });
      const replyTool = tools.find((t) => t.name === "reply_to_peer")!;

      // 1. `ask_first` peer: never sends directly, submits card, closes assignment.
      const askFirstAssign = openAssignment(svc, agentId, {
        openedBy: "agent_service",
      });
      appendPeerExchange(
        {
          at: "2026-12-25T10:00:00.000Z",
          direction: "inbound",
          exchangeId: "pex_sam_1",
          kind: "ask",
          peerId: samId,
          peerName: "Sam",
          text: "Did you send the invoice?",
        },
        dir
      );
      queue(svc.db, PEER_ASK_EVENT, [
        {
          assignment: askFirstAssign,
          eventId: "pin_sam_1",
          payload: { exchangeId: "pex_sam_1", peerId: samId },
        },
      ]);

      const askFirstRes = await replyTool.run(
        { text: "Yes, sent yesterday." },
        { agent_id: agentId, id: askFirstAssign } as never,
        undefined,
        {} as never
      );
      expect(askFirstRes).toEqual({
        cardId: "req_peer_1",
        exchangeId: "pex_sam_1",
        mode: "ask_first",
      });
      expect(sent).toHaveLength(0);
      expect(pendingPeerApprovalCards(dir)).toHaveLength(1);

      // Owner approves card -> drainPeerInbox dispatches exact text once without a second LLM turn.
      const approvedCard = {
        answer: { options: ["send"] },
        id: "req_peer_1",
        state: "answered",
      } as unknown as SubmittedRequestForOwner;
      const drained = await drainPeerInbox(svc, {
        readCards: () => [approvedCard],
        sendPeer: fakeSend,
        stateDir: dir,
      });
      expect(drained.cardsDispatched).toBe(1);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toEqual({
        frame: {
          exchangeId: "pex_sam_1",
          kind: "reply",
          text: "Yes, sent yesterday.",
        },
        remoteId: samId,
      });
      expect(pendingPeerApprovalCards(dir)).toHaveLength(0);

      // 2. `direct` peer: sends redacted reply immediately and refuses second call (at-most-once).
      const directAssign = openAssignment(svc, agentId, {
        openedBy: "agent_service",
      });
      queue(svc.db, PEER_ASK_EVENT, [
        {
          assignment: directAssign,
          eventId: "pin_leo_1",
          payload: { exchangeId: "pex_leo_1", peerId: leoId },
        },
      ]);
      const directRes = await replyTool.run(
        { text: "Free after 7pm! Card 4111 1111 1111 1111" },
        { agent_id: agentId, id: directAssign } as never,
        undefined,
        {} as never
      );
      expect(directRes).toEqual({
        delivered: true,
        exchangeId: "pex_leo_1",
        mode: "direct",
      });
      expect(sent).toHaveLength(2);
      expect(sent[1]!.frame.text).not.toContain("4111 1111 1111 1111");

      await expect(
        replyTool.run(
          { text: "Duplicate reply" },
          { agent_id: agentId, id: directAssign } as never,
          undefined,
          {} as never
        )
      ).rejects.toThrow("already answered");
    } finally {
      db.close();
    }
  });

  test("delivers inbound peer replies via insertLateReplyEntry when followsEntryId is live and falls back to insertToldNowEntry when absent", async () => {
    const dir = makeDir();
    const db = openAgentServiceStore(join(dir, "agent-service.sqlite"));
    const svc = { db } as AgentService;
    try {
      const leoId = peerIdOf("leo");
      recordPairedPeer({ endpointId: leoId, name: "Leo" }, dir);

      const entryId = insertThreadEntryWithFiles(svc.db, {
        askedAt: "2026-12-25T10:00:00.000Z",
        files: [],
        isFromNotification: false,
        key: "ask_1",
        screen: null,
        words: "Ask Leo if he is free Friday",
      });

      // Outbound ask with live followsEntryId.
      appendPeerExchange(
        {
          at: "2026-12-25T10:00:01.000Z",
          direction: "outbound",
          exchangeId: "pex_live",
          followsEntryId: entryId,
          kind: "ask",
          peerId: leoId,
          peerName: "Leo",
          text: "Free Friday?",
        },
        dir
      );
      enqueuePeerInbox(
        {
          at: "2026-12-25T10:00:05.000Z",
          exchangeId: "pex_live",
          id: "pin_r1",
          kind: "reply",
          peerId: leoId,
          peerName: "Leo",
          text: "Yes, free after 7pm.",
        },
        dir
      );

      // Outbound ask with NO followsEntryId (e.g. from a worker).
      appendPeerExchange(
        {
          at: "2026-12-25T10:01:00.000Z",
          direction: "outbound",
          exchangeId: "pex_worker",
          kind: "ask",
          peerId: leoId,
          peerName: "Leo",
          text: "Where is the lease PDF?",
        },
        dir
      );
      enqueuePeerInbox(
        {
          at: "2026-12-25T10:01:05.000Z",
          exchangeId: "pex_worker",
          id: "pin_r2",
          kind: "reply",
          peerId: leoId,
          peerName: "Leo",
          text: "In our shared Drive folder.",
        },
        dir
      );

      const res = await drainPeerInbox(svc, { stateDir: dir });
      expect(res.repliesDelivered).toBe(2);

      const rows = svc.db
        .query<
          {
            answer: string;
            ask_key: string | null;
            follows: number | null;
            kind: string | null;
          },
          []
        >(
          "select answer, ask_key, follows, kind from thread_entry where answer is not null order by id asc"
        )
        .all();
      expect(rows).toHaveLength(2);
      expect(rows[0]!.follows).toBe(entryId);
      expect(rows[0]!.answer).toContain("Yes, free after 7pm.");
      expect(rows[1]!.follows).toBeNull();
      expect(rows[1]!.kind).toBe("told_now");
      expect(rows[1]!.ask_key).toBe("peer_reply:pex_worker");
      expect(rows[1]!.answer).toContain("In our shared Drive folder.");
      expect(readPeerExchanges(dir).length).toBeGreaterThanOrEqual(2);
    } finally {
      db.close();
    }
  });
});
