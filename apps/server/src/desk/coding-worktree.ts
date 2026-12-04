import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DESK_WORKTREES, LIFE_STATE_DIR } from "../core/paths";
import { pathInside } from "../core/platform";
import { git, gitOut } from "../core/proc";
import { settings } from "../core/settings";
import type { AgentRow } from "../host/desk-read";

// A matter's coding step (plan step 6, #2065): a pi agent whose folder is one of his repos (a project's, or one he named,
// also after a move) works in its own git worktree of it, never his checkout. Made at its first session, kept after: its branch may hold work not pushed yet.
// ponytail: one worktree per agent (sessions are per agent), never removed; per matter if one agent's matters collide.

/** The runtime whose project agents get a worktree: Claude and Codex find a session by its folder, so theirs stay put. */
const CODING_RUNTIME = "pi";

/** Whether agent `a` may hold a coding step: no standing role, its folder outside Life's own folders and his agents repo. */
const isCodingAgent = (a: Pick<AgentRow, "folder" | "role">) => {
  const agentsRepo = settings().desk?.agentsRepo;
  return !(
    a.role ||
    [LIFE_STATE_DIR, agentsRepo].some(
      (own) => own && pathInside(own, a.folder) !== null
    )
  );
};

/** The top of the git repo folder `folder` is in; none outside git. */
function repoOf(folder: string) {
  const top = git(folder, ["rev-parse", "--show-toplevel"]);
  return top.exitCode === 0 ? top.stdout.toString().trim() : undefined;
}

/** The repo of agent `a`'s coding step (`isCodingAgent`, its folder in git), whatever its runtime: the T3 seat's (`t3-thread.ts`). None: it has none. */
export const codingRepoOf = (a: Pick<AgentRow, "folder" | "role">) =>
  isCodingAgent(a) ? repoOf(a.folder) : undefined;

/**
 * Where a session of agent `a` runs: a pi agent with no standing role whose folder is in a git repo outside Life's own
 * folders and his agents repo runs in its own worktree (`<root>/<agent id>`, branch `life/<agent id>`, from `origin/HEAD`, else `HEAD`); any other,
 * in its folder. Throws when the worktree can't be made: never the checkout instead.
 */
export function codingFolderOf(
  a: Pick<AgentRow, "folder" | "id" | "role" | "runtime">,
  root = DESK_WORKTREES
) {
  const tree = join(root, a.id);
  if (a.runtime !== CODING_RUNTIME || !isCodingAgent(a)) {
    return a.folder;
  }
  if (existsSync(tree)) {
    return tree;
  }
  const repo = repoOf(a.folder);
  if (!repo) {
    return a.folder;
  }
  const branch = `life/${a.id}`;
  const hasBranch =
    git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])
      .exitCode === 0;
  const base =
    git(repo, ["rev-parse", "--verify", "--quiet", "origin/HEAD"]).exitCode ===
    0
      ? "origin/HEAD"
      : "HEAD";
  mkdirSync(root, { recursive: true });
  // A worktree folder deleted by hand leaves git's record of it: cleared first, so its branch can be checked out again.
  gitOut(repo, ["worktree", "prune"]);
  gitOut(
    repo,
    hasBranch
      ? ["worktree", "add", tree, branch]
      : ["worktree", "add", "-b", branch, tree, base]
  );
  return tree;
}
