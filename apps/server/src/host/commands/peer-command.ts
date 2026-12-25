import { Command } from "commander";

import { macLinkAddress } from "../connector/mac-link";
import { callGatewayPeerPair } from "../connector/peer-client";
import {
  decodePeerInviteToken,
  encodePeerInviteToken,
} from "../connector/peer-link";
import {
  createPeerInvite,
  listPeers,
  PeerTrust,
  readPeerExchanges,
  recordPairedPeer,
  setPeerPaused,
  unpairPeer,
  updatePeerTrust,
} from "../connector/peer-store";
import type { ExitSlot } from "./cli-output";
import { printJson, setExit } from "./cli-output";

// Owner CLI for Life-to-Life Peer Link (`bun life peer …`): invite, join, list, trust, pause, resume, unpair,
// exchanges. Guarded by `OWNER_WRITES` (`peer: true`) so registered agents can never pair, widen trust, or unpair.

const failLine = (message: string) => {
  process.stderr.write(`${message}\n`);
  return 2;
};

export function buildPeerCommand(slot: ExitSlot): Command {
  const cmd = new Command("peer");

  cmd
    .command("invite")
    .description("Create a 5-minute one-time invite token for another Life")
    .requiredOption("--name <name>", "Your display name shown to the peer")
    .option(
      "--trust <mode>",
      "Initial trust mode (ask_first or direct)",
      "ask_first"
    )
    .option("--rule <text>", "Optional plain-English rule for direct replies")
    .option("--person <ref>", "Optional person:<id> directory link")
    .action(
      setExit(
        slot,
        async (opts: {
          name: string;
          person?: string;
          rule?: string;
          trust: string;
        }) => {
          const trust = PeerTrust.safeParse(opts.trust);
          if (!trust.success) {
            return failLine("trust must be ask_first or direct");
          }
          const { mac } = await macLinkAddress();
          const { code, expires } = createPeerInvite({
            name: opts.name,
            personRef: opts.person,
            rule: opts.rule,
            trust: trust.data,
          });
          const token = encodePeerInviteToken({
            code,
            mac,
            name: opts.name.trim(),
          });
          return printJson({
            expiresAt: new Date(expires).toISOString(),
            token,
            trust: trust.data,
          });
        }
      )
    );

  cmd
    .command("join <token>")
    .description("Pair with another Life using its one-time invite token")
    .requiredOption("--name <name>", "Your display name shown to the peer")
    .option(
      "--trust <mode>",
      "Initial trust mode (ask_first or direct)",
      "ask_first"
    )
    .option("--rule <text>", "Optional plain-English rule for direct replies")
    .option("--person <ref>", "Optional person:<id> directory link")
    .action(
      setExit(
        slot,
        async (
          token: string,
          opts: {
            name: string;
            person?: string;
            rule?: string;
            trust: string;
          }
        ) => {
          const trust = PeerTrust.safeParse(opts.trust);
          if (!trust.success) {
            return failLine("trust must be ask_first or direct");
          }
          let invite: ReturnType<typeof decodePeerInviteToken>;
          try {
            invite = decodePeerInviteToken(token);
          } catch (error) {
            return failLine(
              error instanceof Error ? error.message : "invalid invite token"
            );
          }
          const reply = await callGatewayPeerPair({
            code: invite.code,
            myName: opts.name.trim(),
            remoteId: invite.mac,
          });
          if (!reply.ok) {
            return failLine(reply.error);
          }
          const peer = recordPairedPeer({
            endpointId: invite.mac,
            name: reply.name,
            personRef: opts.person,
            rule: opts.rule,
            trust: trust.data,
          });
          return printJson({ ok: true, peer });
        }
      )
    );

  cmd
    .command("list")
    .description("List paired peer Lives")
    .action(setExit(slot, () => printJson({ peers: listPeers() })));

  cmd
    .command("trust <peer> <mode>")
    .description(
      "Change a peer's trust mode (ask_first or direct) and optional rule"
    )
    .option("--rule <text>", "Plain-English rule for direct replies")
    .option("--clear-rule", "Clear any stored rule")
    .action(
      setExit(
        slot,
        (
          peer: string,
          mode: string,
          opts: { clearRule?: boolean; rule?: string }
        ) => {
          const trust = PeerTrust.safeParse(mode);
          if (!trust.success) {
            return failLine("trust must be ask_first or direct");
          }
          const updated = updatePeerTrust(peer, {
            rule: opts.clearRule === true ? null : opts.rule,
            trust: trust.data,
          });
          if (!updated) {
            return failLine(`unknown peer: ${peer}`);
          }
          return printJson({ ok: true, peer: updated });
        }
      )
    );

  cmd
    .command("pause <peer>")
    .description("Temporarily pause incoming asks from a paired peer")
    .action(
      setExit(slot, (peer: string) => {
        const updated = setPeerPaused(peer, true);
        if (!updated) {
          return failLine(`unknown peer: ${peer}`);
        }
        return printJson({ ok: true, peer: updated });
      })
    );

  cmd
    .command("resume <peer>")
    .description("Resume incoming asks from a paused peer")
    .action(
      setExit(slot, (peer: string) => {
        const updated = setPeerPaused(peer, false);
        if (!updated) {
          return failLine(`unknown peer: ${peer}`);
        }
        return printJson({ ok: true, peer: updated });
      })
    );

  cmd
    .command("unpair <peer>")
    .description("Immediately revoke a paired peer Life")
    .action(
      setExit(slot, (peer: string) => {
        const removed = unpairPeer(peer);
        if (!removed) {
          return failLine(`unknown peer: ${peer}`);
        }
        return printJson({ ok: true, unpaired: removed.name });
      })
    );

  cmd
    .command("exchanges")
    .description("Show recent peer asks and replies")
    .option("--limit <n>", "Maximum events to return", "30")
    .action(
      setExit(slot, (opts: { limit: string }) => {
        const n = Math.max(
          1,
          Math.min(200, Number.parseInt(opts.limit, 10) || 30)
        );
        const all = readPeerExchanges();
        return printJson({ exchanges: all.slice(-n) });
      })
    );

  return cmd;
}
