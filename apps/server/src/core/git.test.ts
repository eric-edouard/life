import { expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { codeAt, commitPaths, dataGitEnvOf, gitOut, readBranch } from "./git";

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

test("commitPaths takes each path literally, commits a tracked folder gone whole (removed by hand or by git rm), and leaves what else was staged", () => {
  const repo = mkdtempSync(join(tmpdir(), "life-commit-"));
  gitOut(repo, ["init", "-q"]);
  gitOut(repo, ["config", "user.email", "test@example.test"]);
  gitOut(repo, ["config", "user.name", "Test"]);
  for (const [path, text] of [
    ["project-test-*/AGENTS.md", "Test rules"],
    ["project-test-x/AGENTS.md", "Other rules"],
    ["assignments/asg_test/NOTES.md", "Test notes"],
    ["staged.md", "Test: his"],
    ["assignments/asg_gone/NOTES.md", "Test notes, removed"],
  ] as const) {
    mkdirSync(join(repo, path, ".."), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  gitOut(repo, ["add", "-A"]);
  gitOut(repo, ["commit", "-qm", "start"]);
  writeFileSync(join(repo, "project-test-*/AGENTS.md"), "Test rules, new");
  writeFileSync(join(repo, "project-test-x/AGENTS.md"), "Other rules, new");
  rmSync(join(repo, "assignments/asg_test"), { force: true, recursive: true });
  writeFileSync(join(repo, "staged.md"), "Test: his, staged");
  gitOut(repo, ["add", "staged.md"]);
  // Already removed from the disk and the index: only the last commit has it.
  gitOut(repo, ["rm", "-rq", "assignments/asg_gone"]);
  commitPaths(
    repo,
    [
      "project-test-*",
      "assignments/asg_test",
      "assignments/asg_gone",
      "assignments/asg_none",
    ],
    "test"
  );
  expect(
    gitOut(repo, ["show", "--name-status", "--format="]).split("\n").toSorted()
  ).toEqual([
    "D\tassignments/asg_gone/NOTES.md",
    "D\tassignments/asg_test/NOTES.md",
    "M\tproject-test-*/AGENTS.md",
  ]);
  // His staged file stays staged; the other folder, which the pattern would have matched, stays unstaged.
  expect(gitOut(repo, ["diff", "--cached", "--name-only"])).toBe("staged.md");
  expect(gitOut(repo, ["diff", "--name-only"])).toBe(
    "project-test-x/AGENTS.md"
  );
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

test("commitPaths succeeds under hostile global config, failing hooks, and GIT_DIR/GIT_CONFIG_COUNT overrides", () => {
  const root = mkdtempSync(join(tmpdir(), "life-hostile-git-"));
  const saved: Record<string, string | undefined> = {};
  const setEnv = (overrides: Record<string, string>) => {
    for (const [key, value] of Object.entries(overrides)) {
      if (!(key in saved)) {
        saved[key] = process.env[key];
      }
      process.env[key] = value;
    }
  };
  try {
    const repo = join(root, "data");
    const decoy = join(root, "decoy");
    const hooks = join(root, "hooks");
    mkdirSync(repo, { recursive: true });
    mkdirSync(decoy, { recursive: true });
    mkdirSync(hooks, { recursive: true });
    const hookFile = join(hooks, "pre-commit");
    writeFileSync(hookFile, "#!/bin/sh\necho 'hostile hook ran' >&2\nexit 1\n");
    chmodSync(hookFile, 0o755);
    const hostileConfig = join(root, ".gitconfig");
    writeFileSync(
      hostileConfig,
      `[commit]\n\tgpgSign = true\n[gpg]\n\tformat = ssh\n[user]\n\tsigningKey = /nonexistent/key\n[core]\n\thooksPath = ${hooks}\n`
    );

    // Initialize both repos cleanly first.
    for (const dir of [repo, decoy]) {
      gitOut(dir, ["init", "-q"]);
      gitOut(dir, ["config", "user.email", "life@localhost"]);
      gitOut(dir, ["config", "user.name", "Life"]);
      writeFileSync(join(dir, "seed.txt"), "seed");
      gitOut(dir, ["add", "-A"]);
      gitOut(dir, ["commit", "-qm", "seed"]);
    }
    const decoyBefore = gitOut(decoy, ["rev-parse", "HEAD"]);
    // Remove local identity on `repo` to prove commitPaths still succeeds without global ~/.gitconfig identity.
    gitOut(repo, ["config", "--local", "--unset", "user.name"]);
    gitOut(repo, ["config", "--local", "--unset", "user.email"]);

    writeFileSync(join(repo, "note.md"), "updated");
    setEnv({
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_GLOBAL: hostileConfig,
      GIT_CONFIG_KEY_0: "commit.gpgsign",
      GIT_CONFIG_KEY_1: "core.hooksPath",
      GIT_CONFIG_VALUE_0: "true",
      GIT_CONFIG_VALUE_1: hooks,
      GIT_DIR: join(decoy, ".git"),
      GIT_INDEX_FILE: join(decoy, ".git", "index"),
      GIT_WORK_TREE: decoy,
    });

    commitPaths(repo, ["note.md"], "hermetic commit");

    // Restore before reading back with ordinary gitOut.
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        Reflect.deleteProperty(process.env, key);
      } else {
        process.env[key] = value;
      }
    }
    expect(gitOut(repo, ["log", "-1", "--format=%s"])).toBe("hermetic commit");
    expect(gitOut(decoy, ["rev-parse", "HEAD"])).toBe(decoyBefore);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        Reflect.deleteProperty(process.env, key);
      } else {
        process.env[key] = value;
      }
    }
    rmSync(root, { force: true, recursive: true });
  }
});
