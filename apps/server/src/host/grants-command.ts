import { Command } from "commander";
import { changeAgentPostRepos, readAgentPostRepos } from "./agent-post-repos";
import {
  changeRegisteredAgent,
  RegisteredAgentChange,
} from "./change-registered-agent";
import {
  addSub,
  type ExitSlot,
  printJson,
  refusingCommand,
  runCommander,
} from "./cli-output";
import { readPairedApps, revokePairedApp } from "./oauth-store";
import { readRegisteredAgents } from "./registered-agents";

// His grants from a shell (`bun life agents`, `bun life pair list|revoke`, `bun life send-guard repos`),
// run on his words (`--said`), never by a desk agent (`OWNER_WRITES`).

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
      refusingCommand(() =>
        printJson(revokePairedApp(client, opts.said, "terminal"))
      ),
    { required: ["--said <words>", "--yes"] }
  );
  return parent;
}

/** Builds `bun life send-guard` (`repos [add|remove <owner/repo> --said … --yes]`). Zero options on parent commands. */
export function buildSendGuardCommand(slot: ExitSlot): Command {
  const cmd = new Command("send-guard");
  const repos = cmd.command("repos");
  addSub(
    repos,
    "list",
    slot,
    () => refusingCommand(() => printJson(readAgentPostRepos())),
    { cmd: { hidden: true, isDefault: true } }
  );
  for (const action of ["add", "remove"] as const) {
    addSub(
      repos,
      `${action} <repo>`,
      slot,
      (repo: string, opts: { said: string }) =>
        refusingCommand(() =>
          printJson(
            changeAgentPostRepos({ action, repo }, opts.said, "terminal")
          )
        ),
      { required: ["--said <words>", "--yes"] }
    );
  }
  return cmd;
}

export const agentsCommand = (args: string[]) =>
  runCommander(buildAgentsCommand, args);

export const pairedAppsCommand = (args: string[]) =>
  runCommander(
    (slot) => addPairedAppsSubcommands(new Command("pair"), slot),
    args
  );
