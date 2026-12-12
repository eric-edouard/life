import { expect, test } from "bun:test";
import {
  HEAD,
  isDoorMerge,
  makeCommandHarness,
  verdict,
} from "./door-hardening-fixture.test";

const commandFixture = makeCommandHarness();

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
