import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";

const SCRIPT = join(import.meta.dir, "../../tools/mini.sh");

test("mini-snapshot: the build Mac gets uncommitted and untracked files, never ignored ones", () => {
  using dir = testWorkspace();
  // A hook's GIT_* would point these commands at the real repository.
  const hooked = new Set(["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]);
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !hooked.has(key))
    ),
    MINI_DELEGATED: "1",
  };
  const run = (...command: string[]): string => {
    const result = Bun.spawnSync(command, { cwd: dir.path, env });
    expect(result.exitCode).toBe(0);
    return result.stdout.toString().trim();
  };
  run("git", "init", "-q");
  run("git", "config", "user.email", "test@example.com");
  run("git", "config", "user.name", "Test");
  writeFileSync(join(dir.path, ".gitignore"), ".env\n");
  writeFileSync(join(dir.path, "kept"), "old");
  run("git", "add", "-A");
  run("git", "commit", "-qm", "base");
  writeFileSync(join(dir.path, "kept"), "new");
  writeFileSync(join(dir.path, "untracked"), "x");
  writeFileSync(join(dir.path, ".env"), "SECRET=1");
  run("git", "add", "-f", ".env");
  const commit = run("bash", SCRIPT, "snapshot");
  expect(run("git", "ls-tree", "--name-only", commit).split("\n")).toEqual([
    ".gitignore",
    "kept",
    "untracked",
  ]);
  expect(run("git", "show", `${commit}:kept`)).toBe("new");
});
