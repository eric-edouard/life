import { describe, expect, it } from "bun:test";

import { z } from "zod";

import { runCheck, TEST_TIMEOUT_MS } from "./check-logger-fixture";

const v2EventSchema = z.looseObject({
  attemptId: z.string(),
  checkoutKey: z.string(),
  eventKind: z.string(),
  id: z.string(),
  result: z.string().optional(),
  stepKind: z.string().optional(),
  version: z.number(),
});

const summarizeV2Preflight = (
  raw: string
): {
  attemptCount: number;
  hasFinish: boolean;
  hasPreflightStep: boolean;
  hasStart: boolean;
  uniqueIds: boolean;
} => {
  const events = raw
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => v2EventSchema.parse(JSON.parse(line)));
  return {
    attemptCount: new Set(events.map((e) => e.attemptId)).size,
    hasFinish: events.some(
      (e) => e.eventKind === "finish" && e.result === "preflight_failed"
    ),
    hasPreflightStep: events.some(
      (e) => e.eventKind === "step" && e.stepKind === "preflight"
    ),
    hasStart: events.some((e) => e.eventKind === "start"),
    uniqueIds: new Set(events.map((e) => e.id)).size === events.length,
  };
};

describe("gate logger v2 lifecycle", () => {
  it(
    "emits v2 start, preflight step and preflight_failed finish into isolated outbox-v2 without leaking private values",
    async (): Promise<void> => {
      const run = await runCheck({ mode: "preflight", v2Logger: "fixture" });
      expect(run.exit).toBe(1);
      expect(summarizeV2Preflight(run.v2Calls)).toStrictEqual({
        attemptCount: 1,
        hasFinish: true,
        hasPreflightStep: true,
        hasStart: true,
        uniqueIds: true,
      });
      expect(run.v2Calls).not.toContain("fixture-thread-id");
      expect(run.v2Calls).not.toContain("parent-value");
      expect(run.v2Calls).not.toContain("dotenv-value");
    },
    TEST_TIMEOUT_MS
  );
});
