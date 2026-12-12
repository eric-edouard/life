import type { Settings } from "../../core/settings";
import { setSettings, settings } from "../../core/settings";
import type { OwnerChangeFrom } from "../../records/owner-change";
import { recordOwnerChange } from "../settings/owner-changes";

// The repos his agents may post to (`desk.agentPostRepos`), part of the send guard (`agent-service/runtimes/send-guard.ts`), so
// never a setting of the gate: changed only here, from the terminal (`bun life send-guard repos`), never
// by Ask Life or an agent (`OWNER_WRITES` refuses the command under the agent service and in an agent's shell).

/** A repo as GitHub names it: `owner/name`. */
const REPO = /^[\w.-]+\/[\w.-]+$/;

/** The repos his agents may post to now. */
export const readAgentPostRepos = (current: Settings = settings()) =>
  current.desk?.agentPostRepos ?? [];

/**
 * His change to the repos his agents may post to: `repo` added or removed (GitHub's names match whatever their case),
 * one owner change. Refused, changing nothing, for a name that is not `owner/name`, or an add while the agent service is off
 * (the list lives in the agent service's part of settings.json). Returns the list as it now stands.
 */
export function changeAgentPostRepos(
  change: { action: "add" | "remove"; repo: string },
  allowedBy: string,
  from: OwnerChangeFrom
) {
  const { action, repo } = change;
  if (!REPO.test(repo)) {
    throw new Error(
      `Not done: \`${repo}\` is not a repo; name it \`owner/name\`.`
    );
  }
  // Worked out under the settings' lock, from the file as it stands then.
  let before: string[] = [];
  let after: string[] = [];
  setSettings(({ desk: agentService }) => {
    if (!agentService) {
      throw new Error("Not done: his agents are off (`desk`).");
    }
    const { agentPostRepos: was = [], ...rest } = agentService;
    before = was;
    const others = was.filter((r) => r.toLowerCase() !== repo.toLowerCase());
    after = action === "add" ? [...others, repo] : others;
    return {
      desk: after.length > 0 ? { ...rest, agentPostRepos: after } : rest,
    };
  });
  recordOwnerChange({
    act: "agent-post-repos",
    allowedBy,
    from,
    ref: "desk.agentPostRepos",
    what: `${action === "add" ? "added" : "removed"} ${repo}: ${after.join(", ") || "none"} (was ${before.join(", ") || "none"})`,
  });
  return after;
}
