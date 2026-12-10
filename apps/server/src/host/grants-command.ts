import { Command } from "commander";
import { changeAgentPostRepos, readAgentPostRepos } from "./agent-post-repos";
import {
  changeRegisteredAgent,
  RegisteredAgentChange,
} from "./change-registered-agent";
import {
  type ExitSlot,
  printJson,
  refusingCommand,
  runCommander,
  setExit,
} from "./cli-output";
import { readPairedApps, revokePairedApp } from "./oauth-store";
import { readRegisteredAgents } from "./registered-agents";

// His grants from a shell, run by his own sessions on his words (`--said`), never by a desk agent (`host/cli.ts` refuses
// each write under `LIFE_DESK_AGENT`, and the send guard in an agent's shell: `OWNER_WRITES`): his registered agents
// (`bun life agents`), his paired apps (`bun life pair list|revoke`) and the repos his agents may post to
// (`bun life send-guard repos`). The same writers as the screen and Ask Life.

/** Builds `bun life agents` (`list` | `change`). Zero options on `agents` itself. */
export function buildAgentsCommand(slot: ExitSlot): Command {
  const cmd = new Command("agents").description("His registered agents");
  cmd
    .command("list")
    .description("List registered agents")
    .action(
      setExit(slot, () =>
        refusingCommand(async () => printJson(await readRegisteredAgents()))
      )
    );
  cmd
    .command("change")
    .description("Change a registered agent on his words")
    .argument("<json>", "RegisteredAgentChange JSON")
    .requiredOption("--said <words>", "his words")
    .action(
      setExit(slot, (json: string, opts: { said: string }) =>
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
        })
      )
    );
  return cmd;
}

/** Attaches `list` and `revoke` subcommands onto `pair` (keeping `pair` itself option-free). */
export function addPairedAppsSubcommands(parent: Command, slot: ExitSlot) {
  parent
    .command("list")
    .description("List paired apps")
    .action(
      setExit(slot, () => refusingCommand(() => printJson(readPairedApps())))
    );
  parent
    .command("revoke")
    .description("Revoke a paired app on his words")
    .argument("<client>", "paired app client id")
    .requiredOption("--said <words>", "his words")
    .requiredOption("--yes", 'confirm "Are you sure?"')
    .action(
      setExit(slot, (client: string, opts: { said: string }) =>
        refusingCommand(() =>
          printJson(revokePairedApp(client, opts.said, "terminal"))
        )
      )
    );
  return parent;
}

/** Builds `bun life send-guard` (`repos [add|remove <owner/repo> --said … --yes]`). Zero options on parent commands. */
export function buildSendGuardCommand(slot: ExitSlot): Command {
  const cmd = new Command("send-guard").description(
    "Repos his agents may post to"
  );
  const repos = cmd
    .command("repos")
    .description("List or edit allowed agent post repos");
  repos
    .command("list", { hidden: true, isDefault: true })
    .description("List allowed agent post repos")
    .action(
      setExit(slot, () =>
        refusingCommand(() => printJson(readAgentPostRepos()))
      )
    );
  for (const action of ["add", "remove"] as const) {
    repos
      .command(action)
      .description(`${action} a repo in the agent post list`)
      .argument("<repo>", "owner/repo")
      .requiredOption("--said <words>", "his words")
      .requiredOption("--yes", 'confirm "Are you sure?"')
      .action(
        setExit(slot, (repo: string, opts: { said: string }) =>
          refusingCommand(() =>
            printJson(
              changeAgentPostRepos({ action, repo }, opts.said, "terminal")
            )
          )
        )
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
