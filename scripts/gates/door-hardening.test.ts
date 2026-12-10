import { afterAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closureEvidenceOf, evidenceReaderOf } from "../doors/closure-evidence";
import { baseFetchOf } from "../doors/door-helpers";
import { checkPrForMerge } from "../doors/merge-pr";
import {
  checkRetiring,
  checkRetiringMerge,
  mergedTreeOf,
  parseRetiringList,
  readRetiringAt,
  runGitGrep,
} from "../retiring";
import { recordPassed } from "./check-trees";

const HEAD = "abcdef1234567890abcdef1234567890abcdef12";
const verdict = `## Debt verdict\nReviewed-by: example/model\nPlan: matched\nHead: ${HEAD}\nVerdict: debt reduced\n`;
const check = (body: string) =>
  checkPrForMerge({
    body,
    files: ["apps/a.ts"],
    headRefOid: HEAD,
    isOpenIssue: () => true,
  });

// Regression case: merge-door-markdown-hardening
test("merge-door-markdown-hardening: tracking anywhere, aliases, labelled deferrals and Fix now stay guarded", () => {
  expect(
    check(`## Track as debt issue\n- missing tracker\n${verdict}`).join()
  ).toContain("Tracked issues: #N");
  expect(
    check(
      `## Track as debt issue\nnone\n## Track as debt issue\n- missing tracker\n${verdict}`
    ).join()
  ).toContain("Tracked issues: #N");
  expect(
    check(
      `${verdict}### Track as debt issue\n- debt\nTracked debt issues: #7000`
    )
  ).toEqual([]);
  for (const label of [
    "+ Later: unfinished",
    "1. Deferred: unfinished",
    "## Follow-ups\n- unfinished",
    "## Follow-ups\n1. unfinished",
    "Later: unfinished",
  ]) {
    expect(check(`${verdict}\n## Remaining work\n${label}`).join()).toContain(
      "without a tracking issue"
    );
  }
  expect(
    check(
      `Refs #7000\n${verdict}### Track as debt issue\n- debt\nTracked issues: #7000`
    )
  ).toEqual([]);
  expect(check(`${verdict}### Fix now\n- broken path`).join()).toContain(
    "Fixes after review:"
  );
  expect(
    check(
      `${verdict}### Fix now\n- broken path\nFixes after review: none`
    ).join()
  ).toContain("Fixes after review:");
  expect(
    check(
      `${verdict}### Fix now\n- broken path\nFixes after review: removed the broken path`
    )
  ).toEqual([]);
  expect(check(`${verdict}### Fix now\nnone`)).toEqual([]);
  for (const heading of ["##", "###"]) {
    expect(
      check(`${heading} Fix now\n- real bug\n${verdict}`).join()
    ).toContain("Fixes after review:");
  }
  expect(check(`${verdict}Fix now: none. Track as debt issue: none.`)).toEqual(
    []
  );
  expect(
    check(
      `${verdict}Fix now: none. Track as debt issue: #7000 real debt`
    ).join()
  ).toContain("Tracked issues:");
  expect(
    check(
      `${verdict}### Track as debt issue\nLater: debt remains\nTracked issues: #7000`
    )
  ).toEqual([]);
});

// Regression case: merge-door-bold-bullet-items
test("merge-door-bold-bullet-items: bold title bullets cannot bypass the merge gate", () => {
  for (const marker of ["-", "1."]) {
    const item = `${marker} **Title**: description. Other label: detail`;
    expect(check(`${verdict}### Fix now\n${item}`).join()).toContain(
      "Fixes after review:"
    );
    expect(
      check(`${verdict}### Track as debt issue\n${item}`).join()
    ).toContain("Tracked issues:");
  }
});

function fixture() {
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

// Regression case: merge-door-retirement-tree
test("merge-door-retirement-tree: merged-tree counts reject lowered metadata and moves, cover tools/root moves and preserve exclusions, fail on conflicts", () => {
  const f = fixture();
  try {
    const old = [
      {
        args: ["retiredToken", "apps", ":!*.test.ts"],
        due: "2026-12-31",
        issue: 7000,
        max: 1,
        until: "#7000 closes",
      },
    ];
    const next = [
      {
        args: ["retiredToken", "apps", ":!*.test.ts"],
        due: "2026-12-31",
        issue: 7000,
        max: 0,
        until: "#7000 closes",
      },
    ];
    f.write("scripts/retiring.json", JSON.stringify(old));
    f.write("apps/a.ts", "retiredToken\n");
    const base = f.commit();
    f.git("checkout", "-qb", "topic");
    f.write("scripts/retiring.json", JSON.stringify(next));
    const lowered = f.commit();
    let tree = mergedTreeOf(base, lowered, f.dir);
    expect(
      checkRetiring(parseRetiringList(readRetiringAt(tree, f.dir)), (args) =>
        runGitGrep(args, { cwd: f.dir, ref: tree })
      ).join()
    ).toContain("rose to 1");
    f.write("apps/a.ts", "removed\n");
    f.write("tools/moved.ts", "retiredToken\n");
    const moved = f.commit();
    tree = mergedTreeOf(base, moved, f.dir);
    const broad = () =>
      checkRetiringMerge(
        (side) => readRetiringAt(side === "base" ? base : tree, f.dir),
        (args, side) =>
          runGitGrep(args, { cwd: f.dir, ref: side === "base" ? base : tree }),
        () => true
      ).errors;
    expect(
      checkRetiring(next, (args) => runGitGrep(args, { cwd: f.dir, ref: tree }))
    ).toEqual([]);
    expect(broad().join()).toContain("without the same decrease");
    f.write("tools/moved.ts", "removed\n");
    f.write("root-moved.ts", "retiredToken\n");
    tree = mergedTreeOf(base, f.commit(), f.dir);
    expect(broad().join()).toContain("without the same decrease");
    f.write("root-moved.ts", "removed\n");
    f.write("packages/ignored.test.ts", "retiredToken\n");
    tree = mergedTreeOf(base, f.commit(), f.dir);
    expect(broad()).toEqual([]);
    const docsOnly = {
      args: ["retiredToken", "docs"],
      due: "2026-12-31",
      issue: 7001,
      max: 1,
      until: "#7001 closes",
    };
    expect(
      checkRetiringMerge(
        (side) =>
          JSON.stringify([{ ...docsOnly, max: side === "base" ? 1 : 0 }]),
        (_args, side) => ({ matches: side === "base" ? ["hit"] : [] }),
        () => true
      ).errors
    ).toEqual([]);
    expect(() => readRetiringAt("bad-reference", f.dir)).toThrow("cannot read");
    f.git("checkout", "main");
    f.write("apps/a.ts", "conflict\n");
    const advanced = f.commit();
    expect(() => mergedTreeOf(advanced, moved, f.dir)).toThrow(
      "base and head conflict"
    );
    expect(
      checkRetiringMerge(
        (side) => JSON.stringify(side === "base" ? old : next),
        () => ({ error: "failed", matches: [] }),
        () => true
      ).errors.join()
    ).toContain("search failed");
  } finally {
    f.cleanup();
  }
});

// Regression case: close-door-box-evidence
test("close-door-box-evidence: boxes resolve punctuation, subpaths and same-epic comments; missing proof refuses", () => {
  const url = "https://github.com/example/repo/issues/7000#issuecomment-123";
  const read = (path: string) => {
    if (path.includes("comments")) {
      return {
        html_url: url,
      };
    }
    if (path.includes("pulls")) {
      return {
        html_url: "https://github.com/example/repo/pull/7003",
        merged_at: "2026-12-10T00:00:00Z",
      };
    }
    if (path.endsWith("7003")) {
      return { pull_request: { url: "repos/example/repo/pulls/7003" } };
    }
    if (path.endsWith("7002")) {
      return {
        html_url: "https://github.com/example/repo/issues/7002",
        state: "closed",
        state_reason: "completed",
      };
    }
    return { state: "open" };
  };
  const resolve = evidenceReaderOf("example/repo", "7000", read);
  const result = closureEvidenceOf(
    `- [x] Code https://github.com/example/repo/pull/7003/files.\n- [x] Approval ${url},\n- [x] Other #7002`,
    resolve
  );
  expect(result.errors).toEqual([]);
  expect(result.comment).toContain(url);
  expect(result.comment).toContain("pull/7003");
  for (const suffix of [".", ",", ";", "/files"]) {
    expect(
      closureEvidenceOf(
        `- [x] Done https://github.com/example/repo/pull/7003${suffix}`,
        resolve
      ).errors
    ).toEqual([]);
  }
  for (const text of [
    "No proof",
    "Still open #7001",
    "Wrong epic https://github.com/example/repo/issues/7001#issuecomment-123",
  ]) {
    expect(closureEvidenceOf(`- [x] ${text}`, resolve).errors).toHaveLength(1);
  }
  expect(
    closureEvidenceOf("```md\n- [x] Example\n```", resolve).errors
  ).toEqual([]);
  expect(
    evidenceReaderOf("example/repo", "7000", () => undefined)(url)
  ).toBeUndefined();
  expect(
    evidenceReaderOf("example/repo", "7000", () => ({
      html_url: "https://github.com/example/repo/issues/7001#issuecomment-123",
    }))(url)
  ).toBeUndefined();
});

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
/** The door's merge: a REST PUT on the PR's merge endpoint. */
const isDoorMerge = (args: string[]) =>
  args[1] === "api" && args[2] === "-X" && args[3] === "PUT";
let commandRepo: (ReturnType<typeof fixture> & { head: string }) | undefined;
afterAll(() => {
  commandRepo?.cleanup();
  rmSync(commandCache, { force: true, recursive: true });
});

function commandFixture() {
  if (!commandRepo) {
    const repo = fixture();
    repo.write("scripts/retiring.json", "[]");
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
}

// Regression case: merge-door-retirement-tree
test("merge-door-retirement-tree: merge command refuses a moved base and writes no telemetry", async () => {
  const f = commandFixture();
  try {
    let result = await f.run("merge-pr.ts", ["7", "--check-only"]);
    expect(result.exitCode).toBe(0);
    expect(f.calls().some(isDoorMerge)).toBe(false);
    f.config.baseOid = "1111111111111111111111111111111111111111";
    result = await f.run("merge-pr.ts", ["7"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("base moved");
    expect(f.calls().some(isDoorMerge)).toBe(false);
    f.config.baseOid = f.git("rev-parse", "main");
    expect((await f.run("merge-pr.ts", ["7"])).exitCode).toBe(0);
    const call = f.calls().find(isDoorMerge) ?? [];
    expect(call).toContain(`sha=${f.head}`);
    // regression case: door-merge-trailer
    expect(call.find((a) => a.startsWith("commit_message="))).toMatch(
      new RegExp(
        `^commit_message=Merged-through-door: ${f.head} ([0-9a-f]{40}|none)$`
      )
    );
    expect(
      f.calls().some((args) => args.some((arg) => arg.includes("log.ts")))
    ).toBe(false);
  } finally {
    f.cleanup();
  }
}, 30_000);

// Regression case: door-base-in-head
test("door-base-in-head: the door refuses a head without the current base and keeps the verdict across a clean rebase", async () => {
  const f = commandFixture();
  const base = f.git("rev-parse", "main");
  const commitOn = (branch: string, path: string, content: string) => {
    f.git("checkout", "-q", branch);
    f.write(path, content);
    f.git("add", path);
    f.git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "c"
    );
    return f.git("rev-parse", "HEAD");
  };
  const asHead = (sha: string) => {
    f.git("update-ref", "refs/pull/7/head", sha);
    f.config.pr.headRefOid = sha;
  };
  const merged = () => f.calls().some(isDoorMerge);
  try {
    f.config.baseOid = commitOn("main", "apps/b.ts", "moved\n");
    // One at a time: both fetch into the same fixture repo.
    const checkOnly = await f.run("merge-pr.ts", ["7", "--check-only"]);
    const merge = await f.run("merge-pr.ts", ["7"]);
    for (const result of [checkOnly, merge]) {
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("lacks main");
    }
    expect(merged()).toBe(false);
    f.git("checkout", "-q", "-B", "rebased", f.config.baseOid);
    f.git("cherry-pick", "--allow-empty", f.head);
    const rebased = f.git("rev-parse", "HEAD");
    recordPassed(f.dir, f.git("rev-parse", "HEAD^{tree}"), true);
    asHead(rebased);
    expect((await f.run("merge-pr.ts", ["7"])).exitCode).toBe(0);
    expect(merged()).toBe(true);
    asHead(commitOn("rebased", "apps/c.ts", "unreviewed\n"));
    const result = await f.run("merge-pr.ts", ["7", "--check-only"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Debt verdict Head");
  } finally {
    f.git("checkout", "-qf", "main");
    f.git("update-ref", "refs/heads/main", base);
    f.git("branch", "-qD", "rebased");
    f.config.baseOid = base;
    f.config.pr.headRefOid = f.head;
    f.cleanup();
  }
}, 30_000);

test("close command rejects unknown flags and --no-fetch", async () => {
  const f = commandFixture();
  try {
    expect(
      (await f.run("close-epic.ts", ["7000", "--no-fetch", "--check-only"]))
        .exitCode
    ).toBe(2);
    expect((await f.run("close-epic.ts", ["7000", "--unknown"])).exitCode).toBe(
      2
    );
  } finally {
    f.cleanup();
  }
}, 30_000);

test("close command checks proof, keeps check-only read-only and closes with evidence", async () => {
  const f = commandFixture();
  try {
    const checked = await f.run("close-epic.ts", ["7000", "--check-only"]);
    expect(checked.exitCode).toBe(0);
    expect(f.calls().some((a) => a[1] === "issue" && a[2] === "close")).toBe(
      false
    );
    expect((await f.run("close-epic.ts", ["7000"])).exitCode).toBe(0);
    expect(
      f
        .calls()
        .find((a) => a[1] === "issue" && a[2] === "close")
        ?.join()
    ).toContain("Closure evidence");
    f.config.issue.body = "- [x] no proof";
    expect((await f.run("close-epic.ts", ["7000"])).exitCode).toBe(1);
    expect(
      f.calls().filter((a) => a[1] === "issue" && a[2] === "close")
    ).toHaveLength(1);
  } finally {
    f.cleanup();
  }
}, 30_000);

test("merge-door-retirement-tree: missing and corrupt retirement metadata are listed refusals", async () => {
  const f = commandFixture();
  try {
    for (const content of ["corrupt", "missing"]) {
      f.git("checkout", "topic");
      if (content === "missing") {
        f.git("rm", "scripts/retiring.json");
      } else {
        f.write("scripts/retiring.json", "{broken");
      }
      f.config.pr.headRefOid = f.commit(true);
      f.config.pr.body = verdict.replace(HEAD, f.config.pr.headRefOid);
      f.git("update-ref", "refs/pull/7/head", f.config.pr.headRefOid);
      f.git("checkout", "main");
      // biome-ignore lint/performance/noAwaitInLoops: each case mutates and checks the same repo before the next case.
      const result = await f.run("merge-pr.ts", ["7"]);
      expect(result.stderr.toString()).toContain("Refusing to merge");
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).not.toContain("at checkRetiringMerge");
    }
    expect(f.calls().some(isDoorMerge)).toBe(false);
  } finally {
    f.cleanup();
  }
}, 30_000);

// Regression case: door-fetch-keeps-base
test("door-fetch-keeps-base: the doors' base fetch keeps and updates origin/<base> when fetch.prune is on", () => {
  const remote = fixture();
  const dir = mkdtempSync(join(tmpdir(), "door-fetch-"));
  const clone = join(dir, "clone");
  try {
    remote.write("a", "1\n");
    const first = remote.commit();
    remote.git("clone", "-q", remote.dir, clone);
    remote.git("-C", clone, "config", "fetch.prune", "true");
    const [, ...args] = baseFetchOf("main");
    remote.git("-C", clone, ...args);
    expect(
      remote.git("-C", clone, "rev-parse", "--verify", "-q", "origin/main")
    ).toBe(first);
    remote.write("a", "2\n");
    const second = remote.commit();
    remote.git("-C", clone, ...args);
    expect(
      remote.git("-C", clone, "rev-parse", "--verify", "-q", "origin/main")
    ).toBe(second);
    remote.git("reset", "--hard", first);
    remote.write("a", "3\n");
    const rebased = remote.commit();
    remote.git("-C", clone, ...args);
    expect(
      remote.git("-C", clone, "rev-parse", "--verify", "-q", "origin/main")
    ).toBe(rebased);
  } finally {
    rmSync(dir, { force: true, recursive: true });
    remote.cleanup();
  }
});

// Regression case: merge-door-whole-check: the door merges only a head whose tree passed the whole check (owner: no CI).
test("merge-door-whole-check: the door refuses a head whose tree never passed the whole check", async () => {
  const f = commandFixture();
  try {
    f.git("checkout", "-q", "topic");
    f.write("apps/d.ts", "never checked\n");
    f.git("add", "apps/d.ts");
    f.git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "d"
    );
    const unchecked = f.git("rev-parse", "HEAD");
    f.git("update-ref", "refs/pull/7/head", unchecked);
    f.config.pr.headRefOid = unchecked;
    f.config.pr.body = verdict.replace(HEAD, unchecked);
    const result = await f.run("merge-pr.ts", ["7", "--check-only"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("never passed the whole check");
    recordPassed(f.dir, f.git("rev-parse", "HEAD^{tree}"), true);
    expect((await f.run("merge-pr.ts", ["7", "--check-only"])).exitCode).toBe(
      0
    );
  } finally {
    f.cleanup();
  }
}, 30_000);
