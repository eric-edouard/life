import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";

import { HOUR, MIN } from "../../core/clock";
import type { HealthFacts } from "./agent-health";
import { agentHealthOf, agentServiceHealthOf } from "./agent-health";

// The agents' health on made-up facts: an agent not listening, failing or blocked is said in plain words; a quiet agent is fine.

const NOT_LISTENING = /^Not listening: /;
const NOW = Date.UTC(2026, 10, 22, 12, 0);
const ago = (ms: number) => new Date(NOW - ms).toISOString();
beforeEach(() => setSystemTime(new Date(NOW)));
afterEach(() => setSystemTime());

const fine: HealthFacts = {
  amber: [],
  cannotRun: null,
  failedInARow: 0,
  notStarted: null,
  runtime: "claude",
  runtimeBlock: null,
  status: "waiting",
  waitingSince: null,
};

test("a quiet agent is fine; stopped or ended agents are not judged", () => {
  expect(agentHealthOf(fine, NOW)).toEqual({ verdict: "fine", why: [] });
  expect(
    agentHealthOf({ ...fine, runtimeBlock: "x", status: "stopped" }, NOW)
      .verdict
  ).toBe("fine");
});

test("not listening, a blocked runtime, three failures: each said once, broken first", () => {
  expect(
    agentHealthOf({ ...fine, waitingSince: ago(45 * MIN) }, NOW).verdict
  ).toBe("attention");
  const h = agentHealthOf(
    {
      ...fine,
      amber: ["last turn failed", "default wait"],
      failedInARow: 3,
      runtimeBlock: "claude --version failed: 1",
      waitingSince: ago(3 * HOUR),
    },
    NOW
  );
  expect(h.verdict).toBe("broken");
  expect(h.why).toEqual([
    "claude can't run: claude --version failed: 1",
    "Its last 3 turns failed.",
    expect.stringMatching(NOT_LISTENING),
    "Its last turn ended without saying what it waits for.",
  ]);
});

test("the agent service: off, a standing role missing", () => {
  expect(
    agentServiceHealthOf({
      agentService: "off",
      helper: "running",
      missingRoles: [],
    }).verdict
  ).toBe("broken");
  expect(
    agentServiceHealthOf({
      agentService: "ok",
      helper: "running",
      missingRoles: ["main"],
    })
  ).toEqual({
    verdict: "broken",
    why: ["No main session: Ask Life can't answer."],
  });
  expect(
    agentServiceHealthOf({
      agentService: "ok",
      helper: "running",
      missingRoles: [],
    })
  ).toEqual({ verdict: "fine", why: [] });
});
