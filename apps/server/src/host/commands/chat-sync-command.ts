import { Command } from "commander";

import { clock } from "../../core/clock";
import { hold } from "../../core/lock";
import { SourceName } from "../../core/source-name";
import { healBridges } from "../bridges/bridges";
import type { PortalJoinChange } from "../bridges/portal-joins";
import { recordPortalJoinProof } from "../bridges/portal-joins";
import {
  account,
  chatSyncDepsNow,
  startChatSync,
} from "../messaging/chat-sync";
import type { ExitSlot } from "./cli-output";
import { addSub } from "./cli-output";

async function recordAndHeal(c: PortalJoinChange): Promise<number> {
  console.log(JSON.stringify(recordPortalJoinProof(c)));
  try {
    await healBridges();
  } catch (error) {
    // Recorded all the same, so joins follow it at once: only the bridges are still to take it.
    process.stderr.write(
      `Recorded. The bridges take it at their next daily restart: ${error instanceof Error ? error.message : String(error)}\n`
    );
    return 1;
  }
  return 0;
}

/** Builds the `chat-sync` Commander command (zero options on `chat-sync` itself). */
export function buildChatSyncCommand(slot: ExitSlot): Command {
  const cmd = new Command("chat-sync");
  addSub(
    cmd,
    "run",
    slot,
    async () => {
      await hold("chat-sync");
      startChatSync();
      return await new Promise<number>(() => undefined);
    },
    { cmd: { hidden: true, isDefault: true } }
  );
  addSub(
    cmd,
    "join-proof [room]",
    slot,
    async (
      room: string | undefined,
      opts: { fail?: string; pass?: boolean },
      sub: Command
    ) => {
      const isPass = Boolean(opts.pass);
      const why = opts.fail;
      if (!(room || isPass || why)) {
        sub.outputHelp({ error: true });
        return 2;
      }
      if (room) {
        if (!account()) {
          console.error("No homeserver account: set up the bridges first.");
          return 1;
        }
        await chatSyncDepsNow().join(room);
        console.log(
          JSON.stringify(recordPortalJoinProof({ kind: "proof-room", room }))
        );
      }
      if (isPass) {
        return await recordAndHeal({
          at: clock().toISOString(),
          kind: "pass",
        });
      }
      return why ? await recordAndHeal({ kind: "fail", why }) : 0;
    },
    { options: ["--pass", "--fail <why>"] }
  );
  addSub(
    cmd,
    "double-puppet <network>",
    slot,
    (networkArg: string, opts: { remove?: boolean }, sub: Command) => {
      const network = SourceName.safeParse(networkArg);
      if (!network.success) {
        sub.outputHelp({ error: true });
        return 2;
      }
      return recordAndHeal({
        kind: "double-puppet",
        network: network.data,
        on: !opts.remove,
      });
    },
    { options: ["--remove"] }
  );
  return cmd;
}
