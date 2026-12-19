import { describe, expect, it } from "bun:test";

import { exec } from "@life/server/src/core/proc";

import { INTERRUPTED_CHECK, isInterruptedStep } from "./check-interruption";
import {
  runCheck,
  TEST_TIMEOUT_MS,
  testFailures,
} from "./check-logger-fixture";

testFailures("preflight");

describe("promotion preflight interruption", () => {
  it.each([
    { mode: "interrupted", isPromotion: true, code: INTERRUPTED_CHECK },
    { mode: "interrupted", isPromotion: false, code: 1 },
    { mode: "interrupted-finding", isPromotion: true, code: 1 },
    { mode: "interrupted-mixed", isPromotion: true, code: 1 },
    { mode: "exit-code", isPromotion: true, code: 1 },
  ])(
    "$mode with promotion=$isPromotion",
    async (scenario) => {
      const run = await runCheck(scenario);
      expect(run.exit).toBe(scenario.code);
      expect(run.stderr).toContain("preflight lint failed");
    },
    TEST_TIMEOUT_MS
  );
  it("observes the signal on a real preflight timeout", async () => {
    const result = await exec(["sleep", "5"], { timeout: 100 });
    expect(result.timedOut).toBe(true);
    expect(
      isInterruptedStep("naming retirement", result.killed, result.stderr)
    ).toBe(true);
  });
});
