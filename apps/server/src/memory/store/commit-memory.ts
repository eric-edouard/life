import { join } from "node:path";

import { isThere } from "../../core/files";
import { DATA_GIT_FLAGS, dataGitEnvOf } from "../../core/git";
import { OWNER_DATA_DIR } from "../../core/paths";
import { exec, execOk } from "../../core/proc";

// A path-limited commit can include a tracked deletion without staging any siblings.
const trackedRemoval = async (
  cwd: string,
  env: Record<string, string | undefined>,
  removed?: string
): Promise<string[]> => {
  if (removed === undefined || isThere(join(cwd, removed))) {
    return [];
  }
  const tracked = await execOk(
    ["git", ...DATA_GIT_FLAGS, "ls-files", "--", removed],
    { cwd, env }
  );
  return tracked.trim() === removed ? [removed] : [];
};

/** Commits the given paths of the data repo (only those that exist), with a plain message. Nothing to commit is fine. */
export async function commitMemory(
  all: string[],
  message: string,
  dir = OWNER_DATA_DIR,
  removed?: string
) {
  // Its own repo's root, never a folder git would resolve to some repo above it (a test run's copy, a subfolder).
  if (!isThere(join(dir, ".git"))) {
    throw new Error(`${dir} is not a repo of its own: nothing is committed`);
  }
  const env = dataGitEnvOf();
  const options = { cwd: dir, env, timeout: 0 }; // Commits have no deadline.
  if ((await execOk(["git", ...DATA_GIT_FLAGS, "remote"], options)).trim()) {
    throw new Error(`${dir}'s repo has a remote: his data is never pushed`);
  }
  const paths = all.filter((p) => isThere(join(dir, p)));
  if (paths.length === 0) {
    return false;
  }
  await execOk(["git", ...DATA_GIT_FLAGS, "add", "--", ...paths], options);
  paths.push(...(await trackedRemoval(dir, env, removed)));
  const result = await exec(
    [
      "git",
      ...DATA_GIT_FLAGS,
      "diff",
      removed === undefined ? "--cached" : "HEAD",
      "--quiet",
      "--",
      ...paths,
    ],
    options
  );
  if (result.code === 0) {
    return false;
  }
  if (result.code !== 1 || Boolean(result.killed)) {
    throw new Error(`git diff failed: ${result.stderr.trim()}`);
  }
  await execOk(
    ["git", ...DATA_GIT_FLAGS, "commit", "-q", "-m", message, "--", ...paths],
    options
  );
  return true;
}
