import { describe, expect, test } from "bun:test";

import {
  computeRecordedWaits,
  evaluateNewRuleGate,
  newStaffingChoiceOf,
  oldStaffingChoice,
  simulateStaffing,
  type StaffedTurnEvent,
} from "./simulate-staffing";

describe("simulate-staffing", () => {
  test("a matter of two projects goes to the one that has an owner", () => {
    const ev = {
      arrivedAtMs: 0,
      cause: "event",
      durationMs: 1,
      id: "t1",
      matterId: "m1",
      projects: ["shop", "ops"],
      recordedAgentId: "agt_1",
    };
    expect(newStaffingChoiceOf(new Set(["shop"]))(ev)).toBe("project:shop");
    expect(newStaffingChoiceOf(new Set(["shop", "ops"]))(ev)).toBe("matter:m1");
  });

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
        recordedEndMs: t0 + 120_000,
        recordedStartMs: t0,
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
        recordedEndMs: t0 + 150_000,
        recordedStartMs: t0 + 120_000,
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
        recordedEndMs: t0 + 190_000,
        recordedStartMs: t0 + 150_000,
      },
    ];

    const recorded = computeRecordedWaits(events);
    expect(recorded.waitBehindUnrelated.count).toBe(2);
    expect(recorded.waitBehindUnrelated.maxSec).toBe(130);

    const oldSim = simulateStaffing(events, oldStaffingChoice);
    expect(oldSim.maxConcurrentTurns).toBe(1);
    expect(oldSim.waitBehindUnrelated.count).toBe(2);
    expect(oldSim.waitBehindUnrelated.maxSec).toBe(130);

    const newSim = simulateStaffing(
      events,
      newStaffingChoiceOf(new Set(["alpha"]))
    );
    expect(newSim.waitBehindUnrelated.count).toBe(0);
    expect(newSim.waitBehindUnrelated.maxSec).toBe(0);
    expect(newSim.waitBehindSameProject.count).toBe(1);
    expect(newSim.waitBehindSameProject.maxSec).toBe(100);
    expect(newSim.maxConcurrentTurns).toBe(2);
    expect(evaluateNewRuleGate(newSim).pass).toBe(true);
  });

  test("classifies a wait by ALL turns that ran on the slot while it waited, not just the previous turn", () => {
    const t0 = Date.parse("2027-01-01T10:00:00.000Z");
    const events: StaffedTurnEvent[] = [
      // Unrelated matter X runs 0..1000s.
      {
        arrivedAtMs: t0,
        cause: "answer",
        durationMs: 1_000_000,
        id: "t1",
        matterId: "m_x",
        projects: [],
        recordedAgentId: "agt_1",
      },
      // Matter Y first turn arrives at t=10s, runs 10s (1000..1010s).
      {
        arrivedAtMs: t0 + 10_000,
        cause: "event",
        durationMs: 10_000,
        id: "t2",
        matterId: "m_y",
        projects: [],
        recordedAgentId: "agt_1",
      },
      // Matter Y second turn arrives at t=20s; waits behind X (980s) AND Y (10s).
      // Must be classified as unrelated, not sameMatter!
      {
        arrivedAtMs: t0 + 20_000,
        cause: "event",
        durationMs: 10_000,
        id: "t3",
        matterId: "m_y",
        projects: [],
        recordedAgentId: "agt_1",
      },
    ];

    const sim = simulateStaffing(events, oldStaffingChoice);
    expect(sim.waitBehindUnrelated.count).toBe(2);
    expect(sim.waitBehindSameMatter.count).toBe(0);
    expect(sim.waitBehindUnrelated.maxSec).toBe(990);
  });
});
