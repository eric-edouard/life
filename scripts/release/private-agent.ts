// Starts one agent through the owner's private launcher (LIFE_PROMOTION_AGENT, set by tools/promote.sh), which picks its
// model for the role and lives outside this repository.
import { MIN } from "@life/server/src/core/clock";

import { execSyncResult } from "../shared/script-cli";

const LAUNCH_LIMIT: number = 5 * MIN;

/** The launcher was cut off: its agent may be running, so nobody may start another. */
class UnsureLaunch extends Error {}

const launcherCommandOf = (): string =>
  (Bun.env.LIFE_PROMOTION_AGENT ?? "").trim();

/** The started thread. Throws when no launcher is configured or it fails, `UnsureLaunch` when it never answered. */
const launchPrivateAgent = (
  agent: {
    brief: string;
    cwd: string;
    role: "changelog" | "coordinate";
    title: string;
  },
  timeout: number = LAUNCH_LIMIT
): string => {
  const command = launcherCommandOf();
  if (command === "") {
    throw new Error("No agent launcher configured");
  }
  const outcome = execSyncResult(
    ["sh", "-c", `${command} "$@"`, "release-agent", agent.title, agent.role],
    { cwd: agent.cwd, stdin: agent.brief, timeout }
  );
  if (outcome.killed !== undefined) {
    throw new UnsureLaunch("Agent launcher never answered");
  }
  if (outcome.code !== 0) {
    const reason = outcome.stderr.trim() || `exit ${outcome.code}`;
    throw new Error(`Agent launcher failed: ${reason}`);
  }
  const thread = outcome.stdout.trim();
  return thread === "" ? "started" : thread;
};

export { launcherCommandOf, launchPrivateAgent, UnsureLaunch };
