import { expect, test } from "bun:test";
import { isDoorMerge, makeCommandHarness } from "./door-hardening-fixture.test";

const commandFixture = makeCommandHarness();

// Regression case: merge-door-retirement-tree
test("merge-door-retirement-tree: merge command refuses a moved base and writes no telemetry", async () => {
  const f = commandFixture();
  try {
    let result = await f.run("merge-pr.ts", ["7", "--check-only"]);
    expect(result.exitCode).toBe(0);
    expect(f.calls().some(isDoorMerge)).toBe(false);
    f.config.baseOid = "1111111111111111111111111111111111111111";
    result = await f.run("merge-pr.ts", ["7"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("base moved");
    expect(f.calls().some(isDoorMerge)).toBe(false);
    f.config.baseOid = f.git("rev-parse", "main");
    expect((await f.run("merge-pr.ts", ["7"])).exitCode).toBe(0);
    const call = f.calls().find(isDoorMerge) ?? [];
    expect(call).toContain(`sha=${f.head}`);
    // regression case: door-merge-trailer
    expect(call.find((a) => a.startsWith("commit_message="))).toMatch(
      new RegExp(
        `^commit_message=Merged-through-door: ${f.head} ([0-9a-f]{40}|none)$`
      )
    );
    expect(
      f.calls().some((args) => args.some((arg) => arg.includes("log.ts")))
    ).toBe(false);
  } finally {
    f.cleanup();
  }
}, 30_000);
