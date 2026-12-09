import { parseArgs } from "node:util";
import { changeAgentPostRepos, readAgentPostRepos } from "./agent-post-repos";
import {
  changeRegisteredAgent,
  RegisteredAgentChange,
} from "./change-registered-agent";
import { readPairedApps, revokePairedApp } from "./http/oauth";
import { readRegisteredAgents } from "./registered-agents";

// His grants from a shell, run by his own sessions on his words (`--said`), never by a desk agent (`host/cli.ts` refuses
// each write under `LIFE_DESK_AGENT`, and the send guard in an agent's shell: `OWNER_WRITES`): his registered agents
// (`bun life agents`), his paired apps (`bun life pair list|revoke`) and the repos his agents may post to
// (`bun life send-guard repos`). The same writers as the screen and Ask Life. The verb comes first, always: the
// refusals read it there.

const print = (v: unknown) => {
  console.log(JSON.stringify(v, null, 2));
  return 0;
};

/** `--said` and `--yes` after the verb's own words. */
const optionsOf = (args: string[]) =>
  parseArgs({
    allowPositionals: true,
    args,
    options: { said: { type: "string" }, yes: { type: "boolean" } },
  });

/** Runs `run`; a refusal prints its reason. */
async function refusing(run: () => number | Promise<number>) {
  try {
    return await run();
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}

/** `bun life agents list | change '<json>' --said '…'` (`changeRegisteredAgent`, as his ask of the desk). */
export const agentsCommand = ([verb, ...rest]: string[]) =>
  refusing(async () => {
    if (verb === "list") {
      return print(await readRegisteredAgents());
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
    return print(await changeRegisteredAgent(change));
  });

/** `bun life pair list | revoke <client> --said '…' --yes` (`revokePairedApp`); `--yes` is his "Are you sure?". */
export const pairedAppsCommand = ([verb, ...rest]: string[]) =>
  refusing(() => {
    if (verb === "list") {
      return print(readPairedApps());
    }
    const { positionals, values } = optionsOf(rest);
    const [client] = positionals;
    if (!(client && values.said && values.yes)) {
      console.error(
        "usage: bun life pair list | revoke <client> --said '…' --yes"
      );
      return 2;
    }
    return print(revokePairedApp(client, values.said, "terminal"));
  });

/** `bun life send-guard repos [add|remove <owner/repo> --said '…' --yes]` (`changeAgentPostRepos`); none: the list. */
export const sendGuardCommand = ([verb, action, ...rest]: string[]) =>
  refusing(() => {
    if (verb === "repos" && action === undefined) {
      return print(readAgentPostRepos());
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
    return print(
      changeAgentPostRepos({ action, repo }, values.said, "terminal")
    );
  });
