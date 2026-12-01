import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  realpathSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { gitOut } from "@life/server/src/core/proc";
import { testWorkspace } from "./test-workspace";

test("the sweep removes only an abandoned detached bench fixture", () => {
  using workspace = testWorkspace();
  const temp = realpathSync(workspace.path);
  const repo = join(temp, "repo");
  gitOut(temp, ["init", "-q", repo]);
  gitOut(repo, ["config", "user.name", "Test"]);
  gitOut(repo, ["config", "user.email", "test@example.test"]);
  gitOut(repo, ["config", "status.showUntrackedFiles", "no"]);
  writeFileSync(join(repo, ".gitignore"), ".env\nnode_modules\n");
  gitOut(repo, ["add", "."]);
  gitOut(repo, ["commit", "-qm", "fixture"]);
  const tree = (name: string, ...flags: string[]) => {
    const path = join(temp, name, "code");
    gitOut(repo, ["worktree", "add", "-q", ...flags, path]);
    utimesSync(join(path, ".git"), 1, 1);
    return path;
  };
  const detached = (id: string) => tree(`life-checkout-${id}`, "--detach");
  const stale = detached("stale1");
  mkdirSync(join(stale, "node_modules"));
  writeFileSync(join(stale, "node_modules", "package"), "");
  symlinkSync(join(repo, ".env"), join(stale, ".env"));
  const dirty = detached("dirty1");
  writeFileSync(join(dirty, "untracked"), "keep");
  const ignored = detached("ignore");
  writeFileSync(join(ignored, ".env"), "keep");
  const fresh = detached("fresh1");
  utimesSync(join(fresh, ".git"), new Date(), new Date());
  const locked = detached("locked");
  gitOut(repo, ["worktree", "lock", locked]);
  const unique = detached("unique");
  gitOut(unique, ["commit", "-qm", "keep", "--allow-empty"]);
  const busy = detached("inuse1");
  const branch = tree("life-checkout-branch", "-b", "keep");
  const other = tree("other1", "--detach");
  // Report only a fixture process to the sweep, regardless of what is running on this computer.
  writeFileSync(join(temp, "lsof"), `#!/bin/sh\necho "n${busy}"\n`, {
    mode: 0o755,
  });
  const sweep = Bun.spawnSync(
    ["bash", "tools/sweep-bench-worktrees.sh", repo],
    {
      env: {
        ...process.env,
        PATH: `${temp}:${process.env.PATH}`,
        TMPDIR: temp,
      },
    }
  );
  expect(sweep.exitCode).toBe(0);
  expect(existsSync(stale)).toBe(false);
  for (const kept of [
    dirty,
    ignored,
    fresh,
    locked,
    unique,
    busy,
    branch,
    other,
  ]) {
    expect(existsSync(kept)).toBe(true);
  }
});
