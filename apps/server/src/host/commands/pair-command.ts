import { Command } from "commander";

import { ROLE_ASKERS } from "../../core/life-names";
import { pair } from "../connector/oauth-store";
import { mintPhonePairLink } from "../processes/phone-pair-link";
import type { ExitSlot } from "./cli-output";
import { addSub } from "./cli-output";
import { addPairedAppsSubcommands } from "./grants-command";

export function buildPairCommand(slot: ExitSlot): Command {
  const cmd = new Command("pair");
  addSub(
    cmd,
    "code [agent]",
    slot,
    async (
      agent: string | undefined,
      opts: { link?: boolean; satellite?: boolean }
    ) => {
      if (
        typeof agent === "string" &&
        agent.length > 0 &&
        ROLE_ASKERS.includes(agent)
      ) {
        process.stderr.write(
          `bun life pair [--link|--satellite] [<agent>]: ${ROLE_ASKERS.join(", ")} are roles, not agents\n`
        );
        return 2;
      }
      if (opts.link === true && opts.satellite === true) {
        process.stderr.write(
          "bun life pair: --link and --satellite are mutually exclusive\n"
        );
        return 2;
      }
      if (
        typeof agent === "string" &&
        agent.length > 0 &&
        (opts.link === true || opts.satellite === true)
      ) {
        process.stderr.write(
          `bun life pair: --link/--satellite cannot pair an agent (${agent})\n`
        );
        return 2;
      }
      if (opts.satellite === true) {
        process.stderr.write(
          "Printing satellite pairing secrets on the command line is disabled. Open Life's window -> Add a computer -> Copy a link.\n"
        );
        return 2;
      }
      if (opts.link !== true) {
        process.stdout.write(`${pair(agent)}\n`);
        return 0;
      }
      const minted = await mintPhonePairLink();
      if ("problem" in minted) {
        process.stderr.write(`${minted.problem}\n`);
        return 2;
      }
      process.stdout.write(`${minted.link}\n`);
      return 0;
    },
    {
      cmd: { hidden: true, isDefault: true },
      options: ["--link", "--satellite"],
    }
  );
  return addPairedAppsSubcommands(cmd, slot);
}
