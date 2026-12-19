import { afterEach, expect, test as it, setSystemTime } from "bun:test";

import {
  agentOf,
  HOLD_DAYS,
  heldByAgents,
} from "../agent-service-reads/agent-service-read";
import { clock, DAY } from "../core/clock";
import { agentsNow } from "../host/agents/agents-now";
import { tick } from "./agent-service-cycle";
import { register } from "./assignments/assignment-writes";
import { seeding, setup, started } from "./test-support/test-agent-service";

afterEach(() => {
  setSystemTime();
});

const agentOn = (
  agentService: ReturnType<typeof setup>["agentService"],
  subject: object
) =>
  register(agentService, {
    brief: "Test brief: watch the repair",
    runtime: "fake",
    ...subject,
  });
it("every matter assignment is a fact for the hold rule: when it closed, who opened it, how it closed; an agent's own listening holds nothing; none closed over HOLD_DAYS ago", async () => {
  const { agentService } = setup();
  const ended = new Date(clock().getTime() - 30 * DAY).toISOString();
  const handed = await started(agentService, "matter_b020");
  const never = await started(agentService, "matter_b021");
  /** The agent ended at `at`: its agent and its assignment closed as the agent service writes them. */
  const endedAt = (
    id: string,
    at: string,
    set = "",
    args: (string | null)[] = []
  ) => {
    seeding(agentService.db).run(
      "update agent set status = 'ended', ended_at = ? where id = ?",
      [at, id]
    );
    seeding(agentService.db).run(
      `update assignment set closed_at = ?${set} where agent_id = ?`,
      [at, ...args, id]
    );
  };
  endedAt(handed, ended, ", opened_by = 'agent_service', outcome = ?", [
    "nothing left",
  ]);
  endedAt(never, ended, ", why_not_started = 'x'");
  agentOn(agentService, { project: "test-p" });
  const old = await started(agentService, "matter_b022");
  endedAt(
    old,
    new Date(clock().getTime() - (HOLD_DAYS + 1) * DAY).toISOString()
  );
  const fact = { status: "ended" as const, whyNotStarted: null };
  expect(heldByAgents(agentService.db)).toEqual([
    {
      ...fact,
      agent: handed,
      closedAt: ended,
      matterId: "matter_b020",
      openedBy: "agent_service",
      outcome: "nothing left",
    },
    {
      ...fact,
      agent: never,
      closedAt: ended,
      matterId: "matter_b021",
      openedBy: "owner",
      outcome: null,
      whyNotStarted: "x",
    },
  ]);
});

const stop = (
  agentService: ReturnType<typeof setup>["agentService"],
  id: string
) =>
  seeding(agentService.db).run(
    "update agent set status = 'stopped' where id = ?",
    [id]
  );

it("two active agents on one project: stopping one leaves it stopped, listed and resumable after ticks", async () => {
  const { agentService } = setup();
  const first = agentOn(agentService, { project: "test-p" });
  const second = agentOn(agentService, { project: "test-p" });
  stop(agentService, first);
  await tick(agentService, false);
  await tick(agentService, false);

  expect(agentOf(agentService.db, first)).toMatchObject({
    ended_at: null,
    status: "stopped",
  });
  expect(agentOf(agentService.db, second)?.status).toBe("active");
  expect(
    agentsNow(agentService.db, clock().getTime()).map((a) => a.id)
  ).toContain(first);
});
