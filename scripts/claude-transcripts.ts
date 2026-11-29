import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PROJECTS = join(homedir(), ".claude", "projects");
/** Claude names a project by its folder's path, each character not a letter or digit a `-`, cut past this many and hashed (the SDK's `sdk.mjs`). */
const NAMED_IN_FULL = 200;
/** The slug of a second Life's agents folder under `state`. */
const slugOf = (state: string) =>
  join(state, "desk/agents").replace(/[^A-Za-z0-9]/g, "-");

/** Whether an agent's folder under `state` (`desk/agents/agt_` and 12 hex) is named in full, so its transcripts can be found. */
export const isTranscriptFolderNamedInFull = (state: string) =>
  `${slugOf(state)}-agt-000000000000`.length <= NAMED_IN_FULL;

/** Removes the transcripts Claude kept of a second Life's agents (a demo's, a question case's), whose folders under `state` are gone with it. */
export function removeClaudeTranscriptsOf(state: string) {
  if (!existsSync(PROJECTS)) {
    return;
  }
  for (const dir of new Bun.Glob(`${slugOf(state)}-*`).scanSync({
    cwd: PROJECTS,
    onlyFiles: false,
  })) {
    rmSync(join(PROJECTS, dir), { force: true, recursive: true });
  }
}
