import { Command } from "commander";

import { clearRevokedPhonePush } from "../../phone-push/voice-server-push";
import {
  changeRegisteredAgent,
  RegisteredAgentChange,
} from "../agents/change-registered-agent";
import { readRegisteredAgents } from "../agents/registered-agents";
import {
  hasPairedPhone,
  isPairedPhoneClient,
  readPairedApps,
  revokePairedApp,
} from "../connector/oauth-store";
import type { ExitSlot } from "./cli-output";
import { addSub, printJson, refusingCommand } from "./cli-output";

// His grants from a shell (`bun life agents`, `bun life pair list|revoke`),
// run on his words (`--said`), never by a registered agent (`OWNER_WRITES`).

/** Builds `bun life agents` (`list` | `change`). Zero options on `agents` itself. */
export function buildAgentsCommand(slot: ExitSlot): Command {
  const cmd = new Command("agents");
  addSub(cmd, "list", slot, () =>
    refusingCommand(async () => printJson(await readRegisteredAgents()))
  );
  addSub(
    cmd,
    "change <json>",
    slot,
    (json: string, opts: { said: string }) =>
      refusingCommand(async () => {
        const change = RegisteredAgentChange.parse({
          ...JSON.parse(json),
          said: opts.said,
        });
        return printJson(
          await changeRegisteredAgent(change, undefined, undefined, {
            via: "session",
          })
        );
      }),
    { required: ["--said <words>"] }
  );
  return cmd;
}

/** Attaches `list` and `revoke` subcommands onto `pair` (keeping `pair` itself option-free). */
export function addPairedAppsSubcommands(parent: Command, slot: ExitSlot) {
  addSub(parent, "list", slot, () =>
    refusingCommand(() => printJson(readPairedApps()))
  );
  addSub(
    parent,
    "revoke <client>",
    slot,
    (client: string, opts: { said: string }) =>
      refusingCommand(async () => {
        const wasPhone = isPairedPhoneClient(client);
        const revoked = revokePairedApp(client, opts.said, "terminal");
        if (wasPhone) {
          await clearRevokedPhonePush(
            revoked.removed,
            revoked.forgottenTokens,
            hasPairedPhone()
          );
        }
        return printJson({
          client: revoked.client,
          name: revoked.name,
          revoked: true,
        });
      }),
    { required: ["--said <words>", "--yes"] }
  );
  return parent;
}
