import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { gitOut } from "@life/server/src/core/git";
import { execOk } from "@life/server/src/core/proc";

import { withScratchDir } from "../shared/script-cli";
import {
  LaunchCheckFailed,
  LaunchCheckUnavailable,
} from "./phone-launch-check";
import {
  checkLaunchAway,
  isCleanCommit,
  readCompileCommand,
} from "./testflight-launch-check";

// The owner's compile command as TestFlight's launch gate: made-up commands on a made-up repository.

const script = async (path: string, text: string): Promise<string> => {
  await Bun.write(path, `#!/bin/sh\n${text}\n`);
  await chmod(path, 0o755);
  return path;
};

const withRepo = async (
  fn: (repo: string, commit: string, dir: string) => Promise<void>
): Promise<void> =>
  await withScratchDir("life-testflight-gate-", async (dir) => {
    const repo = join(dir, "repo");
    await mkdir(repo);
    const git = (...args: string[]) => execOk(["git", ...args], { cwd: repo });
    await git("init", "--quiet");
    await Bun.write(join(repo, "a.txt"), "a");
    await Bun.write(join(repo, ".gitignore"), ".env\n");
    await git("add", ".");
    await git(
      "-c",
      "user.name=A",
      "-c",
      "user.email=a@example.com",
      "commit",
      "--quiet",
      "-m",
      "a"
    );
    await fn(repo, gitOut(repo, ["rev-parse", "HEAD"]), dir);
  });

/** Hands back an archive stamped `stamp`, as the command does when the commit passed. */
const passing = (stamp: string): string => `
app=made/Life.xcarchive/Products/Applications/Life.app
mkdir -p "$app" && echo "${stamp}" >"$app/build-stamp.txt"
tar -czf "$2" -C made Life.xcarchive`;

describe("TestFlight's launch gate by the compile command", () => {
  it("passes a commit whose archive comes back", async () => {
    await withRepo(async (repo, commit, dir) => {
      const command = await script(
        join(dir, "command"),
        passing(commit.slice(0, 10))
      );
      const env = { LIFE_PHONE_COMPILE: command };
      expect(await checkLaunchAway(repo, commit, env)).toBe(true);
    });
  });

  it("65 fails the commit with the command's reason", async () => {
    await withRepo(async (repo, commit, dir) => {
      const reason = "Chat too slow: 450000000000 instructions, over 2x good";
      const env = {
        LIFE_PHONE_COMPILE: await script(
          join(dir, "command"),
          `echo "${reason}" >&2; exit 65`
        ),
      };
      const check = checkLaunchAway(repo, commit, env);
      await expect(check).rejects.toBeInstanceOf(LaunchCheckFailed);
      await expect(check).rejects.toThrow(reason);
    });
  });

  it.each([
    ["75", "exit 75"],
    ["a crash", "kill -9 $$"],
    ["no archive", "exit 0"],
    ["a broken archive", 'echo x >"$2"'],
    ["another commit's archive", passing("abcdef0123")],
    ["an uncommitted tree's archive", passing("$(echo $1 | cut -c1-10)+")],
  ])("%s is could not check", async (_, body) => {
    await withRepo(async (repo, commit, dir) => {
      const env = {
        LIFE_PHONE_COMPILE: await script(join(dir, "command"), body),
      };
      await expect(checkLaunchAway(repo, commit, env)).rejects.toBeInstanceOf(
        LaunchCheckUnavailable
      );
    });
  });

  it("leaves an uncommitted tree, another commit and an unset command to this Mac", async () => {
    await withRepo(async (repo, commit, dir) => {
      const ran = join(dir, "ran");
      const env = {
        LIFE_PHONE_COMPILE: await script(
          join(dir, "command"),
          `touch "${ran}"`
        ),
      };
      const other = "0".repeat(commit.length);
      expect(isCleanCommit(repo, commit)).toBe(true);
      expect(await checkLaunchAway(repo, other, env)).toBe(false);
      expect(await checkLaunchAway(repo, commit, {})).toBe(false);
      await Bun.write(join(repo, "a.txt"), "changed");
      expect(isCleanCommit(repo, commit)).toBe(false);
      expect(await checkLaunchAway(repo, commit, env)).toBe(false);
      expect(existsSync(ran)).toBe(false);
    });
  });

  it("finds the command in the main checkout's .env from a worktree; an empty value turns it off", async () => {
    await withRepo(async (repo, _commit, dir) => {
      const tree = join(dir, "tree");
      await execOk(["git", "worktree", "add", "--quiet", "--detach", tree], {
        cwd: repo,
      });
      expect(await readCompileCommand(tree, {})).toBeUndefined();
      await Bun.write(join(repo, ".env"), 'A=1\nLIFE_PHONE_COMPILE="/x/y"\n');
      expect(await readCompileCommand(tree, {})).toBe("/x/y");
      const given = (value: string) => ({ LIFE_PHONE_COMPILE: value });
      expect(await readCompileCommand(tree, given("/z"))).toBe("/z");
      expect(await readCompileCommand(tree, given(""))).toBeUndefined();
    });
  });

  it("prints each chat speed result once, and nothing else the command says", async () => {
    await withScratchDir("life-speed-line-", async (dir) => {
      const command = await script(
        join(dir, "command"),
        `printf 'secret path /x\\nHeavy chat 1: 95' >&2; sleep 0.2
printf '400000000 instructions (good 166000000000)\\n' >&2; sleep 0.2
echo 'note: Heavy chat 2: 7 instructions' >&2; sleep 0.2
echo 'speed not measured: /Users/someone/file' >&2`
      );
      const driver = join(dir, "driver.ts");
      await Bun.write(
        driver,
        `import { runCompileCommand } from ${JSON.stringify(join(import.meta.dir, "phone-ci-archive"))};
await runCompileCommand([${JSON.stringify(command)}], ${JSON.stringify(dir)});
`
      );
      expect(await execOk([process.execPath, driver])).toBe(
        "Heavy chat 1: 95400000000 instructions\nspeed not measured\n"
      );
    });
  });
});
