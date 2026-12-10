import { existsSync } from "node:fs";
import { join } from "node:path";
import { OWNER_DATA_DIR } from "../../core/paths";
import { exec, execOk } from "../../core/proc";

/** Commits the given paths of the data repo (only those that exist), with a plain message. Nothing to commit is fine. */
export async function commitMemory(
  all: string[],
  message: string,
  dir = OWNER_DATA_DIR
) {
  // Its own repo's root, never a folder git would resolve to some repo above it (a test run's copy, a subfolder).
  if (!existsSync(join(dir, ".git"))) {
    throw new Error(`${dir} is not a repo of its own: nothing is committed`);
  }
  const options = { cwd: dir, timeout: 0 }; // Commits have no deadline.
  if ((await execOk(["git", "remote"], options)).trim()) {
    throw new Error(`${dir}'s repo has a remote: his data is never pushed`);
  }
  const paths = all.filter((p) => existsSync(join(dir, p)));
  if (paths.length === 0) {
    return false;
  }
  await execOk(["git", "add", "--", ...paths], options);
  const result = await exec(
    ["git", "diff", "--cached", "--quiet", "--", ...paths],
    options
  );
  if (result.code === 0) {
    return false;
  }
  if (result.code !== 1 || result.killed) {
    throw new Error(`git diff failed: ${result.stderr.trim()}`);
  }
  await execOk(["git", "commit", "-q", "-m", message, "--", ...paths], options);
  return true;
}
