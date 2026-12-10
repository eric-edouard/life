import { afterAll } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordPassed } from "./check-trees";

export const HEAD = "abcdef1234567890abcdef1234567890abcdef12";
export const verdict = `## Debt verdict\nReviewed-by: example/model\nPlan: matched\nHead: ${HEAD}\nVerdict: debt reduced\n`;

export function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "life-door-test-"));
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: dir,
      stderr: "pipe",
      stdout: "pipe",
    });
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.toString());
    }
    return result.stdout.toString().trim();
  };
  const write = (path: string, content: string) => {
    const target = join(dir, path);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content);
  };
  const commit = (trackedOnly = false) => {
    git("add", trackedOnly ? "-u" : ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "fixture"
    );
    return git("rev-parse", "HEAD");
  };
  git("init", "--template=", "-qb", "main");
  return {
    cleanup: () => rmSync(dir, { force: true, recursive: true }),
    commit,
    dir,
    git,
    write,
  };
}

/** The door's merge: a REST PUT on the PR's merge endpoint. */
export const isDoorMerge = (args: string[]) =>
  args[1] === "api" && args[2] === "-X" && args[3] === "PUT";

/** Per-file door CLI harness with fake `gh` preload and cleaned temp repo. */
export function makeCommandHarness() {
  // Bun indexes module ancestors; keep code out of the huge system temp directory, while all test data stays there.
  const commandCacheRoot = join(import.meta.dir, "../..", "derived");
  mkdirSync(commandCacheRoot, { recursive: true });
  const commandCache = mkdtempSync(join(commandCacheRoot, "door-commands-"));
  const commandPreload = join(commandCache, "fake-gh.ts");
  writeFileSync(
    commandPreload,
    `
import { appendFileSync, readFileSync } from "node:fs";
const spawn = Bun.spawnSync.bind(Bun);
Bun.spawnSync = (cmd, options) => {
  const directory = process.env.LIFE_DOOR_TEST_DIR;
  appendFileSync(directory + "/calls.jsonl", JSON.stringify(cmd) + "\\n");
  if (cmd[0] !== "gh") return spawn(cmd, { ...options, cwd: options?.cwd ?? directory });
  const args = cmd.slice(1);
  const c = JSON.parse(readFileSync(directory + "/config.json", "utf8"));
  let output = "", exitCode = 0;
  if (args[0] === "pr" && args[1] === "view") output = JSON.stringify(c.pr);
  else if (args[0] === "api" && args[1] === "-X" && args[2] === "PUT") exitCode = c.mergeExit;
  else if (args[0] === "repo") output = "example/repo";
  else if (args[0] === "issue" && args[1] === "view") output = JSON.stringify(c.issue);
  else if (args[0] === "issue" && args[1] === "close") output = "done";
  else if (args[0] === "api" && args.some(a => a.includes("/git/ref/heads/"))) output = c.baseOid;
  else if (args[0] === "api" && args.some(a => a.endsWith("/files"))) output = c.files.join("\\n");
  else if (args[0] === "api" && c.evidence[args[1]]) output = JSON.stringify(c.evidence[args[1]]);
  else if (args[0] === "api" && args.some(a => a.includes("/issues/"))) output = JSON.stringify(c.issue);
  else if (args[0] === "api" && args.some(a => a.includes("/pulls/")) && args.includes(".merged")) output = "false";
  // An unknown call exits 97, never 1, so it can never pass for a door's expected refusal.
  else return { exitCode: 97, stdout: Buffer.alloc(0), stderr: Buffer.from("unhandled gh: " + args.join(" ")) };
  return { exitCode, stdout: Buffer.from(output), stderr: Buffer.alloc(0) };
};
`
  );
  let commandRepo: (ReturnType<typeof fixture> & { head: string }) | undefined;
  afterAll(() => {
    commandRepo?.cleanup();
    rmSync(commandCache, { force: true, recursive: true });
  });

  return function commandFixture() {
    if (!commandRepo) {
      const repo = fixture();
      repo.write("scripts/gates/retiring.json", "[]");
      repo.write("apps/a.ts", "base\n");
      repo.commit();
      repo.git("checkout", "-qb", "topic");
      repo.write("apps/a.ts", "head\n");
      commandRepo = { ...repo, head: repo.commit() };
      repo.git("remote", "add", "origin", repo.dir);
      recordPassed(repo.dir, repo.git("rev-parse", "HEAD^{tree}"), true);
    }
    const f = commandRepo;
    const { head } = f;
    f.git("checkout", "-f", "main");
    f.git("branch", "-f", "topic", head);
    f.git("update-ref", "refs/pull/7/head", head);
    f.write("calls.jsonl", "");
    const config = {
      baseOid: f.git("rev-parse", "main"),
      evidence: {
        "repos/example/repo/issues/7001": {
          html_url: "https://github.com/example/repo/issues/7001",
          state: "closed",
          state_reason: "completed",
        },
      } as Record<string, unknown>,
      files: ["apps/a.ts"],
      issue: {
        body: "- [x] finished #7001",
        stateReason: "COMPLETED",
        url: "https://github.com/example/repo/issues/7000",
      },
      mergeExit: 0,
      pr: {
        baseRefName: "main",
        body: verdict.replace(HEAD, head),
        headRefOid: head,
        number: 7,
        title: "Update code",
        url: "https://github.com/example/repo/pull/7",
      },
    };
    const run = async (script: string, args: string[] = []) => {
      f.write("config.json", JSON.stringify(config));
      const child = Bun.spawn(
        [
          process.execPath,
          "--preload",
          commandPreload,
          join(import.meta.dir, "../doors", script),
          ...args,
        ],
        {
          cwd: join(import.meta.dir, "../.."),
          env: {
            ...process.env,
            LIFE_CODE_DIR: f.dir,
            LIFE_DOOR_TEST_DIR: f.dir,
            LIFE_OWNER_DATA_DIR: join(f.dir, "data"),
            LIFE_STATE_DIR: join(f.dir, "state"),
            // The CLI uses these explicit temp paths instead of recopying core/paths.ts test data for every process.
            NODE_ENV: "development",
          },
          stderr: "pipe",
          stdout: "pipe",
        }
      );
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      return { exitCode, stderr, stdout };
    };
    const calls = () =>
      readFileSync(join(f.dir, "calls.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as string[]);
    return {
      ...f,
      calls,
      cleanup: () => f.git("checkout", "-f", "main"),
      config,
      head,
      run,
    };
  };
}
