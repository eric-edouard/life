import { describe, expect, it, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { closureEvidenceOf, evidenceReaderOf } from "../doors/closure-evidence";
import { baseFetchOf } from "../doors/door-helpers";
import { checkPrForMerge } from "../doors/merge-pr";
import {
  BASE,
  fixture,
  focusedReviewOf,
  HEAD,
  isDoorMerge,
  makeCommandHarness,
} from "./door-hardening-fixture.test";
import {
  checkRetiring,
  checkRetiringMerge,
  mergedTreeOf,
  parseRetiringList,
  readRetiringAt,
  runGitGrep,
} from "./retiring";

const review = focusedReviewOf();
const check = (body: string) =>
  checkPrForMerge({
    baseOid: BASE,
    baseRefName: "production",
    body,
    files: ["apps/a.ts"],
    headRefOid: HEAD,
    isOpenIssue: (id) => id !== "7001",
    mergeBaseOid: BASE,
  });

test("merge-door-markdown-hardening: unresolved findings survive optional metadata", () => {
  for (const marker of ["-", "1."]) {
    expect(
      check(`${review}\n## Follow-ups\n${marker} **P1**: broken check`).join(
        ","
      )
    ).toContain("unresolved blocking finding");
    expect(check(`## Follow-ups\n${marker} **Later**: polish #7001`)).toEqual(
      []
    );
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
      ).join(",")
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
    expect(broad().join(",")).toContain("without the same decrease");
    f.write("tools/moved.ts", "removed\n");
    f.write("root-moved.ts", "retiredToken\n");
    tree = mergedTreeOf(base, f.commit(), f.dir);
    expect(broad().join(",")).toContain("without the same decrease");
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
    f.git("checkout", "production");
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
      ).errors.join(",")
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
    // Epics close on main, where reviewed work lands.
    f.git("branch", "main", "production");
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
        ?.join(",")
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
    const [, ...args] = baseFetchOf("production");
    remote.git("-C", clone, ...args);
    expect(
      remote.git(
        "-C",
        clone,
        "rev-parse",
        "--verify",
        "-q",
        "origin/production"
      )
    ).toBe(first);
    remote.write("a", "2\n");
    const second = remote.commit();
    remote.git("-C", clone, ...args);
    expect(
      remote.git(
        "-C",
        clone,
        "rev-parse",
        "--verify",
        "-q",
        "origin/production"
      )
    ).toBe(second);
    remote.git("reset", "--hard", first);
    remote.write("a", "3\n");
    const rebased = remote.commit();
    remote.git("-C", clone, ...args);
    expect(
      remote.git(
        "-C",
        clone,
        "rev-parse",
        "--verify",
        "-q",
        "origin/production"
      )
    ).toBe(rebased);
  } finally {
    rmSync(dir, { force: true, recursive: true });
    remote.cleanup();
  }
});

const MERGE_TIMEOUT_MS = 30_000;

describe("credits", (): void => {
  it(
    "names the PR's other commit authors in the squash, not its opener",
    async (): Promise<void> => {
      const f = commandFixture();
      try {
        Object.assign(f.config, {
          commitAuthors: [
            { id: 1, login: "opener", name: "Opener" },
            { id: 2, login: "someone", name: "Some One" },
            { id: null, login: null, name: "No Account" },
          ],
        });
        Object.assign(f.config.pr, { author: { login: "opener" } });
        const result = await f.run("merge-pr.ts", ["7"]);
        expect(result.exitCode).toBe(0);
        const message = f
          .calls()
          .find(isDoorMerge)
          ?.find((a) => a.startsWith("commit_message="));
        expect(message?.split("\n").slice(-2)).toStrictEqual([
          "Co-authored-by: someone <2+someone@users.noreply.github.com>",
          "Also-by: No Account",
        ]);
        expect(message).not.toContain("opener");
      } finally {
        f.cleanup();
      }
    },
    MERGE_TIMEOUT_MS
  );
});

describe("post-merge lost-response CLI reconciliation", (): void => {
  it(
    "reconciles a lost response without blind retries even after main advances",
    async (): Promise<void> => {
      const f = commandFixture();
      try {
        Object.assign(f.config, {
          advanceMainAfterMerge: true,
          mergeExit: 1,
          mergeLanded: true,
          mergeStderr: "HTTP 429 Too Many Requests",
        });
        const result = await f.run("merge-pr.ts", ["7"]);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain("Verified remote squash");
        expect(f.calls().filter(isDoorMerge)).toHaveLength(1);
      } finally {
        f.cleanup();
      }
    },
    MERGE_TIMEOUT_MS
  );
});
