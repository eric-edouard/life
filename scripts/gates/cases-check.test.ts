import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { execSyncResult } from "../shared/script-cli";
import { checkOwnerCases } from "./cases-check";

interface Fixture {
  commit: (message: string) => string;
  ownerDataDir: string;
  repoRoot: string;
  setOriginMain: (ref?: string) => void;
  writeCase: (id: string, body: Record<string, unknown>) => void;
  writeDataFile: (rel: string, content: string) => void;
  writeRepoFile: (rel: string, content: string) => void;
  [Symbol.dispose]: () => void;
}

const git = (cwd: string, args: string[]): string => {
  const res = execSyncResult(["git", ...args], { cwd });
  if (res.code !== 0) {
    throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
  }
  return res.stdout.trim();
};

const makeFixture = (): Fixture => {
  const base = mkdtempSync(join(tmpdir(), "cases-check-test-"));
  const repoRoot = join(base, "repo");
  const ownerDataDir = join(base, "data");
  mkdirSync(repoRoot, { recursive: true });
  mkdirSync(join(ownerDataDir, "docs/evals/cases"), { recursive: true });
  mkdirSync(join(ownerDataDir, "docs/evals/audits"), { recursive: true });
  git(repoRoot, ["init", "-q", "-b", "main"]);
  git(repoRoot, ["config", "user.name", "Test"]);
  git(repoRoot, ["config", "user.email", "test@example.com"]);

  const writeRepoFile = (rel: string, content: string): void => {
    const full = join(repoRoot, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  const writeDataFile = (rel: string, content: string): void => {
    const full = join(ownerDataDir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  const writeCase = (id: string, body: Record<string, unknown>): void => {
    writeDataFile(
      `docs/evals/cases/${id}.json`,
      JSON.stringify(
        {
          audit: `docs/evals/audits/${id}.md`,
          check: `apps/server/src/example.test.ts`,
          class: ["C"],
          evidence: { note: "synthetic" },
          expected: "passes",
          mustNot: "fails",
          status: "test",
          why: "regression",
          ...body,
        },
        null,
        2
      )
    );
  };
  const commit = (message: string): string => {
    git(repoRoot, ["add", "-A"]);
    git(repoRoot, ["commit", "-q", "-m", message]);
    return git(repoRoot, ["rev-parse", "HEAD"]);
  };
  const setOriginMain = (ref = "HEAD"): void => {
    git(repoRoot, ["update-ref", "refs/remotes/origin/main", ref]);
  };

  writeRepoFile("README.md", "init\n");
  commit("init");
  setOriginMain();

  return {
    commit,
    ownerDataDir,
    repoRoot,
    setOriginMain,
    writeCase,
    writeDataFile,
    writeRepoFile,
    [Symbol.dispose]: (): void => {
      rmSync(base, { force: true, recursive: true });
    },
  };
};

describe("cases-check post-snapshot promotion deferral", () => {
  it("never defers on ordinary non-promotion runs even when HEAD is behind origin/main", async () => {
    using f = makeFixture();
    const snap = git(f.repoRoot, ["rev-parse", "HEAD"]);
    f.writeRepoFile("apps/server/src/later.test.ts", "// post-snap-case\n");
    const mainHead = f.commit("add post-snap-case test");
    f.setOriginMain(mainHead);
    git(f.repoRoot, ["checkout", "-q", "--detach", snap]);
    f.writeDataFile("docs/evals/audits/post-snap-case.md", "audit\n");
    f.writeCase("post-snap-case", { check: "apps/server/src/later.test.ts" });

    const nonPromo = await checkOwnerCases({
      isPromotion: false,
      ownerDataDir: f.ownerDataDir,
      repoRoot: f.repoRoot,
    });
    expect(nonPromo.deferred).toStrictEqual([]);
    expect(nonPromo.problems).toHaveLength(1);
    expect(nonPromo.problems[0]).toContain("post-snap-case.json");
  });

  it("defers post-snapshot cases during promotion across direct, moved server, renamed Swift, and legacy paths", async () => {
    using f = makeFixture();
    f.writeRepoFile("apps/server/src/held.test.ts", "// held-case\n");
    const snap = f.commit("snapshot");
    f.writeDataFile("docs/evals/audits/held-case.md", "audit\n");
    f.writeCase("held-case", { check: "apps/server/src/held.test.ts" });

    // 1. Direct server path added after snapshot
    f.writeRepoFile("apps/server/src/direct.test.ts", "// direct-later\n");
    // 2. Moved server test added after snapshot
    f.writeRepoFile("apps/server/src/moved-here.test.ts", "// moved-server\n");
    // 3. Renamed Swift test added after snapshot
    f.writeRepoFile(
      "apps/ios/Kit/Tests/RenamedFeatureTests.swift",
      "// Regression case: renamed-swift\n@Test\nfunc renamedSwift() {}\n"
    );
    // 4. Legacy path normalized to apps/voice-quiet/Tests/
    f.writeRepoFile(
      "apps/voice-quiet/Tests/QuietTests.swift",
      "// legacy-quiet\n"
    );
    const mainHead = f.commit("post-snapshot tests");
    f.setOriginMain(mainHead);
    git(f.repoRoot, ["checkout", "-q", "--detach", snap]);

    for (const [id, check] of [
      ["direct-later", "apps/server/src/direct.test.ts"],
      ["moved-server", "apps/server/src/old-location.test.ts"],
      ["renamed-swift", "apps/ios/Kit/Tests/OriginalFeatureTests.swift"],
      ["legacy-quiet", "apps/mac-quiet/Tests/QuietTests.swift"],
    ] as const) {
      f.writeDataFile(`docs/evals/audits/${id}.md`, "audit\n");
      f.writeCase(id, { check });
    }

    const res = await checkOwnerCases({
      isPromotion: true,
      ownerDataDir: f.ownerDataDir,
      repoRoot: f.repoRoot,
    });
    expect(res.problems).toStrictEqual([]);
    expect(res.deferred.toSorted()).toStrictEqual([
      "direct-later.json",
      "legacy-quiet.json",
      "moved-server.json",
      "renamed-swift.json",
    ]);
  });

  it("refuses deferral when a test previously existed in HEAD history (direct, moved server, or renamed Swift)", async () => {
    using f = makeFixture();
    f.writeRepoFile("apps/server/src/old.test.ts", "// deleted-direct\n");
    f.writeRepoFile("apps/server/src/other.test.ts", "// deleted-moved\n");
    f.writeRepoFile(
      "apps/mac/Tests/OldMacTests.swift",
      "// Regression case: deleted-swift\n@Test\nfunc deletedSwift() {}\n"
    );
    const withTests = f.commit("had tests");
    // Main still has them (e.g. reverted or restored later on main)
    f.setOriginMain(withTests);
    // Snapshot deleted them
    f.writeRepoFile("apps/server/src/old.test.ts", "// gone\n");
    f.writeRepoFile("apps/server/src/other.test.ts", "// gone\n");
    f.writeRepoFile("apps/mac/Tests/OldMacTests.swift", "// gone\n");
    f.commit("deleted tests");

    for (const [id, check] of [
      ["deleted-direct", "apps/server/src/old.test.ts"],
      ["deleted-moved", "apps/server/src/new-place.test.ts"],
      ["deleted-swift", "apps/mac/Tests/NewMacTests.swift"],
    ] as const) {
      f.writeDataFile(`docs/evals/audits/${id}.md`, "audit\n");
      f.writeCase(id, { check });
    }

    const res = await checkOwnerCases({
      isPromotion: true,
      ownerDataDir: f.ownerDataDir,
      repoRoot: f.repoRoot,
    });
    expect(res.deferred).toStrictEqual([]);
    expect(res.problems).toHaveLength(3);
  });

  it("rejects unsupported test paths, keeps audit validation independent, and checks pending/facts/scenario/malformed", async () => {
    using f = makeFixture();
    const snap = git(f.repoRoot, ["rev-parse", "HEAD"]);
    f.writeRepoFile("docs/note.md", "unsupported-path\n");
    f.writeRepoFile("apps/server/src/no-audit.test.ts", "// no-audit-case\n");
    const mainHead = f.commit("later");
    f.setOriginMain(mainHead);
    git(f.repoRoot, ["checkout", "-q", "--detach", snap]);

    // Unsupported path on main
    f.writeDataFile("docs/evals/audits/unsupported-path.md", "audit\n");
    f.writeCase("unsupported-path", { check: "docs/note.md" });
    // Path traversal
    f.writeDataFile("docs/evals/audits/escape-path.md", "audit\n");
    f.writeCase("escape-path", { check: "apps/server/src/../escape.test.ts" });
    // Post-snapshot test whose audit file is missing (test defers, audit still fails)
    f.writeCase("no-audit-case", { check: "apps/server/src/no-audit.test.ts" });
    // Valid pending case (check: null)
    f.writeDataFile("docs/evals/audits/pending-ok.md", "audit\n");
    f.writeCase("pending-ok", { check: null, status: "pending" });
    // Missing facts file
    f.writeDataFile("docs/evals/audits/missing-facts.md", "audit\n");
    f.writeCase("missing-facts", {
      check: "docs/evals/facts/nope.json",
      status: "facts",
    });
    // Valid scenario case
    f.writeDataFile("docs/evals/audits/scenario-ok.md", "audit\n");
    f.writeCase("scenario-ok", {
      check: "docs/evals/scenarios/s1.md",
      status: "scenario",
    });
    // Malformed JSON
    f.writeDataFile("docs/evals/cases/broken.json", "{not-json");

    const res = await checkOwnerCases({
      isPromotion: true,
      ownerDataDir: f.ownerDataDir,
      repoRoot: f.repoRoot,
    });
    expect(res.deferred).toStrictEqual(["no-audit-case.json"]);
    expect(res.problems).toContain(
      "no-audit-case.json: its audit file is missing"
    );
    expect(
      res.problems.some((p) => p.startsWith("unsupported-path.json:"))
    ).toBe(true);
    expect(res.problems.some((p) => p.startsWith("escape-path.json:"))).toBe(
      true
    );
    expect(res.problems.some((p) => p.startsWith("missing-facts.json:"))).toBe(
      true
    );
    expect(res.problems).toContain("broken.json: not JSON");
    expect(res.problems.some((p) => p.startsWith("pending-ok.json:"))).toBe(
      false
    );
    expect(res.problems.some((p) => p.startsWith("scenario-ok.json:"))).toBe(
      false
    );
  });

  it("fails closed when git show fails even if a sibling or moved fallback would otherwise match", async () => {
    using f = makeFixture();
    const snap = git(f.repoRoot, ["rev-parse", "HEAD"]);
    // Swift file exists on main WITHOUT the id, while a sibling Swift test DOES have the marker.
    f.writeRepoFile("apps/ios/Kit/Tests/OriginalTests.swift", "// no marker\n");
    f.writeRepoFile(
      "apps/ios/Kit/Tests/SiblingTests.swift",
      "// Regression case: swift-show-err\n@Test\nfunc swiftErr() {}\n"
    );
    // Server file exists on main WITHOUT the id, while another server test DOES have the id.
    f.writeRepoFile("apps/server/src/original.test.ts", "// no marker\n");
    f.writeRepoFile("apps/server/src/other.test.ts", "// server-show-err\n");
    const mainHead = f.commit("later");
    f.setOriginMain(mainHead);
    git(f.repoRoot, ["checkout", "-q", "--detach", snap]);

    for (const [id, check] of [
      ["swift-show-err", "apps/ios/Kit/Tests/OriginalTests.swift"],
      ["server-show-err", "apps/server/src/original.test.ts"],
    ] as const) {
      f.writeDataFile(`docs/evals/audits/${id}.md`, "audit\n");
      f.writeCase(id, { check });
    }

    const res = await checkOwnerCases({
      isPromotion: true,
      ownerDataDir: f.ownerDataDir,
      repoRoot: f.repoRoot,
      runGit: (args) => {
        if (args[0] === "show") {
          return { ok: false, stdout: "" };
        }
        const out = execSyncResult(["git", ...args], { cwd: f.repoRoot });
        return {
          ok: out.code === 0 && out.killed === undefined,
          stdout: out.stdout,
        };
      },
    });
    expect(res.deferred).toStrictEqual([]);
    expect(res.problems).toHaveLength(2);
  });

  it("fails closed on shallow repositories", async () => {
    using f = makeFixture();
    const snap = git(f.repoRoot, ["rev-parse", "HEAD"]);
    f.writeRepoFile("apps/server/src/later.test.ts", "// shallow-case\n");
    const mainHead = f.commit("later");
    f.setOriginMain(mainHead);
    git(f.repoRoot, ["branch", "snap-branch", snap]);
    f.writeDataFile("docs/evals/audits/shallow-case.md", "audit\n");
    f.writeCase("shallow-case", { check: "apps/server/src/later.test.ts" });

    const shallowRoot = mkdtempSync(join(tmpdir(), "cases-shallow-"));
    try {
      git(shallowRoot, [
        "clone",
        "-q",
        "--depth=1",
        "--branch",
        "snap-branch",
        `file://${f.repoRoot}`,
        shallowRoot,
      ]);
      git(shallowRoot, ["fetch", "-q", "--depth=1", "origin", "main"]);
      git(shallowRoot, [
        "update-ref",
        "refs/remotes/origin/main",
        "FETCH_HEAD",
      ]);

      const res = await checkOwnerCases({
        isPromotion: true,
        ownerDataDir: f.ownerDataDir,
        repoRoot: shallowRoot,
      });
      expect(res.deferred).toStrictEqual([]);
      expect(res.problems).toHaveLength(1);
    } finally {
      rmSync(shallowRoot, { force: true, recursive: true });
    }
  });
});
