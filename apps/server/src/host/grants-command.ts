import { parseArgs } from "node:util";
import { changeAgentPostRepos, readAgentPostRepos } from "./agent-post-repos";
import {
  changeRegisteredAgent,
  RegisteredAgentChange,
} from "./change-registered-agent";
import { printJson, refusingCommand } from "./cli-output";
import { readPairedApps, revokePairedApp } from "./oauth-store";
import { readRegisteredAgents } from "./registered-agents";

// His grants from a shell, run by his own sessions on his words (`--said`), never by a desk agent (`host/cli.ts` refuses
// each owner write and every pairing verb under `LIFE_DESK_AGENT`, and the send guard in an agent's shell: `OWNER_WRITES`): his registered agents
// (`bun life agents`), his paired apps (`bun life pair list|revoke`) and the repos his agents may post to
// (`bun life send-guard repos`). The same writers as the screen and Ask Life. The verb comes first, always: the
// refusals read it there.

/** `--said` and `--yes` after the verb's own words. */
const optionsOf = (args: string[]) =>
  parseArgs({
    allowPositionals: true,
    args,
    options: { said: { type: "string" }, yes: { type: "boolean" } },
  });

/** `bun life agents list | change '<json>' --said '…'` (`changeRegisteredAgent`, as his ask of the desk). */
export const agentsCommand = ([verb, ...rest]: string[]) =>
  refusingCommand(async () => {
    if (verb === "list") {
      return printJson(await readRegisteredAgents());
    }
    const { positionals, values } = optionsOf(rest);
    const [json] = positionals;
    if (!(verb === "change" && json && values.said)) {
      console.error("usage: bun life agents list | change '<json>' --said '…'");
      return 2;
    }
    const change = RegisteredAgentChange.parse({
      ...JSON.parse(json),
      said: values.said,
    });
    return printJson(
      await changeRegisteredAgent(change, undefined, undefined, {
        via: "session",
      })
    );
  });

/** `bun life pair list | revoke <client> --said '…' --yes` (`revokePairedApp`); `--yes` is his "Are you sure?". */
export const pairedAppsCommand = ([verb, ...rest]: string[]) =>
  refusingCommand(() => {
    if (verb === "list") {
      return printJson(readPairedApps());
    }
    const { positionals, values } = optionsOf(rest);
    const [client] = positionals;
    if (!(client && values.said && values.yes)) {
      console.error(
        "usage: bun life pair list | revoke <client> --said '…' --yes"
      );
      return 2;
    }
    return printJson(revokePairedApp(client, values.said, "terminal"));
  });

/** `bun life send-guard repos [add|remove <owner/repo> --said '…' --yes]` (`changeAgentPostRepos`); none: the list. */
export const sendGuardCommand = ([verb, action, ...rest]: string[]) =>
  refusingCommand(() => {
    if (verb === "repos" && action === undefined) {
      return printJson(readAgentPostRepos());
    }
    const { positionals, values } = optionsOf(rest);
    const [repo] = positionals;
    const isChange = action === "add" || action === "remove";
    if (!(verb === "repos" && isChange && repo && values.said && values.yes)) {
      console.error(
        "usage: bun life send-guard repos [add|remove <owner/repo> --said '…' --yes]"
      );
      return 2;
    }
    return printJson(
      changeAgentPostRepos({ action, repo }, values.said, "terminal")
    );
  });
