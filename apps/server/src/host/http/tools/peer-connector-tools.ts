import { z } from "zod";

import { off } from "../../../core/outputs";
import { notDone } from "../../../core/refused";
import {
  hasAnyHidden,
  readHiddenSubjectsNow,
} from "../../../memory/reads/hidden-visibility";
import {
  ensureMacLinkStarted,
  macLinkAddress,
  RELAY,
} from "../../connector/mac-link";
import {
  decodePeerInviteToken,
  dialPeerPair,
  encodePeerInviteToken,
} from "../../connector/peer-link";
import {
  createPeerInvite,
  findPeer,
  listPeers,
  PeerTrust,
  readPeerExchanges,
  recordPairedPeer,
  setPeerPaused,
  unpairPeer,
  updatePeerTrust,
} from "../../connector/peer-store";
import { isOwnersApp } from "../../connector/tool-call";
import type { Caller } from "../../connector/tool-call";
import { recordOwnerChange } from "../../health/owner-changes";
import type { ConnectorTool, LifeServer } from "../mcp-tool";
import { connectorTool } from "../mcp-tool";

// Phone-facing Connected Lives connector tools (one source of truth for Settings › Privacy › Connected Lives
// AND the person's own page). Writes require the owner's phone or Mac app, never an agent.

export const READ_CONNECTED_LIVES = connectorTool({
  access: "read",
  input: z
    .object({
      includeHidden: z.boolean().optional(),
      limit: z.number().int().min(1).max(100).optional(),
      peer: z.string().trim().min(1).max(120).optional(),
      personRef: z.string().trim().min(1).max(120).optional(),
    })
    .strict(),
  isHisOnly: true,
  name: "read_connected_lives",
  run: async (args, _caller: Caller<LifeServer>) => {
    const visibility =
      args.includeHidden === true ? undefined : await readHiddenSubjectsNow();
    const allPeers = listPeers();
    const hiddenPeerIds = new Set<string>();
    const visiblePeers =
      visibility && hasAnyHidden(visibility.hidden)
        ? allPeers.filter((p) => {
            if (visibility.isPersonHidden(p.personRef)) {
              hiddenPeerIds.add(p.endpointId);
              return false;
            }
            return true;
          })
        : allPeers;
    const filteredPeers = visiblePeers.filter((p) => {
      if (args.peer !== undefined) {
        const q = args.peer.toLowerCase();
        const matchesPeer =
          p.endpointId === args.peer ||
          p.name.toLowerCase() === q ||
          p.personRef?.toLowerCase() === q;
        if (!matchesPeer) {
          return false;
        }
      }
      if (
        args.personRef !== undefined &&
        p.personRef?.toLowerCase() !== args.personRef.toLowerCase()
      ) {
        return false;
      }
      return true;
    });
    const peerIds = new Set(filteredPeers.map((p) => p.endpointId));
    const limit = args.limit ?? 30;
    const exchanges = readPeerExchanges()
      .filter((e) => {
        if (hiddenPeerIds.has(e.peerId)) {
          return false;
        }
        return args.peer !== undefined || args.personRef !== undefined
          ? peerIds.has(e.peerId)
          : true;
      })
      .slice(-limit);
    return {
      exchanges,
      peers: filteredPeers.map((p) => ({
        endpointId: p.endpointId,
        lastSeenAt: p.lastSeenAt,
        name: p.name,
        pairedAt: p.pairedAt,
        paused: p.paused === true,
        personRef: p.personRef,
        rule: p.rule,
        trust: p.trust,
      })),
    };
  },
  says: "Connected Lives & exchanges.",
  surfaces: ["connector"],
});

const ManageConnectedLifeInput = z
  .object({
    action: z.enum([
      "invite",
      "join",
      "trust",
      "pause",
      "resume",
      "disconnect",
    ]),
    confirmed: z.boolean().optional(),
    name: z.string().trim().min(1).max(120).optional(),
    peer: z.string().trim().min(1).max(120).optional(),
    personRef: z.string().trim().min(1).max(120).optional(),
    rule: z.string().max(1000).nullable().optional(),
    token: z.string().trim().min(1).max(2000).optional(),
    trust: PeerTrust.optional(),
  })
  .strict();

type ManageArgs = z.infer<typeof ManageConnectedLifeInput>;

const logConnectedLifeTap = (ref: string, what: string) => {
  recordOwnerChange({
    act: "paired-app",
    allowedBy: "his tap in his app",
    from: "tap",
    ref,
    what,
  });
};

async function handleInvite(args: ManageArgs) {
  if (args.name === undefined || args.name === "") {
    throw notDone("creating an invite needs your display name (`name`).");
  }
  if (off("connector") !== undefined) {
    throw notDone("connector is off; turn it on before connecting a Life.");
  }
  const { mac } = await macLinkAddress();
  const { code, expires } = createPeerInvite({
    name: args.name,
    personRef: args.personRef,
    rule: args.rule ?? undefined,
    trust: args.trust,
  });
  const token = encodePeerInviteToken({ code, mac, name: args.name });
  logConnectedLifeTap("peer-invite", "created a Connected Life invite");
  return {
    expiresAt: new Date(expires).toISOString(),
    token,
    trust: args.trust ?? "ask_first",
  };
}

async function handleJoin(args: ManageArgs) {
  if (
    args.name === undefined ||
    args.name === "" ||
    args.token === undefined ||
    args.token === ""
  ) {
    throw notDone(
      "joining needs your display name (`name`) and invite (`token`)."
    );
  }
  if (off("connector") !== undefined) {
    throw notDone("connector is off; turn it on before connecting a Life.");
  }
  let invite: ReturnType<typeof decodePeerInviteToken>;
  try {
    invite = decodePeerInviteToken(args.token);
  } catch {
    throw notDone("that invite code is not valid.");
  }
  const reply = await dialPeerPair(
    {
      code: invite.code,
      myName: args.name,
      relay: RELAY,
      remoteId: invite.mac,
    },
    ensureMacLinkStarted
  );
  if (!reply.ok) {
    throw notDone(reply.error);
  }
  const peer = recordPairedPeer({
    endpointId: invite.mac,
    name: reply.name,
    personRef: args.personRef,
    rule: args.rule ?? undefined,
    trust: args.trust,
  });
  logConnectedLifeTap(peer.endpointId, `connected ${peer.name}'s Life`);
  return { ok: true, peer };
}

function handleExistingPeerAction(args: ManageArgs, peerQuery: string) {
  if (args.action === "trust") {
    if (!args.trust) {
      throw notDone('changing trust needs `trust` ("ask_first" or "direct").');
    }
    const updated = updatePeerTrust(peerQuery, {
      rule: args.rule,
      trust: args.trust,
    });
    if (!updated) {
      throw notDone(`no connected Life matching "${peerQuery}".`);
    }
    logConnectedLifeTap(
      updated.endpointId,
      `set ${updated.name}'s Life to ${updated.trust}`
    );
    return { ok: true, peer: updated };
  }

  if (args.action === "pause" || args.action === "resume") {
    const paused = args.action === "pause";
    const updated = setPeerPaused(peerQuery, paused);
    if (!updated) {
      throw notDone(`no connected Life matching "${peerQuery}".`);
    }
    logConnectedLifeTap(
      updated.endpointId,
      `${paused ? "paused" : "resumed"} ${updated.name}'s Life`
    );
    return { ok: true, peer: updated };
  }

  if (args.confirmed !== true) {
    throw notDone(
      'disconnecting a Life needs his "Are you sure?" first (`confirmed`).'
    );
  }
  const existing = findPeer(peerQuery);
  if (!existing) {
    throw notDone(`no connected Life matching "${peerQuery}".`);
  }
  unpairPeer(existing.endpointId);
  logConnectedLifeTap(
    existing.endpointId,
    `disconnected ${existing.name}'s Life`
  );
  return { disconnected: existing.name, ok: true };
}

export const MANAGE_CONNECTED_LIFE = connectorTool({
  access: "write",
  input: ManageConnectedLifeInput,
  isHisOnly: true,
  name: "manage_connected_life",
  ownerAppOnly: "phoneOrMac",
  run: async (args, caller: Caller<LifeServer>) => {
    if (!isOwnersApp(caller)) {
      throw notDone("only his phone or Mac app may manage Connected Lives.");
    }
    if (args.action === "invite") {
      return await handleInvite(args);
    }
    if (args.action === "join") {
      return await handleJoin(args);
    }
    if (args.peer === undefined || args.peer === "") {
      throw notDone(`"${args.action}" needs a connected Life (\`peer\`).`);
    }
    return handleExistingPeerAction(args, args.peer);
  },
  says: "Manage Connected Lives.",
  surfaces: ["connector"],
});

export const PEER_CONNECTOR_TOOLS: readonly ConnectorTool[] = [
  READ_CONNECTED_LIVES,
  MANAGE_CONNECTED_LIFE,
];
