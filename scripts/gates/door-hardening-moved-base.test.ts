import { expect, it } from "bun:test";

import { isDoorMerge, makeCommandHarness } from "./door-hardening-fixture.test";

const TIMEOUT_MS = 30_000;
const commandFixture = makeCommandHarness();

// Regression case: merge-door-retirement-tree
it(
  "merge-door-retirement-tree: merge command refuses a moved base and writes no telemetry",
  async (): Promise<void> => {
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
      expect(
        f.calls().some((args) => args.some((arg) => arg.includes("log.ts")))
      ).toBe(false);
    } finally {
      f.cleanup();
    }
  },
  TIMEOUT_MS
);
