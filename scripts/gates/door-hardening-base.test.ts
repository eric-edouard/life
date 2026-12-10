import { expect, test } from "bun:test";
import { recordPassed } from "./check-trees";
import { isDoorMerge, makeCommandHarness } from "./door-hardening-fixture.test";

const commandFixture = makeCommandHarness();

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
