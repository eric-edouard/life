import { expect, test } from "bun:test";

import { HOUR } from "../../core/clock";
import { writeRuntimeBlocks } from "../moves/agent-moves";
import { setup } from "../test-support/test-agent-service";

// The agent service holds no list of runtimes of its own: any instance id answers through the embedded T3's runtimes
// (`AgentService.instances`), refused from T3's live catalog. Made-up instance and agents.

/** A test's agent service as the helper runs it after a restart: no runtime of its own, every instance through `instances`. */
const restarted = () => {
  const t = setup();
  const runtime = t.agentService.runtimes.fake;
  if (!runtime) {
    throw new Error("no fake runtime");
  }
  t.agentService.runtimes = {};
  t.agentService.instances = {
    refreshChoices: () => Promise.resolve(),
    tidyThreads: () => Promise.resolve(),
    runtime: (id) => {
      if (id !== "fake") {
        throw new Error(`unexpected instance ${id}`);
      }
      return runtime;
    },
  };
  return t;
};

test("instances-after-restart: the first tick after a restart starts an agent on its instance, no list of runtimes learned first", async () => {
  const { agentService, waiting } = restarted();
  await waiting(HOUR);
  expect(agentService.db.query("select 1 from turn").all()).toHaveLength(1);
});

test("instance-signed-out-shows: an active agent's instance T3 lists no more has its block written, for its health and moves", async () => {
  const { agentService, fake, waiting } = restarted();
  await waiting(HOUR);
  fake.blocked = "fake isn't ready on the embedded T3: missing or signed out";
  await writeRuntimeBlocks(agentService);
  expect(
    agentService.db.query("select runtime, why from runtime_block").all()
  ).toEqual([{ runtime: "fake", why: fake.blocked }]);
});
