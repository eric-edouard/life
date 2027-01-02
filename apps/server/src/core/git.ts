import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { WINDOWS } from "./platform";

// Git, run synchronously: one command, the code a checkout holds, the files it scans, a commit of named paths.

const NULL_DEVICE = WINDOWS ? "NUL" : "/dev/null";
const STRIPPED_DATA_GIT_ENV: Readonly<Record<string, true>> = {
  GIT_ALTERNATE_OBJECT_DIRECTORIES: true,
  GIT_COMMON_DIR: true,
  GIT_CONFIG: true,
  GIT_CONFIG_COUNT: true,
  GIT_CONFIG_PARAMETERS: true,
  GIT_DIR: true,
  GIT_INDEX_FILE: true,
  GIT_OBJECT_DIRECTORY: true,
  GIT_WORK_TREE: true,
};
const isStrippedDataGitKey = (key: string): boolean => {
  const upper = key.toUpperCase();
  return (
    Object.hasOwn(STRIPPED_DATA_GIT_ENV, upper) ||
    upper.startsWith("GIT_CONFIG_KEY_") ||
    upper.startsWith("GIT_CONFIG_VALUE_")
  );
};

/** Flags that isolate Life's own data-repo git commands from user hooks and personal commit/tag signing. */
export const DATA_GIT_FLAGS: readonly string[] = [
  "-c",
  `core.hooksPath=${NULL_DEVICE}`,
  "-c",
  "commit.gpgsign=false",
  "-c",
  "tag.gpgsign=false",
];

/**
 * Environment for Life's own data-repo git commands: strips inherited repo/config overrides (`GIT_DIR`,
 * `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_CONFIG*`, …) and disables system/global git config so personal signing or
 * repository env vars never hijack or break data-repo operations.
 */
export function dataGitEnvOf(
  base: NodeJS.ProcessEnv = process.env
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(base)) {
    if (!isStrippedDataGitKey(key)) {
      env[key] = value;
    }
  }
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = NULL_DEVICE;
  return env;
}

/** One git command in the repo at `path`, synchronously, `stdin` on its input. */
export const git = (
  path: string,
  args: string[],
  stdin?: string,
  env?: Record<string, string>
) =>
  Bun.spawnSync(["git", "-C", path, ...args], {
    env: { ...process.env, ...env },
    stderr: "pipe",
    stdin: stdin === undefined ? undefined : Buffer.from(stdin),
    stdout: "pipe",
    windowsHide: true,
  });

/** Hermetic synchronous git command for Life's own data repository (never used for user/dev checkouts). */
export const dataGit = (path: string, args: string[], stdin?: string) =>
  Bun.spawnSync(["git", "-C", path, ...DATA_GIT_FLAGS, ...args], {
    env: dataGitEnvOf(),
    stderr: "pipe",
    stdin: stdin === undefined ? undefined : Buffer.from(stdin),
    stdout: "pipe",
    windowsHide: true,
  });

/** Hermetic `dataGit` that throws on failure; its output, trimmed. */
export function dataGitOut(path: string, args: string[]) {
  const r = dataGit(path, args);
  if (r.exitCode !== 0) {
    const command = args.find((x) => !x.startsWith("-"));
    throw new Error(`git ${command}: ${r.stderr.toString().trim()}`);
  }
  return r.stdout.toString().trim();
}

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
        statSync(join(root, f), { throwIfNoEntry: false })?.isFile() === true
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
    dataGitOut(repo, ["--literal-pathspecs", ...args]);
  const isKnown = (p: string) =>
    existsSync(join(repo, p)) || literal(["ls-files", "--", p]) !== "";
  // In the last commit only: removed from the disk and the index already (`git rm`); none before a first commit.
  const isInHead = (p: string) =>
    dataGit(repo, [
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
    const identity =
      dataGit(repo, ["config", "--local", "user.name"]).exitCode === 0 &&
      dataGit(repo, ["config", "--local", "user.email"]).exitCode === 0
        ? []
        : ["-c", "user.name=Life", "-c", "user.email=life@localhost"];
    literal([...identity, "commit", "-m", message, "--", ...kept]);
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

/**
 * The branch checked out at `folder` (a clone or a worktree: its `.git` folder, or the file naming it), read from its
 * HEAD without running git; null when `folder` is no checkout's root or its HEAD is detached.
 */
export function readBranch(folder: string): string | null {
  try {
    const dotGit = join(folder, ".git");
    const gitDir = statSync(dotGit).isDirectory()
      ? dotGit
      : resolve(
          folder,
          readFileSync(dotGit, "utf8")
            .replace(/^gitdir:\s*/u, "")
            .trim()
        );
    const head = readFileSync(join(gitDir, "HEAD"), "utf8");
    return /^ref: refs\/heads\/(.+)$/mu.exec(head)?.[1]?.trim() ?? null;
  } catch {
    return null;
  }
}
