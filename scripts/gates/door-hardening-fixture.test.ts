import { afterAll } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";
import { z } from "zod";

import { recordPassed } from "./check-trees";

// Apple Git dispatches every /usr/bin/git process through the developer tool shim.
const gitDir =
  Bun.which("git") === "/usr/bin/git" && process.platform === "darwin"
    ? gitOut(".", ["--exec-path"]).trim()
    : "";
const fixtureEnv: NodeJS.ProcessEnv = { ...Bun.env };
if (gitDir && existsSync(join(gitDir, "git"))) {
  fixtureEnv.PATH = `${gitDir}:${fixtureEnv.PATH}`;
}

const PUBLICATION_RECORD = "LIFE_PUBLICATION_RECORD";
export const BASE = "1111111111111111111111111111111111111111";
export const HEAD = "abcdef1234567890abcdef1234567890abcdef12";
export const BUILDER_SESSION = "builder-session-1";
export const REVIEWER_SESSION = "reviewer-session-2";
export const focusedReviewOf = (
  opts: {
    base?: string;
    checks?: string;
    coverage?: string;
    extra?: string;
    head?: string;
    mergeBase?: string;
    result?: string;
    reviewer?: string;
    reviewerSession?: string;
    targetRef?: string;
  } = {}
): string => {
  const base = opts.base ?? BASE;
  const mergeBase = opts.mergeBase ?? base;
  const head = opts.head ?? HEAD;
  const targetRef = opts.targetRef ?? "origin/production";
  return [
    "## Focused review",
    `Reviewer: ${opts.reviewer ?? "example/model"}`,
    `Reviewer session: ${opts.reviewerSession ?? REVIEWER_SESSION}`,
    `Target ref: ${targetRef}`,
    `Reviewed target: ${targetRef} ${base}`,
    `Reviewed base: ${mergeBase}`,
    `Reviewed head: ${head}`,
    `Checks: ${opts.checks ?? "bun run check passed"}`,
    `Coverage / Gaps: ${opts.coverage ?? "full diff + callers/tests checked; no gaps"}`,
    `Result: ${opts.result ?? "clear"}`,
    ...(opts.extra !== undefined && opts.extra !== "" ? [opts.extra] : []),
    "",
  ].join("\n");
};

export function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "life-door-test-"));
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: dir,
      env: fixtureEnv,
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
  const commit = (
    trackedOnly = false,
    message = `fixture\n\nAgent-Model: example/model\nAgent-Thread: ${BUILDER_SESSION} (Fixture)\nAgent-Step: build`
  ) => {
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
      message
    );
    return git("rev-parse", "HEAD");
  };
  git("init", "--template=", "-qb", "production");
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
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const spawn = Bun.spawnSync.bind(Bun);
const gitIn = (cwd, gitArgs) => {
  const res = spawn(["git", ...gitArgs], { cwd, stderr: "pipe", stdout: "pipe" });
  if (res.exitCode !== 0) throw new Error(res.stderr.toString());
  return res.stdout.toString().trim();
};
const fieldVal = (args, key) => {
  const prefix = key + "=";
  for (let i = 1; i < args.length; i += 1) {
    if (args[i - 1] === "-f" && args[i].startsWith(prefix)) return args[i].slice(prefix.length);
  }
  return "";
};
Bun.spawnSync = (cmd, options) => {
  const directory = process.env.LIFE_DOOR_TEST_DIR;
  appendFileSync(directory + "/calls.jsonl", JSON.stringify(cmd) + "\\n");
  if (cmd[0] !== "gh") return spawn(cmd, { ...options, cwd: options?.cwd ?? directory });
  const args = cmd.slice(1);
  const c = JSON.parse(readFileSync(directory + "/config.json", "utf8"));
  let output = "", stderr = "", exitCode = 0;
  if (args[0] === "api" && args[1] === "-X" && args[2] === "PUT") {
    exitCode = c.mergeExit;
    stderr = c.mergeStderr ?? "";
    const shouldLand = c.mergeExit === 0 || c.mergeLanded === true;
    if (shouldLand) {
      const baseRef = c.pr?.baseRefName || "production";
      const sha = fieldVal(args, "sha");
      const parent = c.mergeParentOid || gitIn(directory, ["rev-parse", "refs/heads/" + baseRef]);
      const tree = c.mergeTreeOid || gitIn(directory, ["merge-tree", "--write-tree", parent, sha]);
      const subject = c.mergeSubject ?? fieldVal(args, "commit_title");
      const body = c.mergeBody ?? fieldVal(args, "commit_message");
      const parents = c.mergeSecondParent ? ["-p", parent, "-p", c.mergeSecondParent] : ["-p", parent];
      const msgFlags = body ? ["-m", subject, "-m", body] : ["-m", subject];
      const squashSha = gitIn(directory, ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit-tree", tree, ...parents, ...msgFlags]);
      if (c.mergeSkipRefUpdate !== true) {
        let tip = squashSha;
        if (c.advanceMainAfterMerge === true) {
          tip = gitIn(directory, ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit-tree", tree, "-p", squashSha, "-m", "later commit"]);
        }
        gitIn(directory, ["update-ref", "refs/heads/" + baseRef, tip]);
      }
      writeFileSync(directory + "/pr-state.json", JSON.stringify({ merge_commit_sha: squashSha, merged: true, state: "closed" }));
      if (c.mergeExit === 0) output = c.mergeStdout ?? JSON.stringify({ merged: true, message: "Pull Request successfully merged", sha: squashSha });
      else output = c.mergeStdout ?? "";
    } else output = c.mergeStdout ?? "";
  }
  else if (args[0] === "issue" && args[1] === "view") output = JSON.stringify(c.issue);
  else if (args[0] === "issue" && args[1] === "close") output = "done";
  else if (args[0] === "api" && args.some(a => a.includes("/git/ref/heads/"))) output = c.baseOid;
  else if (args[0] === "api" && args.some(a => a.endsWith("/files"))) output = c.files.join("\\n");
  else if (args[0] === "api" && args.some(a => a.endsWith("/commits"))) output = (c.commitAuthors ?? []).map(a => JSON.stringify(a)).join("\\n");
  else if (args[0] === "api" && c.evidence[args[1]]) output = JSON.stringify(c.evidence[args[1]]);
  else if (args[0] === "api" && args.some(a => a.includes("/issues/"))) output = JSON.stringify(c.issue);
  else if (args[0] === "api" && /\\/pulls\\/\\d+$/.test(args[1] ?? "")) {
    if (c.prGetExit) { exitCode = c.prGetExit; stderr = c.prGetStderr ?? "HTTP 500"; }
    else {
      const stateFile = directory + "/pr-state.json";
      const rawState = existsSync(stateFile) ? readFileSync(stateFile, "utf8").trim() : "";
      const state = rawState ? JSON.parse(rawState) : (c.prState ?? { merge_commit_sha: null, merged: false, state: "open" });
      output = args.includes(".merged") ? String(Boolean(state.merged)) : JSON.stringify({
        ...state,
        base: { ref: c.pr.baseRefName, repo: { full_name: "example/repo" } },
        body: c.pr.body,
        head: { ref: "topic", repo: { full_name: "example/repo" }, sha: c.pr.headRefOid },
        html_url: c.pr.url,
        number: c.pr.number,
        title: c.pr.title,
        user: c.pr.author,
      });
    }
  }
  // An unknown call exits 97, never 1, so it can never pass for a door's expected refusal.
  else return { exitCode: 97, stdout: Buffer.alloc(0), stderr: Buffer.from("unhandled gh: " + args.join(" ")) };
  return { exitCode, stdout: Buffer.from(output), stderr: Buffer.from(stderr) };
};
`
  );
  let commandRepo:
    | (ReturnType<typeof fixture> & { base: string; head: string })
    | undefined;
  afterAll(() => {
    commandRepo?.cleanup();
    rmSync(commandCache, { force: true, recursive: true });
  });

  return function commandFixture() {
    if (!commandRepo) {
      const repo = fixture();
      repo.write("scripts/gates/retiring.json", "[]");
      repo.write("apps/a.ts", "base\n");
      const base = repo.commit();
      repo.git("checkout", "-qb", "topic");
      repo.write("apps/a.ts", "head\n");
      commandRepo = { ...repo, base, head: repo.commit() };
      repo.git("remote", "add", "origin", repo.dir);
      recordPassed(repo.dir, repo.git("rev-parse", "HEAD^{tree}"), {
        full: true,
        base,
      });
    }
    const f = commandRepo;
    const { base, head } = f;
    f.git("checkout", "-f", "production");
    f.git("reset", "--hard", base);
    f.git("branch", "-f", "topic", head);
    f.git("update-ref", "refs/pull/7/head", head);
    f.write("pr-state.json", "");
    f.write("calls.jsonl", "");
    const config: {
      advanceMainAfterMerge?: boolean;
      baseOid: string;
      evidence: Record<string, unknown>;
      files: string[];
      issue: { body: string; stateReason: string; url: string };
      mergeBody?: string;
      mergeExit: number;
      mergeLanded?: boolean;
      mergeParentOid?: string;
      mergeSecondParent?: string;
      mergeSkipRefUpdate?: boolean;
      mergeStderr?: string;
      mergeStdout?: string;
      mergeSubject?: string;
      mergeTreeOid?: string;
      pr: {
        baseRefName: string;
        body: string;
        headRefOid: string;
        number: number;
        title: string;
        url: string;
      };
      prGetExit?: number;
      prGetStderr?: string;
      prState?: Record<string, unknown>;
    } = {
      baseOid: f.git("rev-parse", "production"),
      evidence: {
        "repos/example/repo/issues/7001": {
          html_url: "https://github.com/example/repo/issues/7001",
          state: "closed",
          state_reason: "completed",
        },
      },
      files: ["apps/a.ts"],
      issue: {
        body: "- [x] finished #7001",
        stateReason: "COMPLETED",
        url: "https://github.com/example/repo/issues/7000",
      },
      mergeExit: 0,
      pr: {
        baseRefName: "production",
        body: focusedReviewOf({ base, head, mergeBase: base }),
        headRefOid: head,
        number: 7,
        title: "Update code",
        url: "https://github.com/example/repo/pull/7",
      },
    };
    const run = async (script: string, args: string[] = []) => {
      f.write("config.json", JSON.stringify(config));
      f.write(
        "attempt.json",
        JSON.stringify({
          target: "7",
          branch: "production",
          phase: "preparing",
          head: config.pr.headRefOid,
          base: f.git("rev-parse", "production"),
          tree: f.git("rev-parse", `${config.pr.headRefOid}^{tree}`),
          candidateTree: f.git(
            "merge-tree",
            "--write-tree",
            "production",
            config.pr.headRefOid
          ),
        })
      );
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
            ...fixtureEnv,
            GH_REPO: "example/repo",
            LIFE_CODE_DIR: f.dir,
            LIFE_DOOR_TEST_DIR: f.dir,
            [PUBLICATION_RECORD]: join(f.dir, "attempt.json"),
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
        .map((l) => z.array(z.string()).parse(JSON.parse(l)));
    return {
      ...f,
      calls,
      cleanup: () => {
        f.git("checkout", "-f", "production");
        f.git("reset", "--hard", base);
        f.write("pr-state.json", "");
      },
      config,
      head,
      run,
    };
  };
}
