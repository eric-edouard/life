import { expect, test as it } from "bun:test";

import { recordPassed } from "./check-trees";
import {
  BUILDER_SESSION,
  focusedReviewOf,
  makeCommandHarness,
} from "./door-hardening-fixture.test";

const commandFixture = makeCommandHarness();

// Regression case: merge-door-whole-check: the door merges only a head whose tree passed the whole check.
it("merge-door-whole-check: the door refuses a head whose tree lacks matching check evidence", async () => {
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
      `d\n\nAgent-Model: example/model\nAgent-Thread: ${BUILDER_SESSION}\nAgent-Step: build`
    );
    const unchecked = f.git("rev-parse", "HEAD");
    f.git("update-ref", "refs/pull/7/head", unchecked);
    f.config.pr.headRefOid = unchecked;
    f.config.pr.body = focusedReviewOf({
      base: f.base,
      head: unchecked,
      mergeBase: f.base,
    });
    const result = await f.run("merge-pr.ts", ["7", "--check-only"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("lacks matching check evidence");
    recordPassed(f.dir, f.git("rev-parse", "HEAD^{tree}"), {
      full: true,
      base: f.base,
    });
    expect((await f.run("merge-pr.ts", ["7", "--check-only"])).exitCode).toBe(
      0
    );
  } finally {
    f.cleanup();
  }
}, 30_000);
