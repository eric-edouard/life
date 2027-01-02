import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  agentOf,
  assignmentOf,
  turnOf,
} from "../agent-service-reads/agent-service-read";
import { readAssignmentPower } from "../agent-service-reads/assignment-power";
import {
  toldNowKeys,
  toldNowSince,
} from "../agent-service-reads/thread-activity-reads";
import { threadEntriesAskedIn } from "../agent-service-reads/thread-reads";
import {
  PEER_ASK_EVENT,
  PEER_REPLY_EVENT,
} from "../agent-service-reads/wake-policy";
import { clock } from "../core/clock";
import { writeJson } from "../core/files";
import { AGENT_SERVICE_ID } from "../core/life-names";
import { LIFE_STATE_DIR } from "../core/paths";
import type { PeerSendResult } from "../host/connector/peer-client";
import type { PeerFrame } from "../host/connector/peer-link";
import {
  appendPeerExchange,
  enqueuePeerInbox,
  pendingPeerApprovalCards,
  readPeerExchanges,
  recordPairedPeer,
} from "../host/connector/peer-store";
import type { Caller } from "../host/connector/tool-call";
import { submitOwnerRequest } from "../memory/needs-owner/submit-owner-request";
import { effectiveAskAgainAtOf } from "../memory/owner-requests/later-time";
import { requestSubmissionProblemsOf } from "../memory/owner-requests/owner-request-problems";
import { Ask } from "../memory/owner-requests/request-submission";
import { readSubmittedRequestsByIds } from "../memory/owner-requests/submitted-requests";
import { openAssignment } from "./assignments/assignment-writes";
import { drainPeerInbox } from "./peer-inbox";
import { agentToolCallerOf } from "./registered-agent-tools/agent-tool-caller";
import { peerToolsOf } from "./registered-agent-tools/peer-tools";
import { agentToolCapabilitiesOf } from "./registered-agent-tools/registered-agent-tool";
import { queue } from "./store/agent-event-writes";
import type { AgentService } from "./store/agent-service-writes";
import { openAgentServiceStore } from "./store/agent-service-writes";
import { insertAgent } from "./store/agent-session-writes";
import { insertToldNowEntry } from "./store/thread-notice-writes";
import { readUnsentThreadPushes } from "./store/thread-push-queue";
import { insertThreadEntryWithFiles } from "./store/thread-writes";
import { claimTurn } from "./store/turn-writes";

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
    if (dir !== undefined) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
});

const stubSvc = (db: AgentService["db"]): AgentService => ({
  db,
  runtimes: {},
});

describe("peer-inbox & peer-tools", () => {
  test("pins reserved peers assignments unconditionally to reads power", async () => {
    const dir = makeDir();
    const db = openAgentServiceStore(join(dir, "agent-service.sqlite"));
    const svc = stubSvc(db);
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

  test("ask_first submits a valid strict Ask card (including numbered-list / >1200-char peer text), marks turn heard, and settles send failure without retry loop", async () => {
    const dir = makeDir();
    const db = openAgentServiceStore(join(dir, "agent-service.sqlite"));
    const svc = stubSvc(db);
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
      let failNextSend = false;
      const fakeSend = (input: {
        frame: PeerFrame;
        remoteId: string;
      }): Promise<PeerSendResult> => {
        if (failNextSend) {
          failNextSend = false;
          return Promise.resolve({
            error: "peer offline",
            offline: true,
            ok: false,
          });
        }
        sent.push(input);
        return Promise.resolve({ id: input.frame.exchangeId, ok: true });
      };

      // Validate submitted card payloads against REAL `Ask.parse` + `requestSubmissionProblemsOf`!
      const submittedCards: { asker: string; card: Record<string, unknown> }[] =
        [];
      const validatingSubmit = (
        asker: string,
        card: Record<string, unknown>
      ) => {
        expect(asker).toBe(AGENT_SERVICE_ID);
        const parsed = Ask.parse(card);
        expect(requestSubmissionProblemsOf(parsed, clock())).toEqual([]);
        submittedCards.push({ asker, card });
        return Promise.resolve({ id: `req_peer_${submittedCards.length}` });
      };

      const tools = peerToolsOf(svc, {
        sendPeer: fakeSend,
        stateDir: dir,
        submitCard: validatingSubmit,
      });
      const replyTool = tools.find((t) => t.name === "reply_to_peer");
      expect(replyTool).toBeDefined();
      if (!replyTool) {
        return;
      }

      // 1. `ask_first` peer with a numbered list + internal words + >1200-char peer question.
      const askFirstAssign = openAssignment(svc, agentId, {
        openedBy: "agent_service",
      });
      const askFirstTurnId = claimTurn(svc.db, {
        agentId,
        assignmentId: askFirstAssign,
        cause: "event",
        model: "gpt-test",
        move: null,
        session: null,
        startedAt: clock().toISOString(),
      });
      appendPeerExchange(
        {
          at: "2026-12-25T10:00:00.000Z",
          direction: "inbound",
          exchangeId: "pex_sam_1",
          kind: "ask",
          peerId: samId,
          peerName: "Sam",
          text: `1. Did you send the invoice?\n2. Ask your personal agent about the main session.\n${"details ".repeat(200)}`,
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

      const askFirstRow = assignmentOf(svc.db, askFirstAssign);
      expect(askFirstRow).not.toBeNull();
      if (!askFirstRow) {
        return;
      }
      const peerAgentRow = agentOf(svc.db, agentId);
      expect(peerAgentRow).not.toBeNull();
      if (!peerAgentRow) {
        return;
      }
      const peerCall: Caller = {
        agent: peerAgentRow.id,
        can: agentToolCapabilitiesOf(peerAgentRow),
        isHisPhone: false,
        reader: { id: peerAgentRow.id, kind: "agent" },
        report: () => undefined,
        server: { mode: "registered-agent-tools" },
      };
      const peerCaller = agentToolCallerOf(
        svc,
        peerAgentRow,
        askFirstRow,
        undefined,
        peerCall
      );
      const askFirstRes = await replyTool.run(
        { text: "Yes, sent yesterday." },
        askFirstRow,
        undefined,
        peerCaller
      );
      expect(askFirstRes).toEqual({
        cardId: "req_peer_1",
        exchangeId: "pex_sam_1",
        mode: "ask_first",
      });
      expect(sent).toHaveLength(0);
      expect(pendingPeerApprovalCards(dir)).toHaveLength(1);
      expect(turnOf(svc.db, askFirstTurnId)?.outcome).toBe("finished");
      expect(turnOf(svc.db, askFirstTurnId)?.heard_at).not.toBeNull();

      // Owner approves card -> drainPeerInbox dispatches exact text once.
      const approvedCard = {
        answer: { options: ["send"] },
        id: "req_peer_1",
        state: "answered",
      };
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

      // 2. Failed send on approved card settles immediately (never loops on subsequent ticks) and notifies thread.
      appendPeerExchange(
        {
          approveOptionId: "send",
          at: "2026-12-25T10:05:00.000Z",
          cardId: "req_peer_fail",
          exchangeId: "pex_sam_fail",
          kind: "approval_card",
          peerId: samId,
          redactedText: "Will check tomorrow.",
        },
        dir
      );
      failNextSend = true;
      const failedCard = {
        answer: { options: ["send"] },
        id: "req_peer_fail",
        state: "answered",
      };
      const drainedFail = await drainPeerInbox(svc, {
        readCards: () => [failedCard],
        sendPeer: fakeSend,
        stateDir: dir,
      });
      expect(drainedFail.cardsDispatched).toBe(0);
      expect(pendingPeerApprovalCards(dir)).toHaveLength(0);
      const failureEntry = svc.db
        .query<{ answer: string; id: number; kind: string | null }, [string]>(
          "select id, answer, kind from thread_entry where ask_key = ?"
        )
        .get("peer_send_failed:pex_sam_fail");
      expect(failureEntry?.answer).toContain("peer offline");
      expect(failureEntry?.kind).toBe("peer_send_failed");
      expect(
        readUnsentThreadPushes(svc.db).some(
          (p) => p.entryId === failureEntry?.id && p.kind === "thread.failed"
        )
      ).toBe(true);

      // 3. `direct` peer: sends redacted reply immediately, marks turn heard, and refuses second call (at-most-once).
      const directAssign = openAssignment(svc, agentId, {
        openedBy: "agent_service",
      });
      const directTurnId = claimTurn(svc.db, {
        agentId,
        assignmentId: directAssign,
        cause: "event",
        model: "gpt-test",
        move: null,
        session: null,
        startedAt: clock().toISOString(),
      });
      queue(svc.db, PEER_ASK_EVENT, [
        {
          assignment: directAssign,
          eventId: "pin_leo_1",
          payload: { exchangeId: "pex_leo_1", peerId: leoId },
        },
      ]);
      const directRow = assignmentOf(svc.db, directAssign);
      expect(directRow).not.toBeNull();
      if (!directRow) {
        return;
      }
      const directCaller = agentToolCallerOf(
        svc,
        peerAgentRow,
        directRow,
        undefined,
        peerCall
      );
      const directRes = await replyTool.run(
        { text: "Free after 7pm! Card 4111 1111 1111 1111" },
        directRow,
        undefined,
        directCaller
      );
      expect(directRes).toEqual({
        delivered: true,
        exchangeId: "pex_leo_1",
        mode: "direct",
      });
      expect(sent).toHaveLength(2);
      const secondFrame = sent[1]?.frame;
      expect(secondFrame?.kind).toBe("reply");
      expect(
        secondFrame?.kind === "reply" ? secondFrame.text : ""
      ).not.toContain("4111 1111 1111 1111");
      expect(turnOf(svc.db, directTurnId)?.outcome).toBe("finished");
      expect(turnOf(svc.db, directTurnId)?.heard_at).not.toBeNull();
      // Pick 6a (`log: A`): direct answers appear individually in the owner's Life chat with structured metadata,
      // and never leak into `told_now` (`life-first-message.v6`).
      const directEntry = svc.db
        .query<{ answer: string; id: number; kind: string | null }, [string]>(
          "select id, answer, kind from thread_entry where ask_key = ?"
        )
        .get("peer_direct:pex_leo_1");
      expect(directEntry?.kind).toBe("peer_direct");
      expect(directEntry?.answer).toContain("Answered Leo's Life directly.");
      expect(directEntry?.answer).toContain("Free after 7pm!");
      const wireRow = threadEntriesAskedIn(svc.db, "", "9999").find(
        (r) => r.id === directEntry?.id
      );
      expect(JSON.parse(wireRow?.peerDirect ?? "null")).toMatchObject({
        peerId: leoId,
        peerName: "Leo",
      });
      expect(toldNowSince(svc.db, "2020-01-01T00:00:00.000Z")).toEqual([]);
      expect(toldNowKeys(svc.db).size).toBe(0);
      // Pick 6c (`acts: A`): approval card carries Send answer, Don't share, and Later,
      // and real submitOwnerRequest persists a valid askAgainAt so iOS and Android show the Later button.
      const cardOptions = submittedCards[0]?.card.options;
      expect(
        Array.isArray(cardOptions)
          ? cardOptions.map((o: { id: string }) => o.id)
          : []
      ).toEqual(["send", "decline", "later"]);
      const realSubmitted = await submitOwnerRequest(
        "agent_service",
        Ask.parse(submittedCards[0]?.card)
      );
      const storedCard = readSubmittedRequestsByIds([realSubmitted.id])[0];
      expect(storedCard?.askAgainAt).toBeDefined();
      expect(
        effectiveAskAgainAtOf(storedCard?.askAgainAt, storedCard?.deadline)
      ).not.toBeNull();

      await expect(
        replyTool.run(
          { text: "Duplicate reply" },
          directRow,
          undefined,
          directCaller
        )
      ).rejects.toThrow("already answered");
    } finally {
      db.close();
    }
  });

  test("delivers inbound peer replies via insertLateReplyEntry when followsEntryId is live and falls back to insertToldNowEntry when absent", async () => {
    const dir = makeDir();
    const db = openAgentServiceStore(join(dir, "agent-service.sqlite"));
    const svc = stubSvc(db);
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

      const workerAgent = insertAgent(svc.db, {
        brief: "Trip planner",
        runtime: "codex",
      });
      const workerAssign = openAssignment(svc, workerAgent.id, {
        openedBy: "agent_service",
      });
      appendPeerExchange(
        {
          assignmentId: workerAssign,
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
            id: number;
            kind: string | null;
          },
          []
        >(
          "select id, answer, ask_key, follows, kind from thread_entry where answer is not null order by id asc"
        )
        .all();
      expect(rows).toHaveLength(2);
      expect(rows[0]?.follows).toBe(entryId);
      expect(rows[0]?.answer).toContain("Yes, free after 7pm.");
      expect(rows[1]?.follows).toBeNull();
      expect(rows[1]?.kind).toBe("peer_reply");
      expect(rows[1]?.ask_key).toBe("peer_reply:pex_worker");
      expect(rows[1]?.answer).toContain("In our shared Drive folder.");
      const wakeEvent = svc.db
        .query<{ name: string; payload: string }, [string]>(
          "select name, payload from event where assignment_id = ?"
        )
        .get(workerAssign);
      expect(wakeEvent?.name).toBe(PEER_REPLY_EVENT);
      expect(wakeEvent?.payload).toContain("In our shared Drive folder.");

      // Both inbound peer replies queue thread pushes.
      const pushes = readUnsentThreadPushes(svc.db);
      expect(
        pushes.some(
          (p) => p.entryId === rows[0]?.id && p.kind === "thread.answered"
        )
      ).toBe(true);
      expect(
        pushes.some(
          (p) => p.entryId === rows[1]?.id && p.kind === "thread.answered"
        )
      ).toBe(true);

      // Untrusted peer entries (including any legacy `kind = 'told_now'` rows with `peer_*` keys) never enter `toldNowSince` or `toldNowKeys`.
      insertToldNowEntry(svc.db, {
        answer: "Legacy untrusted peer reply",
        at: "2026-12-25T10:02:00.000Z",
        key: "peer_reply:pex_legacy",
        refs: [],
      });
      expect(toldNowSince(svc.db, "2020-01-01T00:00:00.000Z")).toEqual([]);
      expect(toldNowKeys(svc.db).size).toBe(0);
      expect(readPeerExchanges(dir).length).toBeGreaterThanOrEqual(2);
    } finally {
      db.close();
    }
  });

  test("attaches peer personRef to peer_reply and peer_send_failed refs and skips thread pushes for hidden peers", async () => {
    const dir = makeDir();
    const db = openAgentServiceStore(join(dir, "agent-service.sqlite"));
    const svc = stubSvc(db);
    const marksPath = join(LIFE_STATE_DIR, "chat-marks.json");
    const prevMarks = existsSync(marksPath)
      ? readFileSync(marksPath, "utf-8")
      : null;
    try {
      const hiddenId = peerIdOf("hidden-leo");
      recordPairedPeer(
        {
          endpointId: hiddenId,
          name: "Leo",
          personRef: "person:leo",
          trust: "ask_first",
        },
        dir
      );
      writeJson(marksPath, {
        changed: [],
        chats: {},
        filters: [],
        people: { "person:leo": { hiddenInLife: true } },
        seq: 1,
        sources: {},
      });

      appendPeerExchange(
        {
          approveOptionId: "send",
          at: "2026-12-25T10:05:00.000Z",
          cardId: "req_hidden_fail",
          exchangeId: "pex_hidden_fail",
          kind: "approval_card",
          peerId: hiddenId,
          redactedText: "Will check tomorrow.",
        },
        dir
      );
      enqueuePeerInbox(
        {
          at: "2026-12-25T10:06:00.000Z",
          exchangeId: "pex_hidden_reply",
          id: "pin_hidden_reply",
          kind: "reply",
          peerId: hiddenId,
          peerName: "Leo",
          text: "Private update.",
        },
        dir
      );

      await drainPeerInbox(svc, {
        readCards: () => [
          {
            answer: { options: ["send"] },
            id: "req_hidden_fail",
            state: "answered",
          },
        ],
        sendPeer: () =>
          Promise.resolve({ error: "peer offline", offline: true, ok: false }),
        stateDir: dir,
      });

      const failedRow = svc.db
        .query<{ id: number; refs: string }, [string]>(
          "select id, refs from thread_entry where ask_key = ?"
        )
        .get("peer_send_failed:pex_hidden_fail");
      const replyRow = svc.db
        .query<{ id: number; refs: string }, [string]>(
          "select id, refs from thread_entry where ask_key = ?"
        )
        .get("peer_reply:pex_hidden_reply");

      expect(JSON.parse(failedRow?.refs ?? "[]")).toEqual(["person:leo"]);
      expect(JSON.parse(replyRow?.refs ?? "[]")).toEqual(["person:leo"]);
      expect(readUnsentThreadPushes(svc.db)).toEqual([]);
    } finally {
      if (prevMarks === null) {
        rmSync(marksPath, { force: true });
      } else {
        writeFileSync(marksPath, prevMarks);
      }
      db.close();
    }
  });

  test("enforces Hide in Life on list_peers, ask_peer_life, and inbound peer asks while allowing visible and unlinked peers", async () => {
    const dir = makeDir();
    const db = openAgentServiceStore(join(dir, "agent-service.sqlite"));
    const svc = stubSvc(db);
    const marksPath = join(LIFE_STATE_DIR, "chat-marks.json");
    const prevMarks = existsSync(marksPath)
      ? readFileSync(marksPath, "utf-8")
      : null;
    try {
      const hiddenId = peerIdOf("hidden-claire");
      const visibleId = peerIdOf("visible-sam");
      const unlinkedId = peerIdOf("unlinked-nina");
      recordPairedPeer(
        {
          endpointId: hiddenId,
          name: "Claire",
          personRef: "person:claire",
          trust: "ask_first",
        },
        dir
      );
      recordPairedPeer(
        {
          endpointId: visibleId,
          name: "Sam",
          personRef: "person:sam",
          trust: "ask_first",
        },
        dir
      );
      recordPairedPeer(
        {
          endpointId: unlinkedId,
          name: "Nina",
          trust: "ask_first",
        },
        dir
      );
      writeJson(marksPath, {
        changed: [],
        chats: {},
        filters: [],
        people: { "person:claire": { hiddenInLife: true } },
        seq: 1,
        sources: {},
      });

      const { id: mainAgentId } = insertAgent(svc.db, {
        brief: "main brief",
        role: "main",
        runtime: "codex",
      });
      const mainAssignId = openAssignment(svc, mainAgentId, {
        openedBy: "owner",
      });
      const mainAssign = assignmentOf(svc.db, mainAssignId);
      const mainAgent = agentOf(svc.db, mainAgentId);
      expect(mainAssign).not.toBeNull();
      expect(mainAgent).not.toBeNull();
      if (!mainAssign || !mainAgent) {
        return;
      }
      const mainCall: Caller = {
        agent: mainAgent.id,
        can: agentToolCapabilitiesOf(mainAgent),
        isHisPhone: false,
        reader: { id: mainAgent.id, kind: "agent" },
        report: () => undefined,
        server: { mode: "registered-agent-tools" },
      };
      const mainCaller = agentToolCallerOf(
        svc,
        mainAgent,
        mainAssign,
        undefined,
        mainCall
      );

      const sent: { frame: PeerFrame; remoteId: string }[] = [];
      const tools = peerToolsOf(svc, {
        sendPeer: (input) => {
          sent.push(input);
          return Promise.resolve({ id: input.frame.exchangeId, ok: true });
        },
        stateDir: dir,
      });
      const listTool = tools.find((t) => t.name === "list_peers");
      const askTool = tools.find((t) => t.name === "ask_peer_life");
      expect(listTool).toBeDefined();
      expect(askTool).toBeDefined();
      if (!listTool || !askTool) {
        return;
      }

      // list_peers omits hidden Claire, keeps visible Sam and unlinked Nina.
      const listed = z
        .object({ peers: z.array(z.object({ name: z.string() })) })
        .parse(await listTool.run({}, mainAssign, undefined, mainCaller));
      expect(listed.peers.map((p) => p.name).toSorted()).toEqual([
        "Nina",
        "Sam",
      ]);

      // ask_peer_life refuses hidden Claire, allows visible Sam and unlinked Nina.
      await expect(
        askTool.run(
          { peer: "Claire", question: "Are you free?" },
          mainAssign,
          undefined,
          mainCaller
        )
      ).rejects.toThrow("hidden in Life");
      expect(sent).toHaveLength(0);

      await askTool.run(
        { peer: "Sam", question: "Free Friday?" },
        mainAssign,
        undefined,
        mainCaller
      );
      await askTool.run(
        { peer: "Nina", question: "Free Saturday?" },
        mainAssign,
        undefined,
        mainCaller
      );
      expect(sent.map((s) => s.remoteId)).toEqual([visibleId, unlinkedId]);

      // Inbound asks: hidden Claire is acked & skipped (no peers assignment opened), while visible Sam and unlinked Nina queue normally.
      const { id: peersAgentId } = insertAgent(svc.db, {
        brief: "peer brief",
        role: "peers",
        runtime: "codex",
      });
      enqueuePeerInbox(
        {
          at: "2026-12-25T11:00:00.000Z",
          exchangeId: "pex_ask_hidden",
          id: "pin_ask_hidden",
          kind: "ask",
          peerId: hiddenId,
          peerName: "Claire",
          text: "Hidden peer question",
        },
        dir
      );
      enqueuePeerInbox(
        {
          at: "2026-12-25T11:01:00.000Z",
          exchangeId: "pex_ask_visible",
          id: "pin_ask_visible",
          kind: "ask",
          peerId: visibleId,
          peerName: "Sam",
          text: "Visible peer question",
        },
        dir
      );
      enqueuePeerInbox(
        {
          at: "2026-12-25T11:02:00.000Z",
          exchangeId: "pex_ask_unlinked",
          id: "pin_ask_unlinked",
          kind: "ask",
          peerId: unlinkedId,
          peerName: "Nina",
          text: "Unlinked peer question",
        },
        dir
      );

      const drained = await drainPeerInbox(svc, { stateDir: dir });
      expect(drained.asksQueued).toBe(2);
      const queuedEvents = svc.db
        .query<{ payload: string }, [string]>(
          "select payload from event where name = ? order by rowid asc"
        )
        .all(PEER_ASK_EVENT)
        .map((r) =>
          z.object({ exchangeId: z.string() }).parse(JSON.parse(r.payload))
        );
      expect(queuedEvents.map((e) => e.exchangeId)).toEqual([
        "pex_ask_visible",
        "pex_ask_unlinked",
      ]);

      // reply_to_peer refuses if the peer was hidden while a peers turn was already open.
      const hiddenPeerAssignmentId = openAssignment(svc, peersAgentId, {
        openedBy: "agent_service",
      });
      const hiddenPeerAssign = assignmentOf(svc.db, hiddenPeerAssignmentId);
      expect(hiddenPeerAssign).not.toBeNull();
      if (!hiddenPeerAssign) {
        return;
      }
      queue(svc.db, PEER_ASK_EVENT, [
        {
          assignment: hiddenPeerAssignmentId,
          eventId: "ev_hidden_reply_tool",
          payload: {
            at: "2026-12-25T11:03:00.000Z",
            exchangeId: "pex_reply_while_hidden",
            peerId: hiddenId,
            peerName: "Claire",
            question: "Still there?",
            rule: null,
            trust: "direct",
          },
        },
      ]);
      let sendCalled = false;
      const guardedReplyTool = peerToolsOf(svc, {
        sendPeer: (input) => {
          sendCalled = true;
          return Promise.resolve({ id: input.frame.exchangeId, ok: true });
        },
        stateDir: dir,
      }).find((t) => t.name === "reply_to_peer");
      expect(guardedReplyTool).toBeDefined();
      await expect(
        guardedReplyTool?.run(
          { text: "Should not send" },
          hiddenPeerAssign,
          undefined,
          mainCaller
        )
      ).rejects.toThrow("hidden in Life");
      expect(sendCalled).toBe(false);

      // Inbound reply from a hidden peer must NOT wake an open worker assignment via PEER_REPLY_EVENT.
      const workerAgent = insertAgent(svc.db, {
        brief: "worker brief",
        runtime: "codex",
      });
      const workerAssignment = openAssignment(svc, workerAgent.id, {
        openedBy: "owner",
      });
      appendPeerExchange(
        {
          assignmentId: workerAssignment,
          at: "2026-12-25T11:04:00.000Z",
          direction: "outbound",
          exchangeId: "pex_hidden_worker_reply",
          kind: "ask",
          peerId: hiddenId,
          peerName: "Claire",
          text: "Original ask before hiding",
        },
        dir
      );
      enqueuePeerInbox(
        {
          at: "2026-12-25T11:05:00.000Z",
          exchangeId: "pex_hidden_worker_reply",
          id: "pin_hidden_worker_reply",
          kind: "reply",
          peerId: hiddenId,
          peerName: "Claire",
          text: "Reply after hiding",
        },
        dir
      );
      await drainPeerInbox(svc, { stateDir: dir });
      const wokenEvents = svc.db
        .query<{ rowid: number }, [string, string]>(
          "select rowid from event where assignment_id = ? and name = ?"
        )
        .all(workerAssignment, PEER_REPLY_EVENT);
      expect(wokenEvents).toEqual([]);
    } finally {
      if (prevMarks === null) {
        rmSync(marksPath, { force: true });
      } else {
        writeFileSync(marksPath, prevMarks);
      }
      db.close();
    }
  });

  test("declined approval card notifies the asking peer once, and an unanswered outbound ask settles after 24h even with an empty inbox", async () => {
    const dir = makeDir();
    const db = openAgentServiceStore(join(dir, "agent-service.sqlite"));
    const svc = stubSvc(db);
    try {
      const peerId = peerIdOf("peer-decline-notify");
      recordPairedPeer(
        { endpointId: peerId, name: "Mina", trust: "ask_first" },
        dir
      );
      appendPeerExchange(
        {
          approveOptionId: "send",
          at: "2026-12-25T10:00:00.000Z",
          cardId: "card_declined_1",
          exchangeId: "pex_declined_1",
          kind: "approval_card",
          peerId,
          redactedText: "Private answer",
        },
        dir
      );
      const sentFrames: { frame: PeerFrame; remoteId: string }[] = [];
      await drainPeerInbox(svc, {
        readCards: () => [
          {
            answer: { options: ["decline"] },
            id: "card_declined_1",
            state: "answered",
          },
        ],
        sendPeer: (input) => {
          sentFrames.push(input);
          return Promise.resolve({ id: input.frame.exchangeId, ok: true });
        },
        stateDir: dir,
      });
      expect(sentFrames).toHaveLength(1);
      expect(sentFrames[0]).toMatchObject({
        frame: { exchangeId: "pex_declined_1", kind: "declined" },
        remoteId: peerId,
      });

      // Outbound ask older than 24h settles locally with a stated outcome even when inbox.jsonl is empty.
      const workerAgent = insertAgent(svc.db, {
        brief: "worker brief",
        runtime: "codex",
      });
      const workerAssignment = openAssignment(svc, workerAgent.id, {
        openedBy: "owner",
      });
      const oldAt = new Date(clock().getTime() - 25 * 3_600_000).toISOString();
      appendPeerExchange(
        {
          assignmentId: workerAssignment,
          at: oldAt,
          direction: "outbound",
          exchangeId: "pex_expired_1",
          kind: "ask",
          peerId,
          peerName: "Mina",
          text: "Are you free Thursday?",
        },
        dir
      );
      await drainPeerInbox(svc, { stateDir: dir });
      expect(
        readPeerExchanges(dir).some(
          (e) =>
            e.kind === "declined" &&
            e.exchangeId === "pex_expired_1" &&
            e.reason === "no_response"
        )
      ).toBe(true);
      const entry = svc.db
        .query<{ answer: string; kind: string }, [string]>(
          "select answer, kind from thread_entry where ask_key = ?"
        )
        .get("peer_reply:pex_expired_1");
      expect(entry?.kind).toBe("peer_reply");
      expect(entry?.answer).toContain("Mina's Life");
      const woken = svc.db
        .query<{ payload: string }, [string, string]>(
          "select payload from event where assignment_id = ? and name = ?"
        )
        .all(workerAssignment, PEER_REPLY_EVENT);
      expect(woken).toHaveLength(1);

      // Inbound declined and delivery_failed inbox items end the question with a stated outcome.
      appendPeerExchange(
        {
          at: clock().toISOString(),
          direction: "outbound",
          exchangeId: "pex_inbound_declined",
          kind: "ask",
          peerId,
          peerName: "Mina",
          text: "Any plans?",
        },
        dir
      );
      enqueuePeerInbox(
        {
          at: clock().toISOString(),
          exchangeId: "pex_inbound_declined",
          id: "pin_declined_1",
          kind: "declined",
          peerId,
          peerName: "Mina",
          reason: "delivery_failed",
        },
        dir
      );
      await drainPeerInbox(svc, { stateDir: dir });
      const deliveryFailedEntry = svc.db
        .query<{ answer: string; kind: string }, [string]>(
          "select answer, kind from thread_entry where ask_key = ?"
        )
        .get("peer_reply:pex_inbound_declined");
      expect(deliveryFailedEntry?.kind).toBe("peer_reply");
      expect(deliveryFailedEntry?.answer).toContain(
        "could not deliver its answer"
      );

      // Non-offline reply send failure sends one-time delivery_failed; offline failure sends none; paused peer decline sends none.
      const sentOnFail: { frame: PeerFrame; remoteId: string }[] = [];
      appendPeerExchange(
        {
          approveOptionId: "send",
          at: clock().toISOString(),
          cardId: "card_fail_reachable",
          exchangeId: "pex_fail_reachable",
          kind: "approval_card",
          peerId,
          redactedText: "Too big",
        },
        dir
      );
      await drainPeerInbox(svc, {
        readCards: () => [
          {
            answer: { options: ["send"] },
            id: "card_fail_reachable",
            state: "answered",
          },
        ],
        sendPeer: (input) => {
          sentOnFail.push(input);
          if (input.frame.kind === "reply") {
            return Promise.resolve({ error: "peer inbox full", ok: false });
          }
          return Promise.resolve({ id: input.frame.exchangeId, ok: true });
        },
        stateDir: dir,
      });
      expect(sentOnFail.map((s) => s.frame.kind)).toEqual([
        "reply",
        "declined",
      ]);

      const sentOffline: { frame: PeerFrame; remoteId: string }[] = [];
      appendPeerExchange(
        {
          approveOptionId: "send",
          at: clock().toISOString(),
          cardId: "card_fail_offline",
          exchangeId: "pex_fail_offline",
          kind: "approval_card",
          peerId,
          redactedText: "Offline peer",
        },
        dir
      );
      await drainPeerInbox(svc, {
        readCards: () => [
          {
            answer: { options: ["send"] },
            id: "card_fail_offline",
            state: "answered",
          },
        ],
        sendPeer: (input) => {
          sentOffline.push(input);
          return Promise.resolve({
            error: "peer timed out",
            offline: true,
            ok: false,
          });
        },
        stateDir: dir,
      });
      expect(sentOffline.map((s) => s.frame.kind)).toEqual(["reply"]);
    } finally {
      db.close();
    }
  });
});
