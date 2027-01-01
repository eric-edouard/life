import { dirname, join } from "node:path";
import { parseEnv } from "node:util";

import { gitOut } from "@life/server/src/core/git";

import { checkLaunchByCommand, compileCommandOf } from "./phone-ci-archive";

// TestFlight's launch gate and chat speed check, away from this Mac when the owner's compile command is set: simulators
// on the signing account can be too slow to measure the chat (docs/releasing.md, "Chat speed").

const COMMAND = "LIFE_PHONE_COMPILE";

/** Nothing but `commit` is in `source`, so a verdict on the commit is one on this tree. */
const isCleanCommit = (source: string, commit: string): boolean =>
  gitOut(source, ["rev-parse", "HEAD"]) === commit &&
  gitOut(source, ["status", "--porcelain"]) === "";

/**
 * The environment's, where empty turns it off, else the main checkout's `.env`: the promoter's checkout and worktrees
 * have none.
 */
const readCompileCommand = async (
  source: string,
  env: Record<string, string | undefined> = Bun.env
): Promise<string | undefined> => {
  const given = env[COMMAND];
  if (given !== undefined) {
    return compileCommandOf(true, given);
  }
  const common = gitOut(source, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const dotenv = Bun.file(join(dirname(common), ".env"));
  return (await dotenv.exists())
    ? compileCommandOf(true, parseEnv(await dotenv.text())[COMMAND])
    : undefined;
};

/** True when the command passed `commit`. False when the gate is this Mac's to run. Throws when the command did not pass it. */
const checkLaunchAway = async (
  source: string,
  commit: string,
  env?: Record<string, string | undefined>
): Promise<boolean> => {
  const command = await readCompileCommand(source, env);
  if (command === undefined || !isCleanCommit(source, commit)) {
    return false;
  }
  await checkLaunchByCommand(command, commit);
  return true;
};

export { checkLaunchAway, isCleanCommit, readCompileCommand };
