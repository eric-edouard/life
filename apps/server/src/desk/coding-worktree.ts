import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DESK_WORKTREES, LIFE_STATE_DIR, real } from "../core/paths";
import { pathInside } from "../core/platform";
import { git, gitOut } from "../core/proc";
import { settings } from "../core/settings";
import type { AgentRow } from "../host/desk-read";
import type { Runtime } from "./runtimes/contract";

// A matter's coding step (plan step 6, #2065): an agent on any runtime whose folder is one of his repos (a project's, or
// one he named, also after a move) works in its own git worktree of it, never his checkout. A Claude or Codex session
// begun in another folder is not resumed there: the wake starts fresh (`Runtime.readSessionFolder`). Made at its first session, kept after: its branch may hold work not pushed yet.
// ponytail: one worktree per agent (sessions are per agent), never removed; per matter if one agent's matters collide.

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

/**
 * Whether session `ref` of `runtime` ran in a folder other than `folder`, as its own file says (`readSessionFolder`):
 * resumed there it would work in the old folder or not be found, so the wake starts fresh. Unknown: not elsewhere.
 */
export function isSessionElsewhere(
  runtime: Pick<Runtime, "readSessionFolder">,
  ref: string,
  folder: string
) {
  const was = runtime.readSessionFolder?.(ref);
  return was !== undefined && real(was) !== real(folder);
}

/** The top of the git repo folder `folder` is in; none outside git. */
function repoOf(folder: string) {
  const top = git(folder, ["rev-parse", "--show-toplevel"]);
  return top.exitCode === 0 ? top.stdout.toString().trim() : undefined;
}

/**
 * The repo of agent `a`'s coding step in the T3 seat (`t3-thread.ts`), whatever its runtime: a coding agent's folder in
 * git (`isCodingAgent`); the caretaker's, his checkout of Life's code (`lifeRepo`, his own seat's). None: it has none.
 */
export const codingRepoOf = (
  a: Pick<AgentRow, "folder" | "role">,
  lifeRepo?: string
) => {
  if (a.role === "caretaker") {
    return lifeRepo ? repoOf(lifeRepo) : undefined;
  }
  return isCodingAgent(a) ? repoOf(a.folder) : undefined;
};

/**
 * Where a session of agent `a` runs: an agent with no standing role whose folder is in a git repo outside Life's own
 * folders and his agents repo runs in its own worktree (`<root>/<agent id>`, branch `life/<agent id>`, from `origin/HEAD`, else `HEAD`); any other,
 * in its folder. Throws when the worktree can't be made: never the checkout instead.
 */
export function codingFolderOf(
  a: Pick<AgentRow, "folder" | "id" | "role">,
  root = DESK_WORKTREES
) {
  const tree = join(root, a.id);
  if (!isCodingAgent(a)) {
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
