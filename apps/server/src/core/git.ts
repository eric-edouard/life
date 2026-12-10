import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

// Git, run synchronously: one command, the code a checkout holds, the files it scans, a commit of named paths.

/** One git command in the repo at `path`, synchronously, `stdin` on its input. */
export const git = (path: string, args: string[], stdin?: string) =>
  Bun.spawnSync(["git", "-C", path, ...args], {
    stderr: "pipe",
    stdin: stdin === undefined ? undefined : Buffer.from(stdin),
    stdout: "pipe",
    windowsHide: true,
  });

/**
 * The checkout's files under `dirs` ending in one of `ends`, tracked or new (not ignored, not deleted), named with `/`:
 * what the whole-code tests scan, without walking the folders themselves. Regular files only: a FIFO or socket another
 * process leaves there would block its reader forever.
 */
export const repoFiles = (root: string, dirs: string[], ends: string[]) =>
  gitOut(root, [
    "ls-files",
    // NUL-separated: git would quote a name with non-ASCII letters, and the scan would silently skip it.
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    ...dirs,
  ])
    .split("\0")
    .filter(
      (f) =>
        ends.some((e) => f.endsWith(e)) &&
        statSync(join(root, f), { throwIfNoEntry: false })?.isFile()
    );

/** `git` that throws on a failure; its output, trimmed. */
export function gitOut(path: string, args: string[]) {
  const r = git(path, args);
  if (r.exitCode !== 0) {
    // Named by its command, past any global option.
    const command = args.find((x) => !x.startsWith("-"));
    throw new Error(`git ${command}: ${r.stderr.toString().trim()}`);
  }
  return r.stdout.toString().trim();
}

/**
 * Commits `paths` (relative to the repo at `repo`, each taken literally, never as a pattern) alone, when any changed:
 * their new, changed and deleted files (a tracked folder gone whole included, staged by `git rm` or not), and nothing
 * else staged there.
 */
export function commitPaths(repo: string, paths: string[], message: string) {
  const literal = (args: string[]) =>
    gitOut(repo, ["--literal-pathspecs", ...args]);
  const isKnown = (p: string) =>
    existsSync(join(repo, p)) || literal(["ls-files", "--", p]) !== "";
  // In the last commit only: removed from the disk and the index already (`git rm`); none before a first commit.
  const isInHead = (p: string) =>
    git(repo, [
      "--literal-pathspecs",
      "ls-tree",
      "--name-only",
      "HEAD",
      "--",
      p,
    ])
      .stdout.toString()
      .trim() !== "";
  const added = paths.filter(isKnown);
  const kept = paths.filter((p) => added.includes(p) || isInHead(p));
  if (kept.length === 0) {
    return;
  }
  if (added.length > 0) {
    literal(["add", "-A", "--", ...added]);
  }
  if (literal(["status", "--porcelain", "--", ...kept])) {
    literal(["commit", "-m", message, "--", ...kept]);
  }
}

/** The code the checkout at `root` holds (its committed apps/server/src/, prompts/ and assets/, the pages it serves): an always-on service exits when it changes, and launchd starts the new code. */
export const codeAt = (root: string) =>
  git(root, [
    "rev-parse",
    "HEAD:apps/server/src",
    "HEAD:prompts",
    "HEAD:assets",
  ]).stdout.toString();
