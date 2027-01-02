import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { codeAt, dataGitEnvOf, gitOut, readBranch } from "./git";

test("a commit to the server's code is new code: the always-on services restart on it", () => {
  const repo = mkdtempSync(join(tmpdir(), "life-code-"));
  const git = (...args: string[]) =>
    gitOut(repo, [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.test",
      ...args,
    ]);
  git("init", "-q");
  for (const dir of ["apps/server/src", "prompts", "assets"]) {
    mkdirSync(join(repo, dir), { recursive: true });
    writeFileSync(join(repo, dir, "a.txt"), "1");
  }
  git("add", "-A");
  git("commit", "-qm", "one");
  const before = codeAt(repo);
  writeFileSync(join(repo, "apps/server/src/a.txt"), "2");
  git("commit", "-qam", "two");
  expect(codeAt(repo)).not.toBe(before);
});

test("a checkout's branch is read from its HEAD, a worktree's through the file naming its git folder; none elsewhere", () => {
  const root = mkdtempSync(join(tmpdir(), "life-branch-"));
  try {
    const clone = join(root, "clone");
    mkdirSync(join(clone, ".git"), { recursive: true });
    writeFileSync(
      join(clone, ".git", "HEAD"),
      "ref: refs/heads/fix-the-gate\n"
    );
    const worktree = join(root, "worktree");
    const gitDir = join(clone, ".git", "worktrees", "worktree");
    mkdirSync(gitDir, { recursive: true });
    mkdirSync(worktree);
    writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`);
    writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/made-up/branch\n");
    const detached = join(root, "detached");
    mkdirSync(join(detached, ".git"), { recursive: true });
    writeFileSync(join(detached, ".git", "HEAD"), `${"a1".repeat(20)}\n`);
    expect(
      [
        clone,
        worktree,
        detached,
        join(clone, "inside"),
        join(root, "none"),
      ].map(readBranch)
    ).toEqual(["fix-the-gate", "made-up/branch", null, null, null]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("dataGitEnvOf strips inherited repo and config overrides while preserving normal variables", () => {
  const env = dataGitEnvOf({
    GIT_ALTERNATE_OBJECT_DIRECTORIES: "/tmp/alt",
    GIT_COMMON_DIR: "/tmp/common",
    GIT_CONFIG: "/tmp/cfg",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "commit.gpgsign",
    GIT_CONFIG_PARAMETERS: "'commit.gpgsign=true'",
    GIT_CONFIG_VALUE_0: "true",
    GIT_DIR: "/tmp/decoy/.git",
    GIT_INDEX_FILE: "/tmp/decoy/index",
    GIT_OBJECT_DIRECTORY: "/tmp/obj",
    GIT_WORK_TREE: "/tmp/decoy",
    PATH: "/usr/bin:/bin",
  });
  expect(env.PATH).toBe("/usr/bin:/bin");
  expect(env.GIT_CONFIG_NOSYSTEM).toBe("1");
  expect(env.GIT_CONFIG_GLOBAL).toBe(
    process.platform === "win32" ? "NUL" : "/dev/null"
  );
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CONFIG",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_KEY_0",
    "GIT_CONFIG_VALUE_0",
  ]) {
    expect(env[key]).toBeUndefined();
  }
});
