import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closureEvidenceOf, evidenceReaderOf } from "../doors/closure-evidence";
import { baseFetchOf } from "../doors/door-helpers";
import { checkPrForMerge } from "../doors/merge-pr";
import { recordPassed } from "./check-trees";
import {
  checkRetiring,
  checkRetiringMerge,
  mergedTreeOf,
  parseRetiringList,
  readRetiringAt,
  runGitGrep,
} from "./retiring";
import {
  fixture,
  HEAD,
  isDoorMerge,
  makeCommandHarness,
  verdict,
} from "./door-hardening-fixture.test";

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
    f.write("scripts/gates/retiring.json", JSON.stringify(old));
    f.write("apps/a.ts", "retiredToken\n");
    const base = f.commit();
    f.git("checkout", "-qb", "topic");
    f.write("scripts/gates/retiring.json", JSON.stringify(next));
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

const commandFixture = makeCommandHarness();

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
        f.git("rm", "scripts/gates/retiring.json");
      } else {
        f.write("scripts/gates/retiring.json", "{broken");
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
