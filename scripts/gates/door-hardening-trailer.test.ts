import { describe, expect, it } from "bun:test";
import { isDoorMerge, makeCommandHarness } from "./door-hardening-fixture.test";

describe("merge authorization", () => {
  // Regression case: door-merge-trailer
  it("records the reviewed head in the merge trailer without telemetry", async (): Promise<void> => {
    const f: ReturnType<ReturnType<typeof makeCommandHarness>> =
      makeCommandHarness()();
    try {
      expect((await f.run("merge-pr.ts", ["7"])).exitCode).toBe(0);
      const call = f.calls().find(isDoorMerge) ?? [];
      expect(call).toContain(`sha=${f.head}`);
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
  });
});
