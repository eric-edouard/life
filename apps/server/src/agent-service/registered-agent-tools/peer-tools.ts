import { randomBytes } from "node:crypto";

import { z } from "zod";

import { boundPeerAskOf } from "../../agent-service-reads/peer-reads";
import { sliceWellFormedOf } from "../../core/clip-words";
import { clock, DAY } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { redact } from "../../core/redact";
import { notDone } from "../../core/refused";
import { callGatewayPeerSend } from "../../host/connector/peer-client";
import {
  appendPeerExchange,
  findInboundExchange,
  findPeer,
  hasSettledInboundExchange,
  listPeers,
  readPeerState,
} from "../../host/connector/peer-store";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { readHiddenSubjectsNow } from "../../memory/reads/hidden-visibility";
import { turnsIn } from "../main-session/main-session-turn-state";
import type { AgentService } from "../store/agent-service-writes";
import { closeOpenAssignment } from "../store/assignment-store-writes";
import { insertPeerEntry } from "../store/thread-notice-writes";
import { markTurnHeard } from "../store/turn-writes";
import type { RegisteredAgentTool } from "./registered-agent-tool";
import { registeredAgentTool } from "./registered-agent-tool";

// Peer Link tools on the agent tool server (`agent-tool-mcp.ts`):
// - `list_peers` and `ask_peer_life`: `main` and `worker` only (never `reader`, never `peers` -> prevents ping-pong loops).
// - `reply_to_peer`: reserved `"peers"` role only, bound in code to the active assignment's exact `(peerId, exchangeId)`,
//   at-most-once, passing text through `redact()`, and card-gated in code when `trust === "ask_first"` or `askOwner: true`.

export interface PeerToolsDeps {
  sendPeer?: typeof callGatewayPeerSend;
  stateDir?: string;
  submitCard?: typeof submitOwnerRequest;
}

export function peerToolsOf(
  agentService: AgentService,
  deps: PeerToolsDeps = {}
): RegisteredAgentTool<z.ZodObject>[] {
  const sendPeer = deps.sendPeer ?? callGatewayPeerSend;
  const submitCard = deps.submitCard ?? submitOwnerRequest;
  const dir = deps.stateDir;

  return [
    registeredAgentTool({
      access: "read",
      allowedAgentRoles: ["main", "worker"],
      input: z.strictObject({}),
      name: "list_peers",
      run: async () => {
        const hidden = await readHiddenSubjectsNow(clock());
        return {
          peers: listPeers(dir)
            .filter((p) => !hidden.isPersonHidden(p.personRef))
            .map((p) => ({
              lastSeenAt: p.lastSeenAt,
              name: p.name,
              paused: p.paused === true,
              personRef: p.personRef,
              rule: p.rule,
              trust: p.trust,
            })),
        };
      },
      says: 'List people whose Life is connected to this Life (Connected Lives), their trust mode ("ask_first" or "direct"), and any owner rule.',
    }),
    registeredAgentTool({
      access: "write",
      allowedAgentRoles: ["main", "worker"],
      input: z.strictObject({
        peer: z.string().trim().min(1).max(120),
        question: z.string().trim().min(1).max(16_000),
      }),
      name: "ask_peer_life",
      run: async ({ peer: peerQuery, question }, s, turn) => {
        const peer = findPeer(peerQuery, dir);
        if (!peer) {
          throw notDone(`no paired peer matching "${peerQuery}".`);
        }
        const hidden = await readHiddenSubjectsNow(clock());
        if (hidden.isPersonHidden(peer.personRef)) {
          throw notDone(`${peer.name} is hidden in Life.`);
        }
        if (peer.paused === true) {
          throw notDone(`${peer.name} is currently paused.`);
        }
        const exchangeId = `pex_${randomBytes(8).toString("hex")}`;
        const redacted = redact(question);
        const res = await sendPeer({
          frame: { exchangeId, kind: "ask", text: redacted },
          remoteId: peer.endpointId,
        });
        if (!res.ok) {
          const status =
            res.connectorOff === true
              ? "connector_off"
              : res.offline === true
                ? "offline"
                : "refused";
          throw notDone(
            `could not ask ${peer.name}'s Life (${status}): ${res.error}`
          );
        }
        const activeMain =
          turn === undefined || turn === null
            ? undefined
            : turnsIn(agentService.db).get(turn.id);
        appendPeerExchange(
          {
            ...(activeMain === undefined ? { assignmentId: s.id } : {}),
            at: clock().toISOString(),
            direction: "outbound",
            exchangeId,
            ...(activeMain?.entry !== undefined
              ? { followsEntryId: activeMain.entry }
              : {}),
            kind: "ask",
            peerId: peer.endpointId,
            peerName: peer.name,
            text: redacted,
          },
          dir
        );
        return { exchangeId, peer: peer.name, status: "sent" };
      },
      says: "Ask a connected person's Life a question over the encrypted peer link (their Life handles their own privacy check — asking them or answering directly). Their reply returns to this thread and automatically wakes an open worker assignment via `peer.reply`, so never poll.",
    }),
    registeredAgentTool({
      access: "write",
      allowedAgentRoles: ["peers"],
      input: z.strictObject({
        askOwner: z.boolean().optional(),
        text: z.string().trim().min(1).max(16_000),
      }),
      name: "reply_to_peer",
      run: async ({ askOwner, text }, s) => {
        const binding = boundPeerAskOf(agentService.db, s.id);
        if (!binding) {
          throw notDone("this turn is not bound to an active peer ask.");
        }
        const { exchangeId, peerId } = binding;
        if (hasSettledInboundExchange(exchangeId, peerId, dir)) {
          throw notDone("this peer ask was already answered.");
        }
        const peer = readPeerState(dir).peers[peerId];
        if (!peer || peer.paused === true) {
          throw notDone("this peer is no longer active.");
        }
        const hidden = await readHiddenSubjectsNow(clock());
        if (
          peer.personRef !== undefined &&
          hidden.isPersonHidden(peer.personRef)
        ) {
          throw notDone("this peer is hidden in Life.");
        }
        const redacted = redact(text);
        const now = clock();
        const nowIso = now.toISOString();

        // Direct auto-reply is allowed ONLY when the owner opted into `direct` trust AND the agent didn't escalate.
        if (peer.trust === "direct" && askOwner !== true) {
          const res = await sendPeer({
            frame: { exchangeId, kind: "reply", text: redacted },
            remoteId: peerId,
          });
          if (!res.ok) {
            throw notDone(`could not send reply to ${peer.name}: ${res.error}`);
          }
          appendPeerExchange(
            {
              at: nowIso,
              direction: "outbound",
              exchangeId,
              kind: "reply",
              peerId,
              text: redacted,
            },
            dir
          );
          const inboundDirect = findInboundExchange(exchangeId, dir);
          insertPeerEntry(agentService.db, {
            answer: [
              `Answered ${peer.name}'s Life directly.`,
              inboundDirect ? `Asked: ${inboundDirect.text}` : "",
              `Replied: ${redacted}`,
            ]
              .filter(Boolean)
              .join("\n\n"),
            at: nowIso,
            key: `peer_direct:${exchangeId}`,
            kind: "peer_direct",
            peerDirect: {
              ...(inboundDirect ? { asked: inboundDirect.text } : {}),
              peerId,
              peerName: peer.name,
              replied: redacted,
            },
            refs:
              peer.personRef !== undefined && peer.personRef !== ""
                ? [peer.personRef]
                : [],
          });
          markTurnHeard(agentService.db, s, "finished");
          closeOpenAssignment(agentService.db, s.id, { outcome: "replied" });
          return { delivered: true, exchangeId, mode: "direct" };
        }

        // `ask_first` (default) or escalated `direct`: submit a valid strict `Ask` card with code-owned `send`/`decline`
        // options showing the exact redacted reply text in fenced blocks (so numbered lists, internal terms, or long
        // peer text cannot trigger `requestSubmissionProblemsOf` rejections), then close this assignment immediately.
        const inbound = findInboundExchange(exchangeId, dir);
        const safeFence = (raw: string, maxChars?: number) => {
          const clipped =
            maxChars !== undefined && raw.length > maxChars
              ? `${sliceWellFormedOf(raw, maxChars - 1)}…`
              : raw;
          return `\`\`\`text\n${clipped.replaceAll("```", "'''")}\n\`\`\``;
        };
        const deadline = new Date(now.getTime() + DAY).toISOString();
        const submitted = await submitCard(AGENT_SERVICE_ID, {
          ask: `Approve reply to ${peer.name}'s Life`,
          context: [
            inbound
              ? `${peer.name}'s Life asked:\n${safeFence(inbound.text, 500)}`
              : "",
            `Proposed reply:\n${safeFence(redacted)}`,
          ]
            .filter(Boolean)
            .join("\n\n"),
          deadline,
          options: [
            { id: "send", label: "Send answer", outgoing: true },
            { id: "decline", label: "Don't share" },
            { icon: "later", id: "later", label: "Later" },
          ],
          push: "good_moment",
          question: `Send this reply to ${peer.name}'s Life?`,
          recommended: "send",
          ...(peer.personRef !== undefined && peer.personRef !== ""
            ? { subject: peer.personRef }
            : {}),
          title: `Reply to ${peer.name}'s Life`,
        });
        appendPeerExchange(
          {
            approveOptionId: "send",
            at: nowIso,
            cardId: submitted.id,
            exchangeId,
            kind: "approval_card",
            peerId,
            redactedText: redacted,
          },
          dir
        );
        markTurnHeard(agentService.db, s, "finished");
        closeOpenAssignment(agentService.db, s.id, {
          outcome: "approval_requested",
        });
        return { cardId: submitted.id, exchangeId, mode: "ask_first" };
      },
      says: 'Answer the peer ask bound to this turn. On "ask_first" (or with `askOwner: true`), proposes the exact reply to the owner as a card.',
    }),
  ];
}
