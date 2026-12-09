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
import { checkPrForMerge, logMergeReview } from "./merge-pr";
import {
  checkRetiring,
  checkRetiringDrops,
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
    expect(check(`${verdict}\n${label}`).join()).toContain(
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
  const commit = () => {
    git("add", ".");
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
test("merge-door-retirement-tree: merged-tree counts reject lowered metadata and moves, allow deletion with docs, fail on conflicts", () => {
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
    f.write("packages/moved.ts", "retiredToken\n");
    const moved = f.commit();
    tree = mergedTreeOf(base, moved, f.dir);
    const broad = () =>
      checkRetiringDrops(old, next, (args, side) =>
        runGitGrep(args, { cwd: f.dir, ref: side === "base" ? base : tree })
      );
    expect(
      checkRetiring(next, (args) => runGitGrep(args, { cwd: f.dir, ref: tree }))
    ).toEqual([]);
    expect(broad().join()).toContain("without the same decrease");
    f.write("packages/moved.ts", "removed\n");
    f.write("docs/plan.md", "We deleted retiredToken.\n");
    f.write("packages/ignored.test.ts", "retiredToken\n");
    tree = mergedTreeOf(base, f.commit(), f.dir);
    expect(broad()).toEqual([]);
    const docsOnly = { args: ["retiredToken", "docs"], issue: 7001, max: 1 };
    expect(
      checkRetiringDrops([docsOnly], [{ ...docsOnly, max: 0 }], () => ({
        matches: [],
      }))
    ).toEqual([]);
    expect(() => readRetiringAt("bad-reference", f.dir)).toThrow("cannot read");
    f.git("checkout", "main");
    f.write("apps/a.ts", "conflict\n");
    const advanced = f.commit();
    expect(() => mergedTreeOf(advanced, moved, f.dir)).toThrow(
      "base and head conflict"
    );
    expect(
      checkRetiringDrops(old, next, () => ({
        error: "failed",
        matches: [],
      })).join()
    ).toContain("search failed");
  } finally {
    f.cleanup();
  }
});

// Regression case: close-door-box-evidence
test("close-door-box-evidence: ticked boxes map to proofs including same-epic comments; no reference refuses", () => {
  const comment =
    "https://github.com/example/repo/issues/7000#issuecomment-123";
  const result = closureEvidenceOf(
    `- [x] Code (#7001)\n- [x] Owner approval (${comment})`,
    (reference) => {
      if (reference === "#7001") {
        return "https://github.com/example/repo/pull/7001";
      }
      return reference === comment ? comment : undefined;
    }
  );
  expect(result.errors).toEqual([]);
  expect(result.comment).toContain(comment);
  expect(result.comment).toContain("pull/7001");
  expect(
    closureEvidenceOf("- [x] No proof", () => undefined).errors
  ).toHaveLength(1);
  expect(
    closureEvidenceOf("- [x] Still open #7001", () => undefined).errors
  ).toHaveLength(1);
  expect(
    closureEvidenceOf("```md\n- [x] Example\n```", () => undefined).errors
  ).toEqual([]);
  expect(
    evidenceReaderOf(
      "example/repo",
      "7000"
    )("https://github.com/example/repo/issues/7001#issuecomment-123")
  ).toBeUndefined();
});

// Regression case: merge-door-reviewer-telemetry
test("merge-door-reviewer-telemetry: telemetry logs reviewer once; absent logger warns without throwing", () => {
  const f = fixture();
  try {
    const output = join(f.dir, "events.jsonl");
    const logger = join(f.dir, "logger.ts");
    f.write(
      "logger.ts",
      `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(output)}, JSON.stringify(process.argv.slice(2)) + "\\n");`
    );
    expect(
      logMergeReview(verdict, "https://github.com/example/repo/pull/7", logger)
    ).toBeUndefined();
    const lines = readFileSync(output, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "[]")).toContain("example/model");
    expect(logMergeReview(verdict, "pr", join(f.dir, "absent.ts"))).toContain(
      "Merge succeeded"
    );
  } finally {
    f.cleanup();
  }
});

test("close-door-box-evidence: same-epic comment resolves and open/unmerged references refuse", () => {
  const url = "https://github.com/example/repo/issues/7000#issuecomment-123";
  const read = (path: string) => {
    if (path.includes("comments")) {
      return {
        html_url: url,
        issue_url: "https://api.github.com/repos/example/repo/issues/7000",
      };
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
  expect(resolve(url)).toBe(url);
  expect(resolve("#7001")).toBeUndefined();
  expect(resolve("#7002")).toContain("issues/7002");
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
    closedIssues: [] as Record<string, unknown>[],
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
    mergedPrs: [] as Record<string, unknown>[],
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
elif args[0] == "issue" and args[1] in ("close", "reopen"): print("done")
elif args[0] == "api" and "search/issues" in args: print(json.dumps([{"total_count": 1, "incomplete_results": False, "items": c["closedIssues"] if any("is:issue" in x for x in args) else c["mergedPrs"]}]))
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
          LIFE_TOOLS_STATE: join(f.dir, "tools-state"),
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

// Regression case: merge-door-reviewer-telemetry
// Regression case: merge-door-retirement-tree
test("merge command checks merged tree and logs only after a successful merge", () => {
  const f = commandFixture();
  try {
    f.write(
      ".agents/skills/golden-rule/log.ts",
      'import { appendFileSync } from "node:fs"; appendFileSync(process.env.HOME + "/telemetry.jsonl", JSON.stringify(process.argv.slice(2)) + "\\n");'
    );
    let result = f.run("merge-pr.ts", ["7", "--check-only"]);
    expect(result.exitCode).toBe(0);
    expect(
      f.calls().some((a) => a[0] === "gh" && a[1] === "pr" && a[2] === "merge")
    ).toBe(false);
    result = f.run("merge-pr.ts", ["7"]);
    expect(result.exitCode).toBe(0);
    const events = readFileSync(join(f.dir, "telemetry.jsonl"), "utf8")
      .trim()
      .split("\n");
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0] ?? "[]")).toContain("example/model");
    expect(f.calls().find((a) => a[2] === "merge")).toContain(f.head);
    f.config.mergeExit = 1;
    expect(f.run("merge-pr.ts", ["7"]).exitCode).toBe(1);
    expect(
      readFileSync(join(f.dir, "telemetry.jsonl"), "utf8").trim().split("\n")
    ).toHaveLength(1);
    expect(
      f.calls().filter((a) => a[0] === "git" && a[1] === "fetch")
    ).toHaveLength(3);
    expect(f.calls().some((a) => a[0] === "git" && a[1] === "merge-tree")).toBe(
      true
    );
  } finally {
    f.cleanup();
  }
});

test("close command rejects unknown flags and --no-fetch; check-only never closes", () => {
  const f = commandFixture();
  try {
    expect(
      f.run("close-epic.ts", ["7000", "--no-fetch", "--check-only"]).exitCode
    ).toBe(2);
    expect(f.run("close-epic.ts", ["7000", "--unknown"]).exitCode).toBe(2);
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
});

test("door-sweep-hand-closed: command persists duplicate suppression and only reopens COMPLETED", () => {
  const f = commandFixture();
  try {
    f.config.closedIssues = [
      {
        body: "- [ ] unfinished",
        html_url: "https://github.com/example/repo/issues/7000",
        number: 7000,
        state_reason: "completed",
      },
      {
        body: "- [ ] abandoned",
        html_url: "https://github.com/example/repo/issues/7001",
        number: 7001,
        state_reason: "not_planned",
      },
    ];
    f.config.mergedPrs = [
      {
        body: "missing verdict",
        html_url: "https://github.com/example/repo/pull/7",
        number: 7,
      },
    ];
    let result = f.run("door-sweep.ts");
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain("Merged without");
    expect(
      f
        .calls()
        .filter((a) => a[1] === "issue" && a[2] === "reopen")
        .map((a) => a[3])
    ).toEqual(["7000"]);
    f.config.closedIssues = [];
    result = f.run("door-sweep.ts");
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).not.toContain("Merged without");
    expect(
      f.calls().filter((a) => a[0] === "git" && a[1] === "fetch")
    ).toHaveLength(2);
  } finally {
    f.cleanup();
  }
});
