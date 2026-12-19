import { describe, expect, it } from "bun:test";

import { runCheck, TEST_TIMEOUT_MS } from "./check-logger-fixture";

describe("gate logger availability", () => {
  it.each(["missing", "broken"] as const)(
    "keeps exit 1 with a %s logger",
    async (logger): Promise<void> => {
      const run = await runCheck({ mode: "fast-fail", logger });
      expect(run.exit).toBe(1);
      expect(run.stderr).not.toContain("logger-output");
      expect(run.calls).toBe("");
      expect(run.timings).toContain('"code":7,"name":"scrub"');
    },
    TEST_TIMEOUT_MS
  );

  it(
    "a successful non-production check keeps exit 0 and records success",
    async (): Promise<void> => {
      const run = await runCheck({ mode: "pass" });
      expect(run.exit).toBe(0);
      expect(run.calls).toContain('"code":0');
      expect(run.v2Calls).toBe("");
      expect(run.timings).toContain('"code":0,"name":"scrub"');
    },
    TEST_TIMEOUT_MS
  );
});
