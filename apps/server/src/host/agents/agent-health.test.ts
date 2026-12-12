import { afterAll, expect, setSystemTime, test } from "bun:test";
import { HOUR, MIN } from "../../core/clock";
import type { HealthFacts } from "./agent-health";
import { agentHealthOf, agentServiceHealthOf } from "./agent-health";

// The agents' health on made-up facts: the 22 Nov 2026 case (a session held open in a second Claude app for hours while
// its wakes queued) is broken, said in plain words; a quiet agent is fine.

const NOT_LISTENING = /^Not listening: /;
const NOW = Date.UTC(2026, 10, 22, 12, 0);
setSystemTime(new Date(NOW));
const ago = (ms: number) => new Date(NOW - ms).toISOString();
afterAll(() => setSystemTime());

const fine: HealthFacts = {
  amber: [],
  app: { inGroup: true, listed: true },
  failedInARow: 0,
  fellBack: null,
  notStarted: null,
  runtime: "claude",
  runtimeBlock: null,
  sessionOpenIn: null,
  sessionOpenSince: null,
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

test("held open in his Claude app for 11 hours with wakes queued is broken; a short hold with none queued needs attention", () => {
  const held = {
    ...fine,
    amber: ["session open in your Claude app"],
    sessionOpenIn: "claude_app" as const,
    sessionOpenSince: ago(11 * HOUR),
  };
  const broken = agentHealthOf({ ...held, waitingSince: ago(10 * HOUR) }, NOW);
  expect(broken.verdict).toBe("broken");
  expect(broken.why).toHaveLength(1);
  expect(broken.why[0]).toStartWith("Open in your Claude app since ");
  expect(agentHealthOf(held, NOW).verdict).toBe("attention");
});

test("not listening, a blocked runtime, three failures, not in its group: each said once, broken first", () => {
  expect(
    agentHealthOf({ ...fine, waitingSince: ago(45 * MIN) }, NOW).verdict
  ).toBe("attention");
  const h = agentHealthOf(
    {
      ...fine,
      amber: ["last turn failed", "default wait"],
      app: { inGroup: false, listed: true },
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
    "Not in the Life Agents group of your Claude app.",
  ]);
});

test("an agent that fell back to pi works, and says why once in its health: attention, never broken", () => {
  expect(
    agentHealthOf(
      {
        ...fine,
        app: null,
        fellBack: "claude can't run (claude is not signed in)",
        runtime: "pi",
      },
      NOW
    )
  ).toEqual({
    verdict: "attention",
    why: ["Runs on pi: claude can't run (claude is not signed in)."],
  });
});

test("the agent service: off, a standing role missing, the plugin off", () => {
  expect(
    agentServiceHealthOf({ desk: "off", helper: "running", missingRoles: [] })
      .verdict
  ).toBe("broken");
  expect(
    agentServiceHealthOf({
      desk: "ok",
      helper: "running",
      isPluginOn: false,
      missingRoles: ["caretaker"],
    })
  ).toEqual({
    verdict: "broken",
    why: [
      "No caretaker: your complaints have no one to fix them.",
      "The Life plugin is off in Claude Code: an agent's session you open by hand has no send guard.",
    ],
  });
  expect(
    agentServiceHealthOf({ desk: "ok", helper: "running", missingRoles: [] })
  ).toEqual({ verdict: "fine", why: [] });
});

test("a Claude session his app does not list is no fault: it reaches his app only when he continues it there", () => {
  expect(
    agentHealthOf({ ...fine, app: { inGroup: false, listed: false } }, NOW)
  ).toMatchObject({ verdict: "fine" });
});
