import { Command } from "commander";

import { clock } from "../../core/clock";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { hold } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { APP_FOLDERS, isAppState } from "../../core/platform";
import { SourceName } from "../../core/source-name";
import { healBridges } from "../bridges/bridges";
import type { PortalJoinChange } from "../bridges/portal-joins";
import { recordPortalJoinProof } from "../bridges/portal-joins";
import {
  account,
  chatSyncDepsNow,
  startChatSync,
} from "../messaging/chat-sync";
import { hostPlatform } from "../platform/host-platform";
import type { ExitSlot } from "./cli-output";
import { addSub } from "./cli-output";

/** On a Mac only Life.app restarts the bridges: it reads the gate in its own state, no other. */
const isAppliedByLife = (): boolean => hostPlatform.keepsVoice === "launchd";

/** Whether the gate this process would change is one no running Life reads: said, before any join or write. */
function isOtherLifesGate(): boolean {
  if (!isAppliedByLife() || IS_COMPILED_HELPER || isAppState(LIFE_STATE_DIR)) {
    return false;
  }
  process.stderr.write(
    `Nothing changed: Life never reads this checkout's state. Set LIFE_STATE_DIR="${APP_FOLDERS.state}".\n`
  );
  return true;
}

async function recordAndHeal(c: PortalJoinChange): Promise<number> {
  console.log(JSON.stringify(recordPortalJoinProof(c)));
  if (isAppliedByLife()) {
    process.stdout.write(
      "Recorded. Life gives it to the bridges within seconds while it is open.\n"
    );
  } else {
    await healBridges();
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
      if (isOtherLifesGate()) {
        return 1;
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
      if (isOtherLifesGate()) {
        return 1;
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
