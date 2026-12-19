import { expect, test as it } from "bun:test";

import { recordPassed } from "./check-trees";
import {
  BUILDER_SESSION,
  focusedReviewOf,
  isDoorMerge,
  makeCommandHarness,
} from "./door-hardening-fixture.test";

const commandFixture = makeCommandHarness();
type CommandRepo = ReturnType<typeof commandFixture>;

const commitOn = (
  f: CommandRepo,
  branch: string,
  path: string,
  content: string
): string => {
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
    `c\n\nAgent-Model: example/model\nAgent-Thread: ${BUILDER_SESSION}\nAgent-Step: build`
  );
  return f.git("rev-parse", "HEAD");
};

const rebaseOntoMovedMain = (f: CommandRepo): string => {
  f.config.baseOid = commitOn(f, "production", "apps/b.ts", "moved\n");
  f.git("checkout", "-q", "-B", "rebased", f.config.baseOid);
  f.git("cherry-pick", "--allow-empty", f.head);
  const rebased = f.git("rev-parse", "HEAD");
  recordPassed(f.dir, f.git("rev-parse", "HEAD^{tree}"), {
    full: true,
    base: f.config.baseOid,
  });
  f.git("update-ref", "refs/pull/7/head", rebased);
  f.config.pr.headRefOid = rebased;
  return rebased;
};

// Regression case: door-base-in-head. Individual head and session changes are covered in merge-pr.test.ts.
it("door-base-in-head: a clean cherry-pick needs current checks before landing", async () => {
  const f = commandFixture();
  const base = f.git("rev-parse", "production");
  const merged = () => f.calls().some(isDoorMerge);
  try {
    const rebased = rebaseOntoMovedMain(f);
    const stale = await f.run("merge-pr.ts", [
      "7",
      "--check-only",
      "--ignore-base",
    ]);
    expect(stale.exitCode).toBe(0);
    expect(merged()).toBe(false);

    f.config.pr.body = focusedReviewOf({
      base: f.config.baseOid,
      head: rebased,
      mergeBase: f.config.baseOid,
    });
    expect((await f.run("merge-pr.ts", ["7"])).exitCode).toBe(0);
    expect(merged()).toBe(true);
  } finally {
    f.git("checkout", "-qf", "production");
    f.git("update-ref", "refs/heads/production", base);
    f.git("branch", "-qD", "rebased");
    f.config.baseOid = base;
    f.config.pr.headRefOid = f.head;
    f.cleanup();
  }
}, 30_000);
