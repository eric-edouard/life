import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PROJECTS = join(homedir(), ".claude", "projects");

/**
 * Removes the transcripts Claude kept of a second Life's agents (a demo's, a question case's), whose folders under
 * `state` are gone with it: Claude names a project by its folder's path, each character not a letter or digit a `-`.
 */
export function removeClaudeTranscriptsOf(state: string) {
  if (!existsSync(PROJECTS)) {
    return;
  }
  const slug = join(state, "desk/agents").replace(/[^A-Za-z0-9]/g, "-");
  for (const dir of new Bun.Glob(`${slug}-*`).scanSync({
    cwd: PROJECTS,
    onlyFiles: false,
  })) {
    rmSync(join(PROJECTS, dir), { force: true, recursive: true });
  }
}
