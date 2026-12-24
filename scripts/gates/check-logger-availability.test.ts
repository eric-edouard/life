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

// Regression case: promotion-preflight-reruns-hosted (22 Dec 2026: a lint hosted CI had passed on the commit was
// killed at preflight's time limit twice, and the promotion escalated).
describe("promotion preflight", () => {
  it(
    "leaves a step the hosted run proved on the commit to that run",
    async (): Promise<void> => {
      const run = await runCheck({
        isPromotion: true,
        mode: "preflight",
        promotedGroups: "static,voice,application,apple",
      });
      expect(run.exit).toBe(0);
      expect(run.timings).not.toContain('"name":"lint"');
    },
    TEST_TIMEOUT_MS
  );

  it(
    "runs it when no hosted group proved it",
    async (): Promise<void> => {
      const run = await runCheck({ isPromotion: true, mode: "preflight" });
      expect(run.exit).toBe(1);
      expect(run.timings).toContain('"name":"lint"');
    },
    TEST_TIMEOUT_MS
  );
});
