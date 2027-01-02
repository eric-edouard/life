import { describe, expect, test } from "bun:test";

import {
  newStaffingChoiceOf,
  oldStaffingChoice,
  simulateStaffing,
  type StaffedTurnEvent,
} from "./simulate-staffing";

describe("simulate-staffing", () => {
  test("new rule eliminates wait behind unrelated matters while serializing within an owned project", () => {
    const t0 = Date.parse("2027-01-01T10:00:00.000Z");
    const events: StaffedTurnEvent[] = [
      // Matter A (project alpha) starts at t=0, runs 120s on old worker agt_1.
      {
        arrivedAtMs: t0,
        cause: "event",
        durationMs: 120_000,
        id: "t1",
        matterId: "m_a",
        projects: ["alpha"],
        recordedAgentId: "agt_1",
      },
      // Unrelated matter B (no project) arrives at t=10s, runs 30s on same old worker agt_1.
      {
        arrivedAtMs: t0 + 10_000,
        cause: "answer",
        durationMs: 30_000,
        id: "t2",
        matterId: "m_b",
        projects: [],
        recordedAgentId: "agt_1",
      },
      // Same-project matter C (project alpha) arrives at t=20s, runs 40s on agt_1.
      {
        arrivedAtMs: t0 + 20_000,
        cause: "event",
        durationMs: 40_000,
        id: "t3",
        matterId: "m_c",
        projects: ["alpha"],
        recordedAgentId: "agt_1",
      },
    ];

    const oldSim = simulateStaffing(events, oldStaffingChoice);
    expect(oldSim.maxConcurrentTurns).toBe(1);
    expect(oldSim.waitBehindUnrelated.count).toBeGreaterThan(0);
    expect(oldSim.waitBehindUnrelated.maxSec).toBeGreaterThanOrEqual(110);

    const newSim = simulateStaffing(
      events,
      newStaffingChoiceOf(new Set(["alpha"]))
    );
    expect(newSim.waitBehindUnrelated.count).toBe(0);
    expect(newSim.waitBehindUnrelated.maxSec).toBe(0);
    expect(newSim.waitBehindSameProject.count).toBe(1);
    expect(newSim.waitBehindSameProject.maxSec).toBe(100);
    expect(newSim.maxConcurrentTurns).toBe(2);
  });
});
