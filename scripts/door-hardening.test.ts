import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closureEvidenceOf, evidenceReaderOf } from "./closure-evidence";
import { checkPrForMerge } from "./merge-pr";
import {
  checkRetiring,
  checkRetiringMerge,
  mergedTreeOf,
  parseRetiringList,
  readRetiringAt,
  runGitGrep,
} from "./retiring";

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
  git("init", "-qb", "main");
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
      { args: ["retiredToken", "apps", ":!*.test.ts"], issue: 7000, max: 1 },
    ];
    const next = [
      { args: ["retiredToken", "apps", ":!*.test.ts"], issue: 7000, max: 0 },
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
    const docsOnly = { args: ["retiredToken", "docs"], issue: 7001, max: 1 };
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
        issue_url: "https://api.github.com/repos/example/repo/issues/7000",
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
      html_url: url,
      issue_url: "wrong",
    }))(url)
  ).toBeUndefined();
});

function commandFixture() {
  const f = fixture();
  f.write("scripts/retiring.json", "[]");
  f.write("apps/a.ts", "base\n");
  f.commit();
  f.git("checkout", "-qb", "topic");
  f.write("apps/a.ts", "head\n");
  const head = f.commit();
  f.git("update-ref", "refs/pull/7/head", head);
  f.git("checkout", "main");
  f.git("remote", "add", "origin", f.dir);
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
  f.write(
    "bin/gh",
    `#!/usr/bin/python3
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
home = Path(os.environ["HOME"])
with open(home / "calls.jsonl", "a") as output: output.write(json.dumps(["gh"] + args) + "\\n")
c = json.loads((home / "config.json").read_text())
if args[:2] == ["pr", "view"]: print(json.dumps(c["pr"]))
elif args[:2] == ["pr", "merge"]: sys.exit(c["mergeExit"])
elif args[0] == "repo": print("example/repo")
elif args[:2] == ["issue", "view"]: print(json.dumps(c["issue"]))
elif args[:2] == ["issue", "close"]: print("done")
elif args[0] == "api" and any("/git/ref/heads/" in x for x in args): print(c["baseOid"])
elif args[0] == "api" and any(x.endswith("/files") for x in args): print("\\n".join(c["files"]))
elif args[0] == "api" and args[1] in c["evidence"]: print(json.dumps(c["evidence"][args[1]]))
else: sys.exit("unhandled gh: " + repr(args))
`
  );
  const realGit = Bun.which("git");
  f.write(
    "bin/git",
    `#!/usr/bin/python3
import json, os, sys
with open(os.environ["HOME"] + "/calls.jsonl", "a") as output: output.write(json.dumps(["git"] + sys.argv[1:]) + "\\n")
os.execv(${JSON.stringify(realGit)}, [${JSON.stringify(realGit)}] + sys.argv[1:])
`
  );
  f.git("config", "core.hooksPath", "/dev/null");
  const chmod = (path: string) =>
    Bun.spawnSync(["chmod", "+x", join(f.dir, path)]);
  chmod("bin/gh");
  chmod("bin/git");
  const run = (script: string, args: string[] = []) => {
    f.write("config.json", JSON.stringify(config));
    return Bun.spawnSync(
      [process.execPath, join(import.meta.dir, script), ...args],
      {
        cwd: f.dir,
        env: {
          ...process.env,
          HOME: f.dir,
          LIFE_CODE_DIR: f.dir,
          LIFE_OWNER_DATA_DIR: join(f.dir, "data"),
          LIFE_STATE_DIR: join(f.dir, "state"),
          PATH: `${join(f.dir, "bin")}:${process.env.PATH}`,
        },
        stderr: "pipe",
        stdout: "pipe",
      }
    );
  };
  const calls = () =>
    readFileSync(join(f.dir, "calls.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as string[]);
  return { ...f, calls, config, head, run };
}

// Regression case: merge-door-retirement-tree
test("merge-door-retirement-tree: merge command refuses a moved base and writes no telemetry", () => {
  const f = commandFixture();
  try {
    let result = f.run("merge-pr.ts", ["7", "--check-only"]);
    expect(result.exitCode).toBe(0);
    expect(
      f.calls().some((args) => args[1] === "pr" && args[2] === "merge")
    ).toBe(false);
    f.config.baseOid = "1111111111111111111111111111111111111111";
    result = f.run("merge-pr.ts", ["7"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("base moved");
    expect(
      f.calls().some((args) => args[1] === "pr" && args[2] === "merge")
    ).toBe(false);
    f.config.baseOid = f.git("rev-parse", "main");
    expect(f.run("merge-pr.ts", ["7"]).exitCode).toBe(0);
    expect(
      f.calls().find((args) => args[1] === "pr" && args[2] === "merge")
    ).toContain(f.head);
    expect(
      f.calls().some((args) => args.some((arg) => arg.includes("log.ts")))
    ).toBe(false);
  } finally {
    f.cleanup();
  }
}, 30_000);

test("close command rejects unknown flags and --no-fetch", () => {
  const f = commandFixture();
  try {
    expect(
      f.run("close-epic.ts", ["7000", "--no-fetch", "--check-only"]).exitCode
    ).toBe(2);
    expect(f.run("close-epic.ts", ["7000", "--unknown"]).exitCode).toBe(2);
  } finally {
    f.cleanup();
  }
}, 30_000);

test("close command checks proof, keeps check-only read-only and closes with evidence", () => {
  const f = commandFixture();
  try {
    const checked = f.run("close-epic.ts", ["7000", "--check-only"]);
    expect(checked.exitCode).toBe(0);
    expect(f.calls().some((a) => a[1] === "issue" && a[2] === "close")).toBe(
      false
    );
    expect(f.run("close-epic.ts", ["7000"]).exitCode).toBe(0);
    expect(
      f
        .calls()
        .find((a) => a[1] === "issue" && a[2] === "close")
        ?.join()
    ).toContain("Closure evidence");
    f.config.issue.body = "- [x] no proof";
    expect(f.run("close-epic.ts", ["7000"]).exitCode).toBe(1);
    expect(
      f.calls().filter((a) => a[1] === "issue" && a[2] === "close")
    ).toHaveLength(1);
  } finally {
    f.cleanup();
  }
}, 30_000);

test("merge-door-retirement-tree: missing and corrupt retirement metadata are listed refusals", () => {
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
      const result = f.run("merge-pr.ts", ["7"]);
      expect(result.stderr.toString()).toContain("Refusing to merge");
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).not.toContain("at checkRetiringMerge");
    }
    expect(
      f.calls().some((args) => args[1] === "pr" && args[2] === "merge")
    ).toBe(false);
  } finally {
    f.cleanup();
  }
}, 30_000);
