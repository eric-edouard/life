import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { AgentRow } from "../../agent-service-reads/agent-service-read";
import { git, gitOut } from "../../core/git";
import { pathInside } from "../../core/path-inside";
import {
  AGENT_SERVICE_WORKTREES,
  LIFE_STATE_DIR,
  real,
} from "../../core/paths";
import { expand, settings } from "../../core/settings";
import type { Truth } from "../../memory/identity/read-truth";
import { loadTruth } from "../../memory/identity/read-truth";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import type { Runtime } from "../runtimes/contract";

// A matter's coding step (plan step 6, #2065): an agent on any runtime whose folder is one of his repos (a project's, or
// one he named, also after a move) works in its own git worktree of it, never his checkout. A Claude or Codex session
// begun in another folder is not resumed there: the wake starts fresh (`Runtime.readSessionFolder`). Made at its first session, kept after: its branch may hold work not pushed yet.
// ponytail: one worktree per agent (sessions are per agent), never removed; per matter if one agent's matters collide.

/**
 * The repos under his folder (`reposFolder`), read-only: each a folder with a `.git`, its own name the key, worktrees
 * folded into their main repo by the common git dir.
 */
function listRepos(): { key: string; path: string }[] {
  const folder = settings().reposFolder;
  const root = folder && expand(folder);
  if (!(root && existsSync(root))) {
    return [];
  }
  const repos = new Map<string, { key: string; path: string }>();
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const dir = join(root, entry.name);
    const dot = statSync(join(dir, ".git"), { throwIfNoEntry: false });
    const common = dot?.isDirectory()
      ? join(dir, ".git")
      : git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
          .stdout.toString()
          .trim();
    if (dot && common) {
      const path = basename(common) === ".git" ? dirname(common) : common;
      repos.set(basename(path), { key: basename(path), path });
    }
  }
  return [...repos.values()];
}

/**
 * Where a project's code is on the Mac (a coding step's worktree starts from it): the first of its repos cloned there,
 * from his directory's `repos:` only (never Life's guessed repos: an agent runs where he said the project lives), by its
 * key as the repo list reads it (`owner/name` is on GitHub only); none when none is cloned.
 */
function readRepoFolder(project: Pick<Truth["projects"][number], "repos">) {
  const here = new Map(listRepos().map((r) => [r.key, r.path]));
  return project.repos.map((repo) => here.get(repo)).find(Boolean);
}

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

/** The repo of agent `a`'s coding step (`isCodingAgent`, its folder in git), whatever its runtime: the T3 seat's (`t3-thread.ts`). None: it has none. */
export const codingRepoOf = (a: Pick<AgentRow, "folder" | "role">) =>
  isCodingAgent(a) ? repoOf(a.folder) : undefined;

/** Local repo path for matter `matterId`, if one of its projects in `truth/` names a repo cloned on this Mac. */
export async function readMatterCodingRepo(
  matterId: string | null | undefined
): Promise<string | undefined> {
  if (!matterId) {
    return undefined;
  }
  const m = readMatterById(readMergedInto()(matterId));
  if (!m || m.projects.length === 0) {
    return undefined;
  }
  const { projects } = await loadTruth();
  for (const id of m.projects) {
    const p = projects.find((x) => x.id === id);
    const folder = p ? readRepoFolder(p) : undefined;
    if (folder) {
      return folder;
    }
  }
  return undefined;
}

/**
 * Where a session of agent `a` runs: for a coding step on a matter whose project has a local repo (`work.repoPath`),
 * its own per-matter git worktree (`<root>/<matterId>`, branch `life/<matterId>`); else, for an agent with no standing
 * role whose folder is in a git repo outside Life's own folders and his agents repo, its own worktree (`<root>/<agent id>`,
 * branch `life/<agent id>`); any other, in its folder. Throws when the worktree can't be made: never the checkout instead.
 */
export function codingFolderOf(
  a: Pick<AgentRow, "folder" | "id" | "role">,
  root = AGENT_SERVICE_WORKTREES,
  work?: { matterId?: string | null; repoPath?: string }
) {
  const isMatterCoding = Boolean(work?.repoPath && !a.role);
  if (!(isMatterCoding || isCodingAgent(a))) {
    return a.folder;
  }
  const key = isMatterCoding && work?.matterId ? work.matterId : a.id;
  const tree = join(root, key);
  if (existsSync(tree)) {
    return tree;
  }
  const repo = repoOf(isMatterCoding ? (work?.repoPath as string) : a.folder);
  if (!repo) {
    return a.folder;
  }
  const branch = `life/${key}`;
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
