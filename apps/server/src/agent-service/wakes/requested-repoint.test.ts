import { describe, expect, it } from "bun:test";

import { selectQueuedEvents } from "../../agent-service-reads/agent-service-read";
import { listeningAssignments } from "../../agent-service-reads/requested-work";
import { HOUR } from "../../core/clock";
import { setAssignmentWakeConditions } from "../assignments/assignment-writes";
import type { Fixture } from "../test-support/requested-controls-fixture";
import {
  direct,
  finishTurn,
  point,
  registeredAfterActivation,
  restart,
} from "../test-support/requested-controls-fixture";
import {
  ANA,
  ahead,
  finishAssignmentViaTool,
  on,
} from "../test-support/test-agent-service";
import { pollMessages, readPeopleOnce } from "./agent-service-polls";
import { steerRunningTurns } from "./steer-running-turns";

const watchOnSecondSubject = async (): Promise<{
  t: Fixture;
  agent: string;
}> => {
  const { t, agent } = await direct("re_point");
  const service = t.agentService;
  await restart(t);
  await finishTurn(t, agent);
  await point(t, agent, "matter_00000000a079", "obs_00000000a079");
  await restart(t);
  await setAssignmentWakeConditions(service, on(service, agent), {
    events: [{ ...ANA, standing: true }],
    reason: "reply on B",
    until: ahead(HOUR),
  });
  await t.end(agent);
  return { t, agent };
};

const finishAndPoll = async (t: Fixture, agent: string): Promise<void> => {
  await restart(t);
  await finishTurn(t, agent);
  t.write();
  await pollMessages(t.agentService, readPeopleOnce());
};

describe("requested-work-restart re-point", () => {
  it("re-point keeps the registration brief with its original assignment", async () => {
    const { t, agent } = await registeredAfterActivation();
    const original = on(t.agentService, agent);
    expect(t.fake.said[0]?.rules).toContain("Test brief");
    await point(t, agent);
    await restart(t);
    expect(on(t.agentService, agent).id).not.toBe(original.id);
    expect(t.fake.said[1]?.rules).not.toContain("Test brief");
    expect(t.fake.said[1]?.message).toContain("re_point");
    expect(on(t.agentService, agent).matter_id).not.toBe(original.matter_id);
  });

  it("a turn still running on A cannot take a steer or finish after a round trip", async () => {
    const { t, agent } = await direct("re_point");
    await restart(t);
    await point(t, agent, "matter_00000000a079", "obs_00000000a079");
    await point(t, agent);
    await steerRunningTurns(t.agentService);
    expect(t.fake.steered).toHaveLength(0);
    await expect(
      finishAssignmentViaTool(t.agentService, agent)
    ).rejects.toThrow("subject changed");
  });

  it("returning to A cannot authorize B’s standing watch with A’s earlier wait", async () => {
    const { t, agent } = await watchOnSecondSubject();
    const service = t.agentService;
    expect(on(service, agent).wait_events).toContain("standing");
    await point(t, agent);
    expect(listeningAssignments(service.db)).toHaveLength(0);
    await finishAndPoll(t, agent);
    expect(on(service, agent).wait_events).toBe("[]");
    expect(selectQueuedEvents(service.db, on(service, agent).id)).toHaveLength(
      0
    );
  });
});
