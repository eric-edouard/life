import { afterAll, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { dirname } from "node:path";

import { agentOf } from "../../agent-service-reads/agent-service-read";
import { openAssignmentOfMatter } from "../../agent-service-reads/assignment-reads";
import { matterWorkOf } from "../../agent-service-reads/move-read";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { asksFor } from "../../host/acts/asks";
import { changeRegisteredAgent } from "../../host/agents/change-registered-agent";
import { readRegisteredAgents } from "../../host/agents/registered-agents";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { register } from "../assignments/assignment-writes";
import type { AgentService } from "../store/agent-service-writes";
import {
  openAgentServiceStore,
  saveCursor,
} from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import {
  matterView,
  on,
  waitAssignments,
  withMatters,
} from "../test-support/test-agent-service";
import { ticking } from "../test-support/test-ticker";
import { startOnHisWords } from "./agent-changes";

// The matter he chose (life#826), kept on its assignment (`matter_id`): a made-up store at the agent service's own path, where
// the connector reads it, and two made-up matters sharing one step.

rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
setSettings({
  agentService: {
    defaultSelection: { instanceId: "claude", model: "test-model" },
  },
});
const agentService: AgentService = {
  db: openAgentServiceStore(),
  embedder: null,
  runtimes: { claude: fakeRuntime().runtime },
};
// The ledger is shared by every test file of the run: this agent service reads only the asks made from here on.
let page = asksFor(AGENT_SERVICE_ID);
while (page.asks.length > 0) {
  page = asksFor(AGENT_SERVICE_ID, page.cursor);
}
saveCursor(agentService.db, "asks", page.cursor);

afterAll(() => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  // A start on a matter saves its goal.
  rmSync(CORRECTIONS, { force: true });
  setSettings({ agentService: null });
});

// Regression (life#826 + #2443): matter work binds directly by matter_id + matter_work (no step-anchor collision, no
// agent.project ownership); his explicit agent pick wins.
test("a Start on a matter sharing its step with another binds directly by matter_id to his chosen agent and never collides on the shared step", async () => {
  const projectOf = (id: string, name: string) => ({
    area: "work",
    chats: [],
    deadlines: [],
    id,
    name,
    notes: "",
    people: [],
    repos: [`${id}-app`],
    schemaVersion: 1 as const,
    status: "active" as const,
  });
  const readTruth = await import("../../memory/identity/read-truth");
  const made = await readTruth.loadTruth();
  const truth = spyOn(readTruth, "loadTruth").mockResolvedValue({
    ...made,
    projects: [
      ...made.projects,
      projectOf("test-garden", "Test garden"),
      projectOf("test-bakery", "Test bakery"),
    ],
  });
  const first = register(agentService, {
    brief: "Test brief: first worker",
    name: "First",
    runtime: "claude",
  });
  const second = register(agentService, {
    brief: "Test brief: second worker",
    name: "Second",
    runtime: "claude",
  });
  // Both runtime profiles are idle on their own assignments. Only the requested matter needs a turn.
  waitAssignments(
    agentService,
    on(agentService, first).id,
    on(agentService, second).id
  );
  const shared = "obs_00000000b826";
  const views = [
    {
      ...matterView("matter_00000000a826", [shared]),
      projects: ["test-garden"],
    },
    {
      ...matterView("matter_00000000b826", [shared]),
      projects: ["test-bakery"],
    },
  ];
  try {
    await withMatters(views, async () => {
      const stopTicking = ticking(agentService);
      let done: Awaited<ReturnType<typeof changeRegisteredAgent>>;
      try {
        done = await changeRegisteredAgent({
          action: "start",
          agent: second,
          said: "Test: the bakery's oven",
          step: "matter_00000000b826",
        });
      } finally {
        await stopTicking();
      }
      expect(done).toMatchObject({ agent: second, state: "started" });
      const s = openAssignmentOfMatter(agentService.db, "matter_00000000b826");
      expect(s?.agent_id).toBe(second);
      expect(
        matterWorkOf(agentService.db, "matter_00000000b826")?.agent_id
      ).toBe(second);
      // His agent list shows the matter he chose, not the other matter sharing its step.
      expect(
        (await readRegisteredAgents()).agents.find((a) => a.id === second)
          ?.matter?.id
      ).toBe("matter_00000000b826");

      expect(s?.said).toBe("Test: the bakery's oven");
      expect(agentOf(agentService.db, first)?.status).toBe("active");
      // Holding is by matter_id: a Start on the other matter sharing `shared` goes to `first` cleanly, never colliding.
      expect(
        startOnHisWords(
          agentService,
          { action: "start", matter: "matter_00000000a826", steps: [shared] },
          "Test: the garden's hedge",
          { taker: first }
        )
      ).toEqual({ id: first });
      expect(
        matterWorkOf(agentService.db, "matter_00000000a826")?.agent_id
      ).toBe(first);
    });
  } finally {
    truth.mockRestore();
  }
});
