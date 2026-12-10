import { expect, test } from "bun:test";
import { recordPassed } from "./check-trees";
import {
  HEAD,
  makeCommandHarness,
  verdict,
} from "./door-hardening-fixture.test";

const commandFixture = makeCommandHarness();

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
